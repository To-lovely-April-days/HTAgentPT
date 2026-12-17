// 「创建项目」弹窗：照客户设计稿「技能库-创建新项目」1:1——
// 项目名称；工作目录（选一个本地文件夹，里面能读的文件建好后传进项目）；云端资源（从资料夹里挑文件，复制一份进项目）；
// 「添加项目指令」展开是给助手看的项目说明和关联的台账项目号。改项目也用这个弹窗（只有名称和项目指令）。
// 设计稿写的是「添加项目指令和插件」，平台没有按项目装的插件，所以只写「项目指令」。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, get, post, put, upload } from '../../lib/api';
import { Perm } from '../../lib/types';
import type { DriveFileRow, DriveListing, DrivePeople } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { Icon } from '../../components/Icons';
import { FileGlyph } from '../../components/FileTypeIcon';
import { Spinner } from '../../components/Common';
import { ATTACH_ACCEPT } from './useAttachments';
import type { ProjectEdit } from './ProjectHome';

const MAX_BYTES = 20 * 1024 * 1024;
const OK_EXT = ATTACH_ACCEPT.split(',');
const extOf = (n: string) => n.slice(n.lastIndexOf('.')).toLowerCase();

/** 本地文件里哪些能进项目：格式对、不超 20MB、不是隐藏文件。 */
export function usableFiles(list: File[]) {
  const ok: File[] = []; const skipped: string[] = [];
  for (const f of list) {
    if (f.name.startsWith('.') || f.name.startsWith('~$')) continue;
    if (!OK_EXT.includes(extOf(f.name))) { skipped.push(`「${f.name}」格式不支持`); continue; }
    if (f.size > MAX_BYTES) { skipped.push(`「${f.name}」超过 20MB`); continue; }
    ok.push(f);
  }
  return { ok, skipped };
}

/** 一个个传进项目；返回没传上的（带原因）。 */
export async function uploadToProject(id: string, files: File[], onStep?: (done: number) => void) {
  const bad: string[] = [];
  let n = 0;
  for (const file of files) {
    const form = new FormData();
    form.append('file', file);
    try { await upload(`/api/chat-projects/${id}/files`, form); }
    catch (e) { bad.push(e instanceof ApiError ? `「${file.name}」${e.message}` : `「${file.name}」没传上`); }
    onStep?.(++n);
  }
  return bad;
}

interface Picked { id: string; name: string }

