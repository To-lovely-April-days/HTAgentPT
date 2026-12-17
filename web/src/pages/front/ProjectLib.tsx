// 前台「项目库」：照客户设计稿「技能库-项目库」1:1。
// 中间一栏是自己的项目（对话里的「项目」），右边是选中项目的资料：搜索、批量删除、批量下载、上传；
// 每行文件名、上传日期、解析状态，操作是修改名称、下载文件、删除文件。在项目里提问时，助手会先读这些资料和项目指令。
// 设计稿上按钮写的是「新建知识库」，这一页建的是项目，所以写「新建项目」。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, download, get, patch } from '../../lib/api';
import { Icon } from '../../components/Icons';
import { Spinner } from '../../components/Common';
import type { ProjectRow } from '../chat/composerUtil';
import type { ProjectDetail, ProjectEdit, ProjectFile } from '../chat/ProjectHome';
import { ProjectDialog, uploadToProject, usableFiles } from '../chat/ProjectDialog';
import { ATTACH_ACCEPT } from '../chat/useAttachments';

const STATUS: Record<ProjectFile['status'], string> = {
  Parsed: '已解析', Failed: '解析失败', NotParsed: '未解析', Queued: '排队中', Waiting: '排队中', Parsing: '解析中', Reparsing: '解析中',
};
const busy = (f: ProjectFile) => ['Queued', 'Waiting', 'Parsing', 'Reparsing'].includes(f.status);
const stamp = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

export default function ProjectLibPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const list = useQuery({ queryKey: ['chat-projects'], queryFn: () => get<ProjectRow[]>('/api/chat-projects') });
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const want = params.get('p');
  const id = rows.some((r) => r.id === want) ? want : rows[0]?.id ?? null;
  const pick = (pid: string) => setParams({ p: pid }, { replace: true });
  const [dlg, setDlg] = useState<null | 'new' | ProjectEdit>(null);
  const refresh = (pid?: string | null) => {
    void qc.invalidateQueries({ queryKey: ['chat-projects'] });
    if (pid) void qc.invalidateQueries({ queryKey: ['chat-project', pid] });
  };

  return (
    <div className="pjl">
      <aside className="pjl-side" aria-label="个人项目库">
        <h1 className="pjl-t">个人项目库</h1>
        <button type="button" className="pjl-new" onClick={() => setDlg('new')}><Icon name="circlePlus" size={20} stroke={1.6} />新建项目</button>
        <div className="pjl-sub">我的创建</div>
        <div className="pjl-list sc">
          {list.isLoading ? <div className="pjl-muted"><Spinner text="载入…" /></div>
            : rows.map((r) => (
              <button key={r.id} type="button" className={'pjl-it' + (r.id === id ? ' on' : '')} title={r.name} onClick={() => pick(r.id)}>{r.name}</button>
            ))}
        </div>
      </aside>
      <section className="pjl-main">
        {id ? <ProjectFiles key={id} id={id} onEdit={setDlg} onGone={() => { setParams({}, { replace: true }); refresh(); }}
          onChat={() => nav('/chat', { state: { project: id } })} />
          : !list.isLoading && (
            <div className="pjl-empty">
              <img src="/front/kb-doc.png" alt="" width={48} height={48} />
              <b>还没有项目</b>
              <span>建一个项目，把这个项目的资料放进来；在项目里提问，助手会先看这些资料和项目指令。</span>
              <button type="button" className="pjl-btn pri" onClick={() => setDlg('new')}>新建项目</button>
            </div>
          )}
      </section>
      {dlg && (
        <ProjectDialog edit={dlg === 'new' ? null : dlg} onClose={() => setDlg(null)}
          onDone={(pid) => { setDlg(null); refresh(pid); pick(pid); }} />
      )}
    </div>
  );
}

function ProjectFiles({ id, onEdit, onGone, onChat }: { id: string; onEdit: (p: ProjectEdit) => void; onGone: () => void; onChat: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['chat-project', id], queryFn: () => get<ProjectDetail>(`/api/chat-projects/${id}`),
    refetchInterval: (s) => ((s.state.data?.files ?? []).some(busy) ? 5000 : false),
  });
  const reload = () => { void qc.invalidateQueries({ queryKey: ['chat-project', id] }); void qc.invalidateQueries({ queryKey: ['chat-projects'] }); };
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<{ id: string; v: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [upping, setUpping] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const files = useMemo(() => q.data?.files ?? [], [q.data]);
  const shown = useMemo(() => {
    const k = search.trim().toLowerCase();
    return [...files].reverse().filter((f) => !k || f.fileName.toLowerCase().includes(k));
  }, [files, search]);
  // 文件没了就从勾选里去掉
  useEffect(() => { setSel((s) => new Set([...s].filter((x) => files.some((f) => f.id === x)))); }, [files]);

  if (q.isLoading) return <div className="pjl-muted pad"><Spinner text="载入…" /></div>;
  if (q.isError || !q.data) return <div className="pjl-muted pad">{q.error instanceof ApiError ? q.error.message : '打不开这个项目'}</div>;
  const p = q.data.project;
  const picked = files.filter((f) => sel.has(f.id));
  const allOn = shown.length > 0 && shown.every((f) => sel.has(f.id));

  const put = async (list: File[]) => {
    const { ok, skipped } = usableFiles(list);
    if (ok.length === 0) { setNote(skipped[0] ?? '没有能传的文件（可传 Word、Excel、PowerPoint、PDF、图片）'); return; }
    setNote(null);
    setUpping(`上传 0/${ok.length}`);
    const bad = await uploadToProject(id, ok, (n) => setUpping(`上传 ${n}/${ok.length}`));
    setUpping(null);
    const all = [...skipped, ...bad];
    if (all.length) setNote(`${all.length} 个没传上：${all.slice(0, 3).join('；')}${all.length > 3 ? ' 等' : ''}`);
    reload();
  };
  const remove = async (list: ProjectFile[]) => {
    if (list.length === 0) return;
    if (!window.confirm(list.length === 1 ? `从项目里删掉「${list[0].fileName}」？` : `从项目里删掉选中的 ${list.length} 个文件？`)) return;
    const bad: string[] = [];
    for (const f of list) {
      try { await del(`/api/chat-projects/${id}/files/${f.id}`); } catch { bad.push(f.fileName); }
    }
    if (bad.length) setNote(`没删掉：${bad.join('、')}`);
    setSel(new Set());
    reload();
  };
  const fetchOne = (f: ProjectFile) => download(`/api/chat/attachments/${f.id}/file`, f.fileName).catch((e) => setNote(e instanceof ApiError ? e.message : `「${f.fileName}」下载失败`));
  const fetchMany = async (list: ProjectFile[]) => { for (const f of list) await fetchOne(f); };
  const saveName = async () => {
    if (!renaming) return;
    const r = renaming; setRenaming(null);
    try { await patch(`/api/chat-projects/${id}/files/${r.id}`, { name: r.v }); reload(); }
    catch (e) { setNote(e instanceof ApiError ? e.message : '没改成'); }
  };
  const archive = async () => {
    if (!window.confirm(`删除项目「${p.name}」？\n项目库和侧栏里不再显示；里面的对话移回「最近」，不会删。`)) return;
    try { await del(`/api/chat-projects/${id}`); onGone(); }
    catch (e) { setNote(e instanceof ApiError ? e.message : '没删成'); }
  };

  return (
    <div className={'pjl-body' + (drag ? ' drag' : '')}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); void put(Array.from(e.dataTransfer.files)); }}>
      <header className="pjl-hd">
        <img className="pjl-ic" src="/front/kb-doc.png" alt="" width={48} height={48} />
        <div className="pjl-hl">
          <b className="pjl-n">{p.name}</b>
          <div className="pjl-meta">
            <span className="pjl-cnt">{files.length}个文件</span>
            <span className={'pjl-desc' + (p.description ? '' : ' none')} title={p.description ?? undefined}>{p.description ?? '还没写项目指令，点右上角修改'}</span>
          </div>
        </div>
        <div className="pjl-tools">
          <button type="button" title="在这个项目里提问" aria-label="在这个项目里提问" onClick={onChat}><Icon name="chat" size={19} stroke={1.5} /></button>
          <button type="button" title="修改项目" aria-label="修改项目" onClick={() => onEdit({ id: p.id, name: p.name, description: p.description, ledgerNo: p.ledgerNo })}><Icon name="edit" size={19} stroke={1.5} /></button>
          <button type="button" title="删除项目" aria-label="删除项目" onClick={() => void archive()}><Icon name="trash" size={19} stroke={1.5} /></button>
        </div>
      </header>
      <div className="pjl-bar">
        <label className="pjl-search"><Icon name="search" size={18} stroke={1.6} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="请输入搜索内容" /></label>
        <span className="pjl-acts">
          <button type="button" className="pjl-btn" disabled={picked.length === 0} onClick={() => void remove(picked)}>批量删除</button>
          <button type="button" className="pjl-btn" disabled={picked.length === 0} onClick={() => void fetchMany(picked)}>批量下载</button>
          <button type="button" className="pjl-btn pri" disabled={!!upping} onClick={() => fileRef.current?.click()}>{upping ?? '上传文件'}</button>
        </span>
        <input ref={fileRef} type="file" multiple hidden accept={ATTACH_ACCEPT} onChange={(e) => { const l = Array.from(e.target.files ?? []); e.target.value = ''; if (l.length) void put(l); }} />
      </div>
      {note && <div className="pjl-note" role="alert"><Icon name="warn" size={14} />{note}<button type="button" aria-label="关掉" onClick={() => setNote(null)}><Icon name="x" size={13} /></button></div>}
      <div className="pjl-table sc">
        <div className="pjl-row hd">
          <span><input type="checkbox" aria-label="全选" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(shown.map((f) => f.id)))} /></span>
          <span>文件名称</span><span>上传日期</span><span>解析状态</span><span>操作</span>
        </div>
        {shown.map((f) => (
          <div key={f.id} className="pjl-row">
            <span><input type="checkbox" aria-label={`选中${f.fileName}`} checked={sel.has(f.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n; })} /></span>
            {renaming?.id === f.id ? (
              <input className="pjl-rn" autoFocus value={renaming.v} maxLength={200} onChange={(e) => setRenaming({ id: f.id, v: e.target.value })}
                onBlur={() => void saveName()} onKeyDown={(e) => { if (e.key === 'Enter') void saveName(); if (e.key === 'Escape') setRenaming(null); }} />
            ) : <span className="pjl-fn" title={f.fileName}>{f.fileName}</span>}
            <span className="pjl-d">{stamp(f.createdAt)}</span>
            <span><em className={'pjl-st' + (f.status === 'Failed' ? ' bad' : f.status === 'Parsed' ? ' ok' : '')} title={f.status === 'Failed' ? f.error ?? undefined : undefined}>{STATUS[f.status] ?? f.status}</em></span>
            <span className="pjl-ops">
              <button type="button" onClick={() => setRenaming({ id: f.id, v: f.fileName })}>修改名称</button>
              <button type="button" onClick={() => void fetchOne(f)}>下载文件</button>
              <button type="button" onClick={() => void remove([f])}>删除文件</button>
            </span>
          </div>
        ))}
        {shown.length === 0 && (
          <div className="pjl-none">{search.trim() ? '没找到。' : '还没有资料。点「上传文件」，或者把文件拖到这里；可传 Word、Excel、PowerPoint、PDF、图片。'}</div>
        )}
      </div>
    </div>
  );
}