export function ProjectDialog({ edit, onClose, onDone }: {
  edit: ProjectEdit | null; onClose: () => void; onDone: (id: string) => void;
}) {
  const { profile } = useAuth();
  const canDrive = !!profile?.permissions.includes(Perm.CorpusUpload);
  const [name, setName] = useState(edit?.name ?? '');
  const [more, setMore] = useState(!!edit);
  const [ledgerNo, setLedgerNo] = useState(edit?.ledgerNo ?? '');
  const [desc, setDesc] = useState(edit?.description ?? '');
  const [local, setLocal] = useState<{ folder: string; files: File[]; skipped: string[] } | null>(null);
  const [cloud, setCloud] = useState<Picked[]>([]);
  const [picking, setPicking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  // 选本地文件夹：浏览器原生的「选文件夹」（React 的类型里没有这两个属性，挂上去）
  useEffect(() => { const el = dirRef.current; if (el) { el.setAttribute('webkitdirectory', ''); el.setAttribute('directory', ''); } }, []);

  const submit = async () => {
    if (!name.trim()) { setErr('给项目起个名字'); return; }
    setBusy('建…'); setErr(null);
    const body = { name: name.trim(), ledgerNo: ledgerNo.trim() || null, description: desc.trim() || null };
    let id: string;
    try {
      if (edit) { await put(`/api/chat-projects/${edit.id}`, body); onDone(edit.id); return; }
      id = (await post<{ id: string }>('/api/chat-projects', body)).id;
    } catch (e) { setErr(e instanceof ApiError ? e.message : '没存上'); setBusy(null); return; }
    // 项目建好了，再把选的文件放进去；没放进去的说出来，项目照样建好
    const total = (local?.files.length ?? 0) + cloud.length;
    const bad: string[] = [];
    let n = 0;
    const step = () => setBusy(`放文件 ${++n}/${total}`);
    if (local) bad.push(...await uploadToProject(id, local.files, () => step()));
    for (const c of cloud) {
      try { await post(`/api/chat-projects/${id}/files/from-drive/${c.id}`); }
      catch (e) { bad.push(e instanceof ApiError ? `「${c.name}」${e.message}` : `「${c.name}」没放进去`); }
      step();
    }
    if (bad.length > 0) {
      setBusy(null);
      setErr(`项目建好了，有 ${bad.length} 个文件没放进去：${bad.slice(0, 3).join('；')}${bad.length > 3 ? ' 等' : ''}。可以在项目库里再传。`);
      onDone(id);
      return;
    }
    onDone(id);
  };

  return (
    <div className="modal-mask npd-mask" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="npd" role="dialog" aria-modal="true" aria-labelledby="npd-t"
        onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
        <div className="npd-h">
          <b id="npd-t">{edit ? '修改项目' : '创建项目'}</b>
          <button type="button" className="npd-x" aria-label="关掉" disabled={!!busy} onClick={onClose}><Icon name="x" size={20} stroke={1.8} /></button>
        </div>
        <label className="npd-l" htmlFor="npd-name">项目名称</label>
        <span className="npd-f">
          <Icon name="folder" size={18} stroke={1.6} />
          <input id="npd-name" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="输入项目名称..." />
        </span>
        {!edit && <>
          <span className="npd-l">工作目录</span>
          <button type="button" className={'npd-f btn' + (local ? ' has' : '')} onClick={() => dirRef.current?.click()}>
            <Icon name="folderPlus" size={18} stroke={1.6} />
            {local ? <span className="npd-v">{local.folder}<em>{local.files.length} 个文件能放进项目{local.skipped.length > 0 ? `，${local.skipped.length} 个跳过` : ''}</em></span>
              : <span className="npd-ph">添加本地文件夹</span>}
            {local && <span role="button" tabIndex={0} className="npd-clr" aria-label="不要这个文件夹" onClick={(e) => { e.stopPropagation(); setLocal(null); }}><Icon name="x" size={14} /></span>}
          </button>
          <input ref={dirRef} type="file" multiple hidden onChange={(e) => {
            const list = Array.from(e.target.files ?? []); e.target.value = '';
            if (list.length === 0) return;
            const rel = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
            const { ok, skipped } = usableFiles(list);
            setLocal({ folder: rel.split('/')[0] || '本地文件夹', files: ok, skipped });
          }} />
          {canDrive && <>
            <span className="npd-l">云端资源</span>
            <button type="button" className={'npd-f btn' + (cloud.length ? ' has' : '')} onClick={() => setPicking(true)}>
              <Icon name="copy" size={18} stroke={1.6} />
              {cloud.length ? <span className="npd-v">{cloud.map((c) => c.name).join('、')}<em>{cloud.length} 个资料夹文件</em></span>
                : <span className="npd-ph">选择资料库文件</span>}
            </button>
          </>}
        </>}
        <button type="button" className={'npd-more' + (more ? ' on' : '')} aria-expanded={more} onClick={() => setMore((v) => !v)}>
          添加项目指令<Icon name="right" size={14} stroke={1.6} />
        </button>
        {more && (
          <div className="npd-more-b">
            <textarea rows={4} value={desc} maxLength={2000} onChange={(e) => setDesc(e.target.value)}
              placeholder="给助手看的项目背景：客户最在意什么、设备要求、要注意的地方。项目里每次提问助手都会先看这段。" />
            <input value={ledgerNo} maxLength={64} onChange={(e) => setLedgerNo(e.target.value)} placeholder="关联台账项目号（可不填），比如 HT-2026-017" />
          </div>
        )}
        {err && <div className="npd-err" role="alert"><Icon name="warn" size={14} />{err}</div>}
        <div className="npd-a">
          <button type="button" className="npd-b" disabled={!!busy} onClick={onClose}>取消</button>
          <button type="submit" className="npd-b pri" disabled={!!busy}>{busy ?? (edit ? '保存' : '创建')}</button>
        </div>
      </form>
      {picking && <DrivePicker value={cloud} onClose={() => setPicking(false)} onOk={(v) => { setCloud(v); setPicking(false); }} />}
    </div>
  );
}

/** 从自己的资料夹里挑文件：能进文件夹、能搜，勾上的跨文件夹都记着。 */
function DrivePicker({ value, onOk, onClose }: { value: Picked[]; onOk: (v: Picked[]) => void; onClose: () => void }) {
  const people = useQuery({ queryKey: ['drive-people'], queryFn: () => get<DrivePeople>('/api/drive/people') });
  const me = people.data?.me.id;
  const [folder, setFolder] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const fid = folder.length ? folder[folder.length - 1].id : null;
  const items = useQuery({
    queryKey: ['drive-items', me, fid, dq], enabled: !!me,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (fid && !dq) qs.set('folderId', fid);
      if (dq) qs.set('q', dq);
      return get<DriveListing>(`/api/drive/${me}/items?${qs}`);
    },
  });
  const [sel, setSel] = useState<Map<string, string>>(() => new Map(value.map((v) => [v.id, v.name])));
  const toggle = (f: DriveFileRow) => setSel((m) => { const n = new Map(m); if (n.has(f.id)) n.delete(f.id); else n.set(f.id, f.fileName); return n; });
  const files = useMemo(() => items.data?.files ?? [], [items.data]);
  return (
    <div className="modal-mask npd-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="npd pick" role="dialog" aria-modal="true" aria-label="选择资料库文件">
        <div className="npd-h"><b>选择资料库文件</b>
          <button type="button" className="npd-x" aria-label="关掉" onClick={onClose}><Icon name="x" size={20} stroke={1.8} /></button></div>
        <span className="npd-f"><Icon name="search" size={16} stroke={1.6} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="在我的资料夹里找文件" /></span>
        {!dq && (
          <div className="npd-crumb">
            <button type="button" onClick={() => setFolder([])}>我的资料夹</button>
            {folder.map((f, i) => <span key={f.id}><Icon name="right" size={12} /><button type="button" onClick={() => setFolder(folder.slice(0, i + 1))}>{f.name}</button></span>)}
          </div>
        )}
        <div className="npd-list sc">
          {items.isLoading || people.isLoading ? <div className="npd-empty"><Spinner text="载入…" /></div> : <>
            {!dq && (items.data?.folders ?? []).map((f) => (
              <button key={f.id} type="button" className="npd-it" onClick={() => setFolder([...folder, { id: f.id, name: f.name }])}>
                <span className="npd-fold"><Icon name="folderClosed" size={16} /></span><span className="npd-n">{f.name}</span><em>{f.files} 个文件</em><Icon name="right" size={14} />
              </button>
            ))}
            {files.map((f) => (
              <label key={f.id} className="npd-it">
                <input type="checkbox" checked={sel.has(f.id)} onChange={() => toggle(f)} />
                <FileGlyph name={f.fileName} size={18} /><span className="npd-n">{f.fileName}</span>
                {dq && f.folderPath && <em>{f.folderPath}</em>}
              </label>
            ))}
            {files.length === 0 && (dq || (items.data?.folders ?? []).length === 0) && <div className="npd-empty">{dq ? '没找到。' : '这里没有文件。'}</div>}
          </>}
        </div>
        <div className="npd-a">
          <span className="npd-cnt">已选 {sel.size} 个</span>
          <button type="button" className="npd-b" onClick={onClose}>取消</button>
          <button type="button" className="npd-b pri" onClick={() => onOk([...sel.entries()].map(([id, name]) => ({ id, name })))}>确定</button>
        </div>
      </div>
    </div>
  );
}
