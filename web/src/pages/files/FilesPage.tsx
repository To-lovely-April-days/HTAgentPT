// 资料夹：员工自己管资料的地方（像网盘）。左边是文件夹树（我的资料夹、能看的同事、待我审核、最近删除），
// 中间是文件和状态，右边是选中文件的进度和操作；部门主管选中待审核的文件，右边直接审。
// 拖进来就上传（文件、整个文件夹都行），交部门主管审核，通过后自动解析入库；默认只有本人和主管能在助手里查到。
// 改了文件当新版本重新审（通过前旧版照常能查）；删了进「最近删除」，库里同时下架，30 天内能找回（找回要重新审）。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, download, get, patch, post } from '../../lib/api';
import type { DocRow, DocVisibility, DriveDept, DriveFileRow, DriveFolderRow, DriveListing, DrivePeople, SharedFileRow, SignupRow, VocabRow } from '../../lib/types';
import { isEncrypted } from '../../lib/types';
import { useInClient } from '../../lib/rtqen';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';
import { FileTile } from '../../components/FileTypeIcon';
import { DocPreviewModal } from '../chat/ResultCards';
import { FileView } from '../../components/FileView';
import { pickedFromDrop, uploadOne, type Picked } from './driveUpload';
import { SyncMark, SyncView, confirmUnsync, syncCall, syncTone, topStatus, useSyncStatus } from './SyncView';
import '../../styles/drive.css';

// ── 小工具 ───────────────────────────────────────────
type Stage = 'pending' | 'rejected' | 'parsing' | 'failed' | 'stored' | 'done';
function stageOf(r: { review: string; parseStatus: string }): Stage {
  if (r.review === 'Pending') return 'pending';
  if (r.review === 'Rejected') return 'rejected';
  if (r.parseStatus === 'Parsed') return 'done';
  if (r.parseStatus === 'Failed') return 'failed';
  if (r.parseStatus === 'StoredOnly') return 'stored';
  return 'parsing';
}
/** 每种状态：名字、标签的颜色（drive.css 的 .dv-pill.ok / wait / go / bad / mute）、左边的图标。 */
const STAGE: Record<Stage, [label: string, tone: string, icon: string]> = {
  pending: ['待审核', 'wait', 'clock'], rejected: ['已驳回', 'bad', 'undo'], parsing: ['解析中', 'go', 'refresh'],
  failed: ['解析没成功', 'bad', 'warn'], done: ['已入库', 'ok', 'circleCheck'],
  stored: ['只存档', 'mute', 'archive'],
};
const CHIPS: { key: 'all' | Stage; label: string }[] = [
  { key: 'all', label: '全部' }, { key: 'pending', label: '待审核' }, { key: 'rejected', label: '已驳回' },
  { key: 'parsing', label: '解析中' }, { key: 'done', label: '已入库' },
  { key: 'stored', label: '只存档' },
];
const VIS: Record<DocVisibility, [string, string]> = {
  Owner: ['本人和主管', '只有上传的人和他的主管'],
  Department: ['本部门', '上传人所在部门的人都能查'],
  Departments: ['指定部门', '选的几个部门（含它们下面的部门）都能查'],
  Company: ['全公司', '所有员工按密级都能查（客户门户看不到）'],
};
const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function stamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
}

function when(iso: string) {
  const t = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(t)) / 86400000);
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  if (diff === 0) return `今天 ${hm}`;
  if (diff === 1) return `昨天 ${hm}`;
  return t.getFullYear() === new Date().getFullYear() ? `${t.getMonth() + 1}-${String(t.getDate()).padStart(2, '0')}` : `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`;
}
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** 文件图标：折角的纸 + 类型色带（和对话里一样）。 */
function ExtBadge({ name, size = 30 }: { name: string; size?: number }) {
  return <FileTile name={name} size={size - 2} />;
}
function StatusPill({ r }: { r: { review: string; parseStatus: string; parseError?: string | null } }) {
  const st = stageOf(r);
  const locked = st === 'failed' && isEncrypted(r);
  return <span className={'dv-pill ' + STAGE[st][1]}><Icon name={locked ? 'lock' : STAGE[st][2]} size={13} stroke={2} />{locked ? '文件加密了' : STAGE[st][0]}</span>;
}

/** 弹窗：标题、内容、按钮。Esc、点外面关。 */
function Dialog({ title, children, actions, onClose, width = 380 }: {
  title: string; children: React.ReactNode; actions: React.ReactNode; onClose: () => void; width?: number;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="dv-dlg" style={{ width }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <b className="dv-dlg-t">{title}</b>
        <div className="dv-dlg-b">{children}</div>
        <div className="dv-dlg-a">{actions}</div>
      </div>
    </div>
  );
}

/** 填一个名字的弹窗（新建文件夹、改名）。 */
function NameDialog({ title, initial, ok, onOk, onClose }: { title: string; initial: string; ok: string; onOk: (v: string) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);   // 改文件名时先选中不带扩展名的部分
  }, [initial]);
  const submit = async () => {
    if (!v.trim()) return;
    setBusy(true); setErr(null);
    try { await onOk(v.trim()); onClose(); } catch (e) { setErr(errText(e, '没改成')); } finally { setBusy(false); }
  };
  return (
    <Dialog title={title} onClose={onClose} actions={<>
      <button type="button" className="gbtn dv-b" onClick={onClose}>取消</button>
      <button type="button" className="pbtn dv-b" disabled={busy || !v.trim()} onClick={() => void submit()}>{ok}</button>
    </>}>
      <input ref={ref} className="inp" style={{ width: '100%', height: 36 }} value={v} maxLength={160}
        onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
      {err && <div className="dv-err">{err}</div>}
    </Dialog>
  );
}

/** 挑一个文件夹（移动用）：我的资料夹整棵树摊开。 */
function MoveDialog({ folders, current, exclude, onOk, onClose }: {
  folders: DriveFolderRow[]; current: string | null; exclude?: string; onOk: (target: string | null) => Promise<void>; onClose: () => void;
}) {
  const [pick, setPick] = useState<string | null>(current);
  const [err, setErr] = useState<string | null>(null);
  const banned = useMemo(() => {
    // 不能挪进自己或自己下面
    const out = new Set<string>();
    if (!exclude) return out;
    out.add(exclude);
    for (let grew = true; grew;) {
      grew = false;
      for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; }
    }
    return out;
  }, [folders, exclude]);
  const rows: React.ReactNode[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of folders.filter((x) => x.parentId === parent)) {
      if (banned.has(f.id)) continue;
      rows.push(
        <button key={f.id} type="button" className={'dv-mv' + (pick === f.id ? ' on' : '')} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => setPick(f.id)}>
          <Icon name="folder" size={15} />{f.name}
        </button>);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);
  return (
    <Dialog title="挪到哪个文件夹" width={400} onClose={onClose} actions={<>
      <button type="button" className="gbtn dv-b" onClick={onClose}>取消</button>
      <button type="button" className="pbtn dv-b" disabled={pick === current} onClick={() => void onOk(pick).then(onClose, (e) => setErr(errText(e, '没挪成')))}>挪到这里</button>
    </>}>
      <div className="dv-mv-list">
        <button type="button" className={'dv-mv' + (pick === null ? ' on' : '')} onClick={() => setPick(null)}><Icon name="user" size={15} />我的资料夹（最外层）</button>
        {rows}
      </div>
      {err && <div className="dv-err">{err}</div>}
    </Dialog>
  );
}

// ── 上传进度 ─────────────────────────────────────────
interface UpItem { key: string; name: string; pct: number; state: 'wait' | 'up' | 'done' | 'err'; msg?: string }

function UploadToast({ items, approver, auto, scope, onClose }: { items: UpItem[]; approver: string | null; auto: boolean; scope: string; onClose: () => void }) {
  const done = items.filter((i) => i.state === 'done').length;
  const busy = items.some((i) => i.state === 'wait' || i.state === 'up');
  return (
    <div className="dv-toast" role="status">
      <div className="dv-toast-h">
        <b>{busy ? `正在上传 ${items.length} 个文件` : `传完了 ${done} / ${items.length} 个`}</b>
        {!busy && <button type="button" className="dv-x" onClick={onClose} aria-label="关掉"><Icon name="x" size={14} /></button>}
      </div>
      <div className="dv-toast-list">
        {items.map((i) => (
          <div key={i.key} className="dv-up">
            <ExtBadge name={i.name} size={28} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="dv-up-r">
                <span className="dv-ell">{i.name}</span>
                {i.state === 'done' ? <Icon name="check" size={15} stroke={2.6} style={{ color: '#15803D', flexShrink: 0 }} />
                  : i.state === 'err' ? <span className="dv-up-err">没传上</span>
                    : <span className="dv-up-p">{i.state === 'wait' ? '排队' : `${i.pct}%`}</span>}
              </div>
              {i.state === 'up' && <i className="dv-prog"><i style={{ width: `${i.pct}%` }} /></i>}
              {i.state === 'err' && <span className="dv-up-msg">{i.msg}</span>}
            </div>
          </div>
        ))}
      </div>
      <div className="dv-toast-f">
        {auto ? <>你是部门主管，传完直接通过、自动解析入库；<b>{scope}</b>能在助手里查到。</>
          : <>传完交给 <b>{approver ?? '系统管理员'}</b> 审核；通过后，<b>{scope}</b>能在助手里查到。</>}
      </div>
    </div>
  );
}

// ── 右边：文件详情（自己的能改，别人的只看） ─────────────
function Step({ label, sub, state }: { label: string; sub: string; state: 'done' | 'now' | 'todo' | 'bad' }) {
  return (
    <div className={'dv-step ' + state}>
      <span className="dv-step-dot">{state === 'done' ? <Icon name="check" size={11} stroke={3} /> : state === 'bad' ? <Icon name="x" size={11} stroke={3} /> : <i />}</span>
      <div><b>{label}</b><span>{sub}</span></div>
    </div>
  );
}

function FileDetail({ f, mine, approver, categories, folders, depts, myDeptId, myDeptName, onPreview, onChanged, onClose, onDeleted, onNewVersion }: {
  f: DriveFileRow; mine: boolean; approver: string | null; categories: string[]; folders: DriveFolderRow[];
  depts: DriveDept[]; myDeptId: string | null; myDeptName: string | null;
  onPreview: () => void; onChanged: () => void; onClose: () => void; onDeleted: () => void; onNewVersion: (file: File) => void;
}) {
  const [dlg, setDlg] = useState<'rename' | 'move' | 'delete' | 'scope' | null>(null);
  const shareNames = (f.shareDepts ?? []).map((d) => d.name);
  const [err, setErr] = useState<string | null>(null);
  const [customer, setCustomer] = useState(f.customerName ?? '');
  useEffect(() => setCustomer(f.customerName ?? ''), [f.id, f.customerName]);
  const verRef = useRef<HTMLInputElement>(null);
  const st = stageOf(f);
  const save = async (body: Record<string, unknown>) => {
    setErr(null);
    try { await patch(`/api/drive/files/${f.id}`, body); onChanged(); } catch (e) { setErr(errText(e, '没改成')); throw e; }
  };
  const reviewStep = st === 'pending'
    ? <Step label="部门主管审核" sub={`${approver ?? '系统管理员'} · 已通知，等他看`} state="now" />
    : st === 'rejected'
      ? <Step label="部门主管驳回了" sub={f.reviewNote ?? '没写原因'} state="bad" />
      : <Step label="部门主管审核" sub={f.reviewerName ? `${f.reviewerName} 通过${f.reviewedAt ? ' · ' + when(f.reviewedAt) : ''}` : '已通过'} state="done" />;
  const parseStep = st === 'done' ? <Step label="解析入库" sub="已入库" state="done" />
    : st === 'stored' ? <Step label="只存档" sub="这种格式读不了内容，原件存着，可以下载" state="done" />
    : st === 'failed' ? <Step label={isEncrypted(f) ? '文件加密了' : '解析没成功'} sub={f.parseError ?? '管理员会处理'} state="bad" />
      : st === 'parsing' ? <Step label="解析入库" sub={f.parseStatus === 'Waiting' ? '解析服务暂时不可用，恢复后自动继续' : '正在解析'} state="now" />
        : <Step label="解析入库" sub="通过后自动开始" state="todo" />;
  return (
    <aside className="dv-side">
      <div className="dv-side-h"><span>文件详情</span><button type="button" className="dv-x" onClick={onClose} aria-label="关掉"><Icon name="x" size={15} /></button></div>
      <button type="button" className="dv-thumb" onClick={onPreview} title="预览"><ExtBadge name={f.fileName} size={52} /></button>
      <div className="dv-name">
        <b>{f.fileName}</b>
        <span>{fmtSize(f.fileSize)} · {when(f.uploadedAt)} 上传{f.version > 1 ? ` · 第 ${f.version} 版` : ''}</span>
      </div>
      <div className="dv-steps">
        <Step label="上传" sub={when(f.uploadedAt)} state="done" />
        {reviewStep}
        {parseStep}
        <Step label="在助手里能查到" sub={st === 'stored' ? '读不了这种格式，助手答不了里面的内容' : scopeText(f.visibility, shareNames)} state={st === 'done' ? 'done' : 'todo'} />
      </div>
      {f.olderLive && <div className="dv-note">这是新版本，审核通过前旧版照常能查。</div>}
      <div className="dv-kv">
        <span>资料类型</span>
        {mine ? (
          <select className="inp dv-sel" value={f.docCategory ?? ''} onChange={(e) => void save({ docCategory: e.target.value }).catch(() => undefined)}>
            {f.docCategory && !categories.includes(f.docCategory) && <option value={f.docCategory}>{f.docCategory}</option>}
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ) : <b>{f.docCategory ?? '—'}</b>}
        {mine && <em>系统按文件名猜的，不对可以改</em>}
      </div>
      <div className="dv-kv">
        <span>客户</span>
        {mine ? (
          <input className="inp dv-sel" value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)}
            onBlur={() => { if (customer.trim() && customer.trim() !== f.customerName) void save({ customerName: customer.trim() }).catch(() => undefined); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        ) : <b>{f.customerName ?? '—'}</b>}
      </div>
      <div className="dv-kv"><span>谁能查到</span>
        <span className="dv-kv-r">
          {f.visibility === 'Departments'
            ? <span className="dv-chips-row">{shareNames.map((n) => <span key={n} className="dv-chip">{n}</span>)}</span>
            : <b className="dv-vis"><Icon name={SCOPE_ICON[f.visibility]} size={13} />{scopeText(f.visibility)}</b>}
          {mine && <button type="button" className="dv-link u" onClick={() => setDlg('scope')}>改</button>}
        </span>
        <em>{f.visibility === 'Owner' ? '只有你和你的部门主管。' : '加上你和你的部门主管。'}入库后按这个范围能查到；改了立刻生效。</em>
      </div>
      {f.folderPath && <div className="dv-kv"><span>位置</span><b>{f.folderPath}</b></div>}
      {err && <div className="dv-err">{err}</div>}
      <div className="dv-acts" data-guide="acts">
        <button type="button" className="gbtn dv-b" onClick={onPreview}><Icon name="eye" size={15} />预览</button>
        <button type="button" className="gbtn dv-b" onClick={() => void download(`/api/files/${f.id}`, f.fileName).catch((e) => setErr(errText(e, '下载失败')))}><Icon name="download" size={15} />下载</button>
        {mine && <>
          <button type="button" className="gbtn dv-b" onClick={() => verRef.current?.click()}><Icon name="refresh" size={15} />换新版本</button>
          <button type="button" className="gbtn dv-b" onClick={() => setDlg('move')}><Icon name="folderInput" size={15} />移动</button>
          <button type="button" className="gbtn dv-b" onClick={() => setDlg('rename')}><Icon name="edit" size={15} />重命名</button>
          <button type="button" className="gbtn dv-b dv-danger" onClick={() => setDlg('delete')}><Icon name="trash" size={15} />删除</button>
        </>}
      </div>
      {mine && <span className="dv-foot">删除后库里也会下架；30 天内能在「最近删除」找回。</span>}
      <input ref={verRef} type="file" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) onNewVersion(x); }} />
      {dlg === 'scope' && <ScopeDialog title="谁能查到" value={{ v: f.visibility, ids: (f.shareDepts ?? []).map((d) => d.id), names: shareNames }}
        depts={depts} myDeptId={myDeptId} myDeptName={myDeptName} onClose={() => setDlg(null)}
        onOk={(s) => save({ visibility: s.v, shareDeptIds: s.ids })} />}
      {dlg === 'rename' && <NameDialog title="重命名" initial={f.fileName} ok="改名" onOk={(v) => save({ name: v })} onClose={() => setDlg(null)} />}
      {dlg === 'move' && <MoveDialog folders={folders} current={f.folderId} onClose={() => setDlg(null)}
        onOk={(t) => save(t === null ? { toRoot: true } : { folderId: t })} />}
      {dlg === 'delete' && (
        <Dialog title={`删除「${f.fileName}」？`} onClose={() => setDlg(null)} actions={<>
          <button type="button" className="gbtn dv-b" onClick={() => setDlg(null)}>取消</button>
          <button type="button" className="pbtn dv-b dv-red" onClick={() => void del(`/api/drive/files/${f.id}`).then(() => { setDlg(null); onDeleted(); }, (e) => setErr(errText(e, '没删成')))}>
            <Icon name="trash" size={15} />删除
          </button>
        </>}>
          删除后<b>库里也会下架</b>，你和主管在助手里都查不到了。<br />30 天内能在「最近删除」找回，找回后重新交主管审核。
        </Dialog>
      )}
    </aside>
  );
}

// ── 分享范围（上传人自己定，不用审，改了立刻生效） ─────────
const SCOPE_ICON: Record<DocVisibility, string> = { Owner: 'lock', Department: 'users', Departments: 'share', Company: 'globe' };
function scopeText(v: DocVisibility, names: string[] = []) {
  if (v !== 'Departments') return VIS[v][0];
  if (names.length === 0) return '指定部门';
  return names.length <= 2 ? names.join('、') : `${names[0]} 等 ${names.length} 个部门`;
}
/** 一句话说谁能查到（上传进度里用）。 */
function scopeSentence(v: DocVisibility, names: string[], myDept: string | null) {
  if (v === 'Owner') return '只有你和你的部门主管';
  if (v === 'Department') return `${myDept ?? '本部门'}的人和你们部门主管`;
  if (v === 'Departments') return `${names.join('、') || '选的部门'}的人和你们部门主管`;
  return '全公司';
}
function ScopeTag({ v, names }: { v: DocVisibility; names?: string[] }) {
  return <span className="dv-scope"><Icon name={SCOPE_ICON[v]} size={13} /><span className="dv-ell">{scopeText(v, names)}</span></span>;
}
interface Share { v: DocVisibility; ids: string[]; names: string[] }

/** 选部门：按组织架构勾；勾了上级就含下面所有部门（下面的自动勾上、不能单独去掉）。 */
function DeptPicker({ depts, value, myDeptId, onOk, onClose }: {
  depts: DriveDept[]; value: string[]; myDeptId: string | null; onOk: (ids: string[]) => void; onClose: () => void;
}) {
  const [sel, setSel] = useState<Set<string>>(() => new Set(value));
  const [q, setQ] = useState('');
  const byId = useMemo(() => new Map(depts.map((d) => [d.id, d])), [depts]);
  const kids = useMemo(() => {
    const m = new Map<string | null, DriveDept[]>();
    for (const d of depts) { const k = d.parentId && byId.has(d.parentId) ? d.parentId : null; m.set(k, [...(m.get(k) ?? []), d]); }
    return m;
  }, [depts, byId]);
  const covered = (id: string) => { for (let p = byId.get(id)?.parentId ?? null; p; p = byId.get(p)?.parentId ?? null) if (sel.has(p)) return true; return false; };
  const toggle = (id: string) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else {
      n.add(id);
      const stack = [...(kids.get(id) ?? [])];   // 勾了上级，下面单独勾的就不用记了
      while (stack.length) { const c = stack.pop()!; n.delete(c.id); stack.push(...(kids.get(c.id) ?? [])); }
    }
    return n;
  });
  const total = (id: string): number => (byId.get(id)?.members ?? 0) + (kids.get(id) ?? []).reduce((n, c) => n + total(c.id), 0);
  const line = (d: DriveDept, depth: number) => {
    const cov = covered(d.id);
    const on = sel.has(d.id) || cov;
    return (
      <label key={d.id} className={'dv-dp-r' + (on ? ' on' : '')} style={{ paddingLeft: 8 + depth * 18 }}>
        <input type="checkbox" checked={on} disabled={cov} onChange={() => toggle(d.id)} />
        <span className="dv-ell">{d.name}</span>{d.id === myDeptId && <small>你所在的部门</small>}<em>{total(d.id)} 人</em>
      </label>
    );
  };
  const rows: React.ReactNode[] = [];
  const key = q.trim();
  if (key) depts.filter((d) => d.name.includes(key)).forEach((d) => rows.push(line(d, 0)));
  else { const walk = (parent: string | null, depth: number) => { for (const d of kids.get(parent) ?? []) { rows.push(line(d, depth)); walk(d.id, depth + 1); } }; walk(null, 0); }
  const chosen = [...sel].map((id) => byId.get(id)).filter((d): d is DriveDept => !!d);
  return (
    <Dialog title="分享给哪些部门" width={480} onClose={onClose} actions={<>
      <button type="button" className="gbtn dv-b" onClick={onClose}>取消</button>
      <button type="button" className="pbtn dv-b" disabled={sel.size === 0} onClick={() => onOk([...sel])}>确定</button>
    </>}>
      <label className="dv-search wide"><Icon name="search" size={15} /><input placeholder="找部门" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></label>
      <div className="dv-dp">{rows.length > 0 ? rows : <div className="dv-empty" style={{ padding: '24px 0' }}>没找到这个部门</div>}</div>
      <div className="dv-chips-row"><span className="dv-muted">已选 {chosen.length} 个部门：</span>
        {chosen.map((d) => <span key={d.id} className="dv-chip">{d.name}<button type="button" aria-label={`去掉${d.name}`} onClick={() => toggle(d.id)}><Icon name="x" size={12} /></button></span>)}
      </div>
      <div className="dv-hintline">勾上级部门就是它下面所有部门。你和你的部门主管始终能查到。</div>
    </Dialog>
  );
}

/** 选谁能查到：本人和主管 / 本部门 / 指定部门 / 全公司。 */
function ScopeDialog({ title, value, depts, myDeptId, myDeptName, onOk, onClose }: {
  title: string; value: Share; depts: DriveDept[]; myDeptId: string | null; myDeptName: string | null;
  onOk: (s: Share) => Promise<void> | void; onClose: () => void;
}) {
  const [v, setV] = useState<DocVisibility>(value.v);
  const [ids, setIds] = useState<string[]>(value.ids);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const names = ids.map((id) => depts.find((d) => d.id === id)?.name ?? '').filter((n) => n);
  const opts: [DocVisibility, string, string][] = [
    ['Owner', '本人和主管', '只有你和你的部门主管'],
    ['Department', '本部门', `${myDeptName ?? '你所在部门'}的人都能查`],
    ['Departments', '指定部门', '选几个部门（含它们下面的部门）'],
    ['Company', '全公司', '所有员工都能查（客户门户看不到）'],
  ];
  const ok = async () => {
    if (v === 'Departments' && ids.length === 0) { setPicking(true); return; }
    setBusy(true); setErr(null);
    try { await onOk({ v, ids: v === 'Departments' ? ids : [], names: v === 'Departments' ? names : [] }); onClose(); }
    catch (e) { setErr(errText(e, '没改成')); } finally { setBusy(false); }
  };
  return (
    <>
      <Dialog title={title} width={430} onClose={onClose} actions={<>
        <button type="button" className="gbtn dv-b" onClick={onClose}>取消</button>
        <button type="button" className="pbtn dv-b" disabled={busy} onClick={() => void ok()}>确定</button>
      </>}>
        <div className="dv-radios">
          {opts.map(([k, t, sub]) => (
            <button key={k} type="button" className={'dv-radio' + (v === k ? ' on' : '')} onClick={() => { setV(k); if (k === 'Departments' && ids.length === 0) setPicking(true); }}>
              <i /><span><b className="dv-radio-t"><Icon name={SCOPE_ICON[k]} size={14} />{t}</b><em>{sub}</em></span>
            </button>
          ))}
        </div>
        {v === 'Departments' && (
          <div className="dv-chips-row" style={{ marginTop: 10 }}>
            {names.map((n) => <span key={n} className="dv-chip">{n}</span>)}
            <button type="button" className="dv-link u" onClick={() => setPicking(true)}>{ids.length > 0 ? '改选部门' : '选部门'}</button>
          </div>
        )}
        <div className="dv-hintline">文件入库后就按这个范围能查到；以后随时能改，改了立刻生效，不用再审。</div>
        {err && <div className="dv-err">{err}</div>}
      </Dialog>
      {picking && <DeptPicker depts={depts} value={ids} myDeptId={myDeptId} onClose={() => setPicking(false)}
        onOk={(x) => { setIds(x); setV('Departments'); setPicking(false); }} />}
    </>
  );
}

/** 上传前的弹窗（设计稿 DriveUpload2）：每个文件一行（资料类型能先选，不选就让系统按文件名猜）；选传上去后谁能查到；底下写交给谁审。 */
function UploadDialog({ picked, dest, categories, value, depts, myDeptId, myDeptName, approver, auto, onOk, onClose }: {
  picked: Picked[]; dest: string; categories: string[]; value: Share; depts: DriveDept[]; myDeptId: string | null; myDeptName: string | null;
  approver: string | null; auto: boolean; onOk: (share: Share, cats: string[]) => void; onClose: () => void;
}) {
  const [cats, setCats] = useState<string[]>(() => picked.map(() => ''));
  const [v, setV] = useState<DocVisibility>(value.v);
  const [ids, setIds] = useState<string[]>(value.ids);
  const [picking, setPicking] = useState(false);
  const names = ids.map((id) => depts.find((d) => d.id === id)?.name ?? '').filter((n) => n);
  const opts: [DocVisibility, string, string][] = [
    ['Owner', '本人和主管', approver ? `只有你和${approver}能查到` : '只有你和你的部门主管'],
    ['Department', '本部门', `${myDeptName ?? '你所在部门'}（含下级部门）的同事`],
    ['Departments', '指定部门', '勾几个部门；勾上级就是它下面所有部门'],
    ['Company', '全公司', '公司所有人都能查到'],
  ];
  const ok = () => {
    if (v === 'Departments' && ids.length === 0) { setPicking(true); return; }
    onOk({ v, ids: v === 'Departments' ? ids : [], names: v === 'Departments' ? names : [] }, cats);
  };
  const n = picked.length;
  return (
    <>
      <Dialog title={`上传 ${n} 个文件`} width={620} onClose={onClose} actions={<>
        <span className="up-who">
          {auto
            ? <>你是部门主管，传完直接入库</>
            : <><span className="dv-ava">{(approver ?? '管').slice(0, 1)}</span>传完交给<b>{approver ?? '系统管理员'}</b>{approver ? '（部门主管）' : ''}审核</>}
        </span>
        <button type="button" className="gbtn dv-b" onClick={onClose}>取消</button>
        <button type="button" className="pbtn dv-b" onClick={ok}><Icon name="upload" size={15} />上传 {n} 个文件</button>
      </>}>
        <div className="up-dest">到「{dest}」</div>
        <div className="up-files sc">
          {picked.map((f, i) => (
            <div key={i} className="up-f">
              <FileTile name={f.file.name} size={26} />
              <span className="up-f-t"><b title={[...f.dirs, f.file.name].join(' / ')}>{[...f.dirs, f.file.name].join(' / ')}</b><small className="m">{fmtSize(f.file.size)}</small></span>
              <select className="inp up-cat" value={cats[i]} aria-label="资料类型" onChange={(e) => setCats((c) => c.map((x, j) => (j === i ? e.target.value : x)))}>
                <option value="">系统按文件名猜</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          ))}
        </div>
        <div className="dv-hintline">资料类型不选就让系统按文件名猜；不对的话，传完在文件详情里也能改。</div>
        <div className="up-sec">传上去后谁能查到</div>
        <div className="dv-radios up-radios">
          {opts.map(([k, t, sub]) => (
            <button key={k} type="button" className={'dv-radio' + (v === k ? ' on' : '')} onClick={() => { setV(k); if (k === 'Departments' && ids.length === 0) setPicking(true); }}>
              <i /><span><b className="dv-radio-t"><Icon name={SCOPE_ICON[k]} size={14} />{t}</b><em>{sub}</em></span>
            </button>
          ))}
        </div>
        {v === 'Departments' && (
          <div className="dv-chips-row" style={{ marginTop: 10 }}>
            {names.map((x) => <span key={x} className="dv-chip">{x}</span>)}
            <button type="button" className="dv-link u" onClick={() => setPicking(true)}>{ids.length > 0 ? '+ 改选部门' : '+ 选部门'}</button>
          </div>
        )}
        <div className="dv-hintline">分享不用审；以后在文件详情里随时能改，改了立刻生效。下次上传默认还是这个范围。</div>
      </Dialog>
      {picking && <DeptPicker depts={depts} value={ids} myDeptId={myDeptId} onClose={() => setPicking(false)}
        onOk={(x) => { setIds(x); setV('Departments'); setPicking(false); }} />}
    </>
  );
}

/** 分享给我的一份：谁分享的、什么时候、分享给谁、谁审核通过的；只能看和下载。mine：是我自己分享出去的。 */
function SharedDetail({ f, mine, myDeptName, onPreview, onClose }: { f: SharedFileRow; mine: boolean; myDeptName: string | null; onPreview: () => void; onClose: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const why = mine ? '这是你自己分享的，同事在这里看到的就是这一份。'
    : f.visibility === 'Company' ? '分享给了全公司，所以你能看到。'
    : f.visibility === 'Department' ? `你和${f.sharerName}在同一个部门，所以能看到。`
      : `分享给了你所在的部门${myDeptName ? `（${myDeptName}）` : ''}或它的上级部门，所以你能看到。`;
  return (
    <aside className="dv-side">
      <div className="dv-side-h"><span>文件详情</span><button type="button" className="dv-x" onClick={onClose} aria-label="关掉"><Icon name="x" size={15} /></button></div>
      <button type="button" className="dv-thumb" onClick={onPreview} title="预览"><ExtBadge name={f.fileName} size={52} /></button>
      <div className="dv-name"><b>{f.fileName}</b><span>{fmtSize(f.fileSize)}{f.docCategory ? ` · ${f.docCategory}` : ''}</span></div>
      <div className="dv-sharer">
        <span className="dv-ava">{f.sharerName.slice(0, 1)}</span>
        <div><b>{f.sharerName}{mine ? '（我）' : ''}{f.sharerDept && <small>{f.sharerDept}</small>}</b><span>{when(f.sharedAt)} 分享</span></div>
      </div>
      <div className="dv-kv"><span>分享给</span>
        {f.visibility === 'Departments'
          ? <span className="dv-chips-row">{f.shareDepts.map((d) => <span key={d.id} className="dv-chip">{d.name}</span>)}</span>
          : <b className="dv-vis"><Icon name={SCOPE_ICON[f.visibility]} size={13} />{scopeText(f.visibility)}</b>}
        <em>{why}</em>
      </div>
      {f.reviewerName && <div className="dv-kv"><span>审核</span><b>{f.reviewerName} 通过{f.reviewedAt ? ` · ${when(f.reviewedAt)}` : ''}</b></div>}
      {err && <div className="dv-err">{err}</div>}
      <div className="dv-acts">
        <button type="button" className="gbtn dv-b" onClick={onPreview}><Icon name="eye" size={15} />预览</button>
        <button type="button" className="gbtn dv-b" onClick={() => void download(`/api/files/${f.id}`, f.fileName).catch((e) => setErr(errText(e, '下载失败')))}><Icon name="download" size={15} />下载</button>
      </div>
      <span className="dv-foot">{mine ? '这是你自己分享的。要改名、改分享范围或删除，到「我的资料夹」里找到它再改。' : `别人分享的只能看和下载，不能改、不能删。有问题直接找${f.sharerName}。`}</span>
    </aside>
  );
}

// ── 右边：主管审核 ───────────────────────────────────
interface ReviewItem { id: string; title: string; fileName: string; fileSize: number; uploadedAt: string; docCategory: string | null; customerName: string | null; uploaderName: string | null;
  visibility?: DocVisibility; shareDeptNames?: string[] | null }

function ReviewPanel({ item, pos, total, categories, onNext, onDone, onPreview, onClose }: {
  item: ReviewItem; pos: number; total: number; categories: string[];
  onNext?: () => void; onDone: () => void; onPreview: () => void; onClose: () => void;
}) {
  const [cat, setCat] = useState(item.docCategory ?? '');
  const [customer, setCustomer] = useState(item.customerName ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setCat(item.docCategory ?? ''); setCustomer(item.customerName ?? ''); setReason(''); setErr(null); }, [item.id, item.docCategory, item.customerName]);
  const who = item.uploaderName ?? '他';
  const approve = async () => {
    setBusy(true); setErr(null);
    try {
      const changed: Record<string, string> = {};
      if (cat && cat !== item.docCategory) changed.docCategory = cat;
      if (customer.trim() && customer.trim() !== item.customerName) changed.customerName = customer.trim();
      if (Object.keys(changed).length > 0) await patch(`/api/drive/files/${item.id}`, changed);
      await post('/api/approvals/files/approve', { docIds: [item.id] });
      onDone();
    } catch (e) { setErr(errText(e, '没通过成')); } finally { setBusy(false); }
  };
  const reject = async () => {
    if (!reason.trim()) { setErr(`驳回要写原因，${who}能看到`); return; }
    setBusy(true); setErr(null);
    try { await post('/api/approvals/files/reject', { docIds: [item.id], reason: reason.trim() }); onDone(); }
    catch (e) { setErr(errText(e, '没驳回成')); } finally { setBusy(false); }
  };
  return (
    <aside className="dv-side review">
      <div className="dv-side-h">
        <b>审核{total > 0 ? ` · ${pos} / ${total}` : ''}</b>
        <span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
          {onNext && <button type="button" className="dv-link" onClick={onNext}>下一份 ›</button>}
          <button type="button" className="dv-x" onClick={onClose} aria-label="关掉"><Icon name="x" size={15} /></button>
        </span>
      </div>
      <button type="button" className="dv-thumb" onClick={onPreview} title="打开看全文"><ExtBadge name={item.fileName} size={52} /></button>
      <div className="dv-name">
        <b>{item.fileName}</b>
        <span>{who} · {when(item.uploadedAt)} · {fmtSize(item.fileSize)} · <button type="button" className="dv-link u" onClick={onPreview}>打开看全文</button></span>
      </div>
      <div className="dv-two">
        <label><span>资料类型</span>
          <select className="inp dv-sel" value={cat} onChange={(e) => setCat(e.target.value)}>
            {cat && !categories.includes(cat) && <option value={cat}>{cat}</option>}
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label><span>客户</span><input className="inp dv-sel" value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)} /></label>
      </div>
      <div className="dv-scopebox">
        <span>分享范围（{who}自己定，不用你审）</span>
        <b><Icon name={SCOPE_ICON[item.visibility ?? 'Owner']} size={15} />{scopeText(item.visibility ?? 'Owner', item.shareDeptNames ?? [])}</b>
        <em>{(item.visibility ?? 'Owner') === 'Owner' ? `通过入库后，只有${who}和主管能查到。` : '通过入库后，按这个范围能在助手里查到。'}你只看文件内容对不对、该不该入库。</em>
      </div>
      <label className="dv-reason"><span>驳回时写原因（会显示给{who}）</span>
        <textarea className="inp" rows={2} value={reason} maxLength={500} placeholder="比如：客户名写错了，应为……" onChange={(e) => setReason(e.target.value)} />
      </label>
      {err && <div className="dv-err">{err}</div>}
      <div className="dv-review-a">
        <button type="button" className="gbtn dv-b" disabled={busy} onClick={() => void reject()}><Icon name="x" size={15} />驳回</button>
        <button type="button" className="pbtn dv-b dv-go" disabled={busy} onClick={() => void approve()}><Icon name="check" size={15} stroke={2.4} />通过并入库</button>
      </div>
    </aside>
  );
}

// ── 右边：主管审注册 ─────────────────────────────────
function SignupPanel({ r, pos, total, onNext, onDone, onClose }: {
  r: SignupRow; pos: number; total: number; onNext?: () => void; onDone: () => void; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setReason(''); setErr(null); }, [r.id]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); onDone(); } catch (e) { setErr(errText(e, '没办成')); } finally { setBusy(false); }
  };
  const kv = (k: string, v: string) => <div className="dv-sk"><span>{k}</span><b>{v}</b></div>;
  return (
    <aside className="dv-side review">
      <div className="dv-side-h">
        <b>注册申请 · {pos} / {total}</b>
        <span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
          {onNext && <button type="button" className="dv-link" onClick={onNext}>下一份 ›</button>}
          <button type="button" className="dv-x" onClick={onClose} aria-label="关掉"><Icon name="x" size={15} /></button>
        </span>
      </div>
      <div className="dv-su">
        <span className="dv-su-ava">{r.displayName.slice(0, 1)}</span>
        <div><b>{r.displayName}</b><span>{when(r.submittedAt)} 提交</span></div>
      </div>
      <div>
        {kv('账号', r.username)}
        {r.employeeNo && kv('工号', r.employeeNo)}
        {kv('职位', r.positionName)}
        {kv('部门', r.departmentName)}
        {kv('通过后的角色', r.roleName)}
      </div>
      <div className="dv-note">认不出这个人、或者职位选错了，就驳回并写清楚；他改了能重新提交。</div>
      <label className="dv-reason"><span>驳回时写原因（他登录时能看到）</span>
        <textarea className="inp" rows={2} value={reason} maxLength={300} placeholder="比如：职位选错了，你是销售内勤" onChange={(e) => setReason(e.target.value)} />
      </label>
      {err && <div className="dv-err">{err}</div>}
      <div className="dv-review-a">
        <button type="button" className="gbtn dv-b" disabled={busy} onClick={() => {
          if (!reason.trim()) { setErr('驳回要写原因，他登录时能看到'); return; }
          void act(() => post(`/api/signups/${r.id}/reject`, { reason: reason.trim() }));
        }}><Icon name="x" size={15} />驳回</button>
        <button type="button" className="pbtn dv-b dv-go" disabled={busy} onClick={() => void act(() => post(`/api/signups/${r.id}/approve`, { setHead: false }))}>
          <Icon name="check" size={15} stroke={2.4} />通过
        </button>
      </div>
    </aside>
  );
}

// ── 左边：文件夹树 ───────────────────────────────────
function FolderBranch({ folders, parent, depth, active, open, onToggle, onOpen }: {
  folders: DriveFolderRow[]; parent: string | null; depth: number; active: string | null;
  open: Set<string>; onToggle: (id: string) => void; onOpen: (id: string) => void;
}) {
  return (
    <>
      {folders.filter((f) => f.parentId === parent).map((f) => {
        const kids = folders.some((x) => x.parentId === f.id);
        const isOpen = open.has(f.id);
        return (
          <React.Fragment key={f.id}>
            <div className={'dv-tr' + (active === f.id ? ' on' : '')} style={{ paddingLeft: 6 + depth * 16 }}>
              <button type="button" className="dv-caret" onClick={() => kids && onToggle(f.id)} aria-label={isOpen ? '收起' : '展开'} disabled={!kids}>
                {kids && <Icon name={isOpen ? 'down' : 'right'} size={13} />}
              </button>
              <button type="button" className="dv-tr-b" onClick={() => onOpen(f.id)}>
                <Icon name={active === f.id ? 'folderOpen' : 'folder'} size={15} /><span className="dv-ell">{f.name}</span>
                {f.pending > 0 ? <i className="dv-red">{f.pending}</i> : f.files > 0 ? <em>{f.files}</em> : null}
              </button>
            </div>
            {kids && isOpen && <FolderBranch folders={folders} parent={f.id} depth={depth + 1} active={active} open={open} onToggle={onToggle} onOpen={onOpen} />}
          </React.Fragment>
        );
      })}
    </>
  );
}

// ── 页面 ─────────────────────────────────────────────
type SharedKind = 'all' | 'company' | 'dept';
type View = { kind: 'drive'; owner: string | null; folder: string | null } | { kind: 'trash' } | { kind: 'queue' } | { kind: 'signups' }
  | { kind: 'shared'; sub: SharedKind } | { kind: 'sync' };

export default function FilesPage() {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ['drive-people'], queryFn: () => get<DrivePeople>('/api/drive/people') });
  const meId = people.data?.me.id ?? null;
  const [view, setView] = useState<View>({ kind: 'drive', owner: null, folder: null });
  // 在 RTQEN 桌面客户端里打开时，左边多一项「本地同步」，点了右边整块切过去（SyncView）；浏览器里问不到这个地址，就不显示
  const inClient = useInClient();
  const sync = useSyncStatus(inClient, view.kind === 'sync');
  // 同步还没开过时，在列表里对着某个文件夹点了「同步到电脑」：带着它去「本地同步」那一页，先在那里看清放在哪、再开启
  const [syncPreset, setSyncPreset] = useState<string | null>(null);
  // 客户端菜单里点「本地同步…」：main.tsx 的 RtqenBridge 先把人带到资料夹，再用这个记号 / 这个事件叫这一页切过去
  useEffect(() => {
    const show = () => { try { sessionStorage.removeItem('rtqen.openSync'); } catch { /* 存不了就算了 */ } setView({ kind: 'sync' }); setSel(null); };
    let asked = false;
    try { asked = sessionStorage.getItem('rtqen.openSync') === '1'; } catch { /* 读不了就当没有 */ }
    if (asked) show();
    window.addEventListener('rtqen-sync-show', show);
    return () => window.removeEventListener('rtqen-sync-show', show);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const owner = view.kind === 'drive' ? view.owner ?? meId : meId;
  const viewingMine = view.kind === 'drive' && owner === meId;
  const [search, setSearch] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  const [chip, setChip] = useState<'all' | Stage>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [layout, setLayout] = useState<'list' | 'grid'>(() => { try { return localStorage.getItem('drive-layout') === 'grid' ? 'grid' : 'list'; } catch { return 'list'; } });
  useEffect(() => { try { localStorage.setItem('drive-layout', layout); } catch { /* 无痕模式 */ } }, [layout]);
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set());
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [myOpen, setMyOpen] = useState(true);
  const [dlg, setDlg] = useState<null | { kind: 'newFolder' } | { kind: 'deleteMany' } | { kind: 'renameFolder' | 'moveFolder' | 'deleteFolder'; f: DriveFolderRow }
    | { kind: 'renameFile' | 'deleteFile'; f: DriveFileRow }>(null);
  // 列表里勾上的文件（批量删除、批量下载）
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const toggleCheck = (id: string) => setChecked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [conflict, setConflict] = useState<null | { name: string; existing: DriveFileRow; resolve: (c: 'version' | 'copy' | 'skip') => void }>(null);
  const [ups, setUps] = useState<UpItem[] | null>(null);
  // 选了 / 拖进来的文件：先弹窗选资料类型和谁能查到，确定了才传
  const [toUpload, setToUpload] = useState<Picked[] | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 传上去后谁能查到：上传人自己定，下次上传沿用（存在这台电脑的浏览器里）
  const [share, setShare] = useState<Share>(() => {
    try { const s = JSON.parse(localStorage.getItem('drive-share') ?? 'null') as Share | null; if (s && s.v) return s; } catch { /* 没存过 */ }
    return { v: 'Owner', ids: [], names: [] };
  });
  const saveShare = (s: Share) => { setShare(s); try { localStorage.setItem('drive-share', JSON.stringify(s)); } catch { /* 无痕模式 */ } };
  const [scopeDlg, setScopeDlg] = useState(false);
  // 分享给我的：上次看过的时间（之后新分享的标红点）
  const [seenAt, setSeenAt] = useState<string>(() => { try { return localStorage.getItem('drive-shared-seen') ?? ''; } catch { return ''; } });
  const [seenBase, setSeenBase] = useState('');

  const folderId = view.kind === 'drive' ? view.folder : null;
  const items = useQuery({
    queryKey: ['drive-items', owner, folderId, dq],
    enabled: view.kind === 'drive' && !!owner,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (folderId) qs.set('folderId', folderId);
      if (dq) qs.set('q', dq);
      return get<DriveListing>(`/api/drive/${owner}/items?${qs}`);
    },
    refetchInterval: (q) => ((q.state.data?.files ?? []).some((f) => ['pending', 'parsing'].includes(stageOf(f))) ? 8000 : false),
  });
  const myFolders = useQuery({ queryKey: ['drive-folders', meId], enabled: !!meId, queryFn: () => get<DriveFolderRow[]>(`/api/drive/${meId}/folders`) });
  const otherFolders = useQuery({ queryKey: ['drive-folders', owner], enabled: !!owner && owner !== meId, queryFn: () => get<DriveFolderRow[]>(`/api/drive/${owner}/folders`) });
  const trash = useQuery({ queryKey: ['drive-trash'], enabled: view.kind === 'trash', queryFn: () => get<DriveFileRow[]>('/api/drive/trash') });
  const canReview = !!people.data?.canReview;
  const queue = useQuery({ queryKey: ['approvals-files'], enabled: canReview, queryFn: () => get<DocRow[]>('/api/approvals/files'), refetchInterval: 30_000 });
  const signups = useQuery({ queryKey: ['signups', false], enabled: canReview, queryFn: () => get<SignupRow[]>('/api/signups'), refetchInterval: 60_000 });
  const signupRows = signups.data ?? [];
  const signupIdx = signupRows.findIndex((r) => r.id === sel);
  const depts = useQuery({ queryKey: ['drive-depts'], queryFn: () => get<DriveDept[]>('/api/drive/departments'), staleTime: 300_000 });
  const sharedAll = useQuery({ queryKey: ['drive-shared', 'all', ''], queryFn: () => get<SharedFileRow[]>('/api/drive/shared?kind=all'), refetchInterval: 120_000 });
  const sharedSub: SharedKind = view.kind === 'shared' ? view.sub : 'all';
  const shared = useQuery({
    queryKey: ['drive-shared', sharedSub, dq], enabled: view.kind === 'shared',
    queryFn: () => get<SharedFileRow[]>(`/api/drive/shared?kind=${sharedSub}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`),
  });
  const allShared = sharedAll.data ?? [];
  // 自己分享的也在列表里，但不算「新分享给我的」
  const fromOthers = allShared.filter((r) => r.sharerId !== meId);
  const newShared = seenAt ? fromOthers.filter((r) => Date.parse(r.sharedAt) > Date.parse(seenAt)).length : fromOthers.length;
  const selShared = view.kind === 'shared' ? (shared.data ?? []).find((r) => r.id === sel) ?? null : null;
  const cats = useQuery({ queryKey: ['vocab', 'doc_category'], queryFn: () => get<VocabRow[]>('/api/vocab/doc_category'), staleTime: 60_000 });
  const categories = useMemo(() => (cats.data ?? []).filter((v) => v.isActive).map((v) => v.value), [cats.data]);

  const refresh = () => {
    for (const k of ['drive-items', 'drive-folders', 'drive-people', 'drive-trash', 'approvals-files', 'approvals-summary', 'signups', 'drive-shared']) void qc.invalidateQueries({ queryKey: [k] });
  };

  const listing = items.data;
  const folders = viewingMine ? myFolders.data ?? [] : otherFolders.data ?? [];
  const files = useMemo(() => listing?.files ?? [], [listing]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: files.length };
    for (const f of files) { const s = stageOf(f); const k = s === 'failed' ? 'parsing' : s; c[k] = (c[k] ?? 0) + 1; }
    return c;
  }, [files]);
  const shownFiles = files.filter((f) => { const s = stageOf(f); return chip === 'all' || (s === 'failed' ? 'parsing' : s) === chip; });
  const selFile = files.find((f) => f.id === sel) ?? null;
  const queueRows = queue.data ?? [];
  const queueIdx = queueRows.findIndex((r) => r.id === sel);

  // 当前文件夹的上级都展开
  useEffect(() => {
    if (!folderId) return;
    const byId = new Map(folders.map((f) => [f.id, f]));
    setOpenFolders((s) => {
      const n = new Set(s);
      for (let p = byId.get(folderId)?.parentId ?? null; p; p = byId.get(p)?.parentId ?? null) n.add(p);
      return n;
    });
  }, [folderId, folders]);

  const go = (v: View) => { setView(v); setSel(null); setChip('all'); setSearch(''); setDq(''); setChecked(new Set()); };
  const openShared = (sub: SharedKind) => {
    // 记下这次之前看过的时间（列表里比它新的标红点），再把「看过」更新到现在
    setSeenBase(seenAt);
    const now = new Date().toISOString();
    setSeenAt(now);
    try { localStorage.setItem('drive-shared-seen', now); } catch { /* 无痕模式 */ }
    go({ kind: 'shared', sub });
  };
  const crumbs = useMemo(() => {
    const byId = new Map(folders.map((f) => [f.id, f]));
    const out: { id: string | null; name: string }[] = [];
    for (let p = folderId; p; p = byId.get(p)?.parentId ?? null) { const f = byId.get(p); if (!f) break; out.unshift({ id: f.id, name: f.name }); }
    return [{ id: null, name: viewingMine ? '我的资料夹' : listing?.ownerName ?? '' }, ...out];
  }, [folders, folderId, viewingMine, listing?.ownerName]);

  // ── 上传 ──
  const ask = (name: string, existing: DriveFileRow) => new Promise<'version' | 'copy' | 'skip'>((resolve) => setConflict({ name, existing, resolve }));
  /** 传文件。scope 不给就用上次选的范围；cats[i] 是第 i 个文件自己选的资料类型（空就让系统按文件名猜）。 */
  const startUpload = async (picked: Picked[], replaceId?: string, scope: Share = share, cats: string[] = []) => {
    if (picked.length === 0 || !meId) return;
    setError(null);
    const base = viewingMine ? folderId : null;
    const list: UpItem[] = picked.map((p, i) => ({ key: `${Date.now()}-${i}`, name: [...p.dirs, p.file.name].join(' / '), pct: 0, state: 'wait' }));
    setUps(list);
    const set = (i: number, p: Partial<UpItem>) => setUps((u) => (u ? u.map((x, j) => (j === i ? { ...x, ...p } : x)) : u));
    // 拖进来的文件夹：在当前位置建同名文件夹（已有就用已有的）
    const known = [...(myFolders.data ?? [])];
    const dirIds = new Map<string, string | null>([['', base]]);
    const folderFor = async (dirs: string[]): Promise<string | null> => {
      let parent = base;
      for (let d = 1; d <= dirs.length; d++) {
        const key = dirs.slice(0, d).join('/');
        if (dirIds.has(key)) { parent = dirIds.get(key) ?? null; continue; }
        const name = dirs[d - 1];
        const hit = known.find((f) => f.parentId === parent && f.name.toLowerCase() === name.toLowerCase());
        const id = hit ? hit.id : (await post<DriveFolderRow>('/api/drive/folders', { name, parentId: parent })).id;
        if (!hit) known.push({ id, parentId: parent, name, files: 0, pending: 0 });
        dirIds.set(key, id);
        parent = id;
      }
      return parent;
    };
    for (let i = 0; i < picked.length; i++) {
      const p = picked[i];
      try {
        const target = p.dirs.length > 0 ? await folderFor(p.dirs) : base;
        let opts: { folderId: string | null; replaceId?: string; asCopy?: boolean } = { folderId: target, replaceId };
        // 直接拖进当前文件夹的、和已有文件同名：问一句当新版本还是另存一份；文件夹里带进来的重名就另存一份
        const same = !replaceId && target === base ? files.find((f) => f.fileName.toLowerCase() === p.file.name.toLowerCase()) : undefined;
        if (same) {
          const c = await ask(p.file.name, same);
          if (c === 'skip') { set(i, { state: 'err', msg: '跳过了' }); continue; }
          opts = c === 'version' ? { folderId: target, replaceId: same.id } : { folderId: target, asCopy: true };
        } else if (!replaceId && p.dirs.length > 0) opts = { ...opts, asCopy: true };
        const withScope = opts.replaceId ? opts : { ...opts, visibility: scope.v, shareDeptIds: scope.v === 'Departments' ? scope.ids : undefined };
        set(i, { state: 'up' });
        const row = await uploadOne(p.file, withScope, (pct) => set(i, { pct }));
        // 上传时自己选了资料类型、和系统猜的不一样：传完马上改过来
        if (cats[i] && row.docCategory !== cats[i]) await patch(`/api/drive/files/${row.id}`, { docCategory: cats[i] });
        set(i, { state: 'done', pct: 100 });
      } catch (e) {
        set(i, { state: 'err', msg: errText(e, '没传上去') });
      }
      if (i % 5 === 4) refresh();
    }
    refresh();
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (!viewingMine) return;
    try { const got = await pickedFromDrop(e.dataTransfer); if (got.length > 0) setToUpload(got); } catch { setError('读不了拖进来的文件，换成点「上传」选文件试试'); }
  };

  // ── 渲染：左边 ──
  const p = people.data;
  const queueCount = queueRows.length;
  const byPerson = new Map<string, number>();
  for (const r of queueRows) byPerson.set(r.uploaderName ?? '', (byPerson.get(r.uploaderName ?? '') ?? 0) + 1);
  const tree = (
    <nav className="dv-tree sc" aria-label="文件夹">
      <div className="dvx-t">个人资料库</div>
      <button type="button" className="dvx-new" onClick={() => { if (!viewingMine) go({ kind: 'drive', owner: null, folder: null }); setDlg({ kind: 'newFolder' }); }}>
        <Icon name="circlePlus" size={20} stroke={1.6} />新建资料夹
      </button>
      <div className="dv-tl">我的创建</div>
      <div className={'dv-tr' + (viewingMine && !folderId ? ' on' : '')}>
        <button type="button" className="dv-caret" onClick={() => setMyOpen(!myOpen)} aria-label={myOpen ? '收起' : '展开'}><Icon name={myOpen ? 'down' : 'right'} size={13} /></button>
        <button type="button" className="dv-tr-b" onClick={() => go({ kind: 'drive', owner: null, folder: null })}>
          <Icon name="user" size={15} /><span className="dv-ell">{p?.me.name ?? '我'}</span>{p?.myDept && <small>{p.myDept}</small>}
          {(p?.me.pending ?? 0) > 0 && <em>{p?.me.pending} 待审</em>}
        </button>
      </div>
      {myOpen && <FolderBranch folders={myFolders.data ?? []} parent={null} depth={1} active={viewingMine ? folderId : null} open={openFolders}
        onToggle={(id) => setOpenFolders((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
        onOpen={(id) => go({ kind: 'drive', owner: null, folder: id })} />}
      {canReview && (
        <>
          <div className="dv-tl">审核</div>
          <div className={'dv-tr' + (view.kind === 'queue' ? ' on' : '')}>
            <span className="dv-caret" />
            <button type="button" className="dv-tr-b" data-guide="review" onClick={() => go({ kind: 'queue' })}>
              <Icon name="shield" size={15} /><span className="dv-ell">资料</span>{queueCount > 0 ? <i className="dv-red">{queueCount}</i> : <em>0</em>}
            </button>
          </div>
          <div className={'dv-tr' + (view.kind === 'signups' ? ' on' : '')}>
            <span className="dv-caret" />
            <button type="button" className="dv-tr-b" onClick={() => { go({ kind: 'signups' }); setSel(signupRows[0]?.id ?? null); }}>
              <Icon name="users" size={15} /><span className="dv-ell">注册申请</span>{signupRows.length > 0 ? <i className="dv-red">{signupRows.length}</i> : <em>0</em>}
            </button>
          </div>
        </>
      )}
      <div className="dv-tl" data-guide="shared">分享给我的</div>
      {([['all', '全部', 'share'], ['company', '全公司共享', 'globe'], ['dept', `分享给${p?.myDept ?? '我们部门'}`, 'users']] as const).map(([k, t, icn]) => {
        const n = k === 'all' ? allShared.length : allShared.filter((r) => (k === 'company' ? r.visibility === 'Company' : r.visibility !== 'Company')).length;
        return (
          <div key={k} className={'dv-tr' + (view.kind === 'shared' && view.sub === k ? ' on' : '')} style={k === 'all' ? undefined : { paddingLeft: 22 }}>
            <span className="dv-caret" />
            <button type="button" className="dv-tr-b" onClick={() => openShared(k)}>
              <Icon name={icn} size={15} /><span className="dv-ell">{t}</span>{k === 'all' && newShared > 0 ? <i className="dv-red">{newShared}</i> : <em>{n}</em>}
            </button>
          </div>
        );
      })}
      {(p?.groups.length ?? 0) > 0 && <div className="dv-tl">同事的资料夹</div>}
      {p?.groups.map((g) => {
        const gk = g.deptId ?? 'none';
        const gOpen = openGroups.has(gk) || g.people.some((x) => x.id === owner);
        const gPending = g.people.reduce((n, x) => n + x.pending, 0);
        return (
          <React.Fragment key={gk}>
            <div className="dv-tr">
              <button type="button" className="dv-caret" onClick={() => setOpenGroups((s) => { const n = new Set(s); if (n.has(gk)) n.delete(gk); else n.add(gk); return n; })}>
                <Icon name={gOpen ? 'down' : 'right'} size={13} />
              </button>
              <button type="button" className="dv-tr-b" onClick={() => setOpenGroups((s) => new Set(s).add(gk))}>
                <Icon name="building" size={15} /><span className="dv-ell">{g.deptName}</span>
                {gPending > 0 && !gOpen ? <i className="dv-red">{gPending}</i> : <em>{g.people.length} 人</em>}
              </button>
            </div>
            {gOpen && g.people.map((x) => {
              const on = view.kind === 'drive' && owner === x.id;
              return (
                <React.Fragment key={x.id}>
                  <div className={'dv-tr' + (on && !folderId ? ' on' : '')} style={{ paddingLeft: 22 }}>
                    <span className="dv-caret" />
                    <button type="button" className="dv-tr-b" onClick={() => go({ kind: 'drive', owner: x.id, folder: null })}>
                      <Icon name="user" size={15} /><span className="dv-ell">{x.name}</span>{x.pending > 0 && <i className="dv-red">{x.pending}</i>}
                    </button>
                  </div>
                  {on && <FolderBranch folders={otherFolders.data ?? []} parent={null} depth={2} active={folderId} open={openFolders}
                    onToggle={(id) => setOpenFolders((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
                    onOpen={(id) => go({ kind: 'drive', owner: x.id, folder: id })} />}
                </React.Fragment>
              );
            })}
          </React.Fragment>
        );
      })}
      <div className="dv-sep" />
      <div className={'dv-tr' + (view.kind === 'trash' ? ' on' : '')}>
        <span className="dv-caret" />
        <button type="button" className="dv-tr-b" data-guide="trash" onClick={() => go({ kind: 'trash' })}><Icon name="trash" size={15} /><span className="dv-ell">最近删除</span></button>
      </div>
      {inClient && (
        <div className={'dv-tr' + (view.kind === 'sync' ? ' on' : '')}>
          <span className="dv-caret" />
          <button type="button" className="dv-tr-b" data-guide="sync" onClick={() => { setSyncPreset(null); go({ kind: 'sync' }); }}>
            <Icon name="refresh" size={15} /><span className="dv-ell">本地同步</span>
            {sync.data?.sync.enabled && <i className={'dv-sy-dot ' + syncTone(sync.data.sync)} title={sync.data.sync.text} />}
          </button>
        </div>
      )}
      <div className="dv-hint">
        <b><Icon name="lock" size={13} />谁能查到</b>
        {p?.autoApprove
          ? '你是部门主管，自己交的直接通过、自动入库；默认只有你和你的上级主管能在助手里查到。'
          : <>放进来的资料由<b>{p?.approverName ?? '系统管理员'}</b>{p?.approverName ? '（部门主管）' : ''}审核，通过后只有你和主管能在助手里查到。</>}
      </div>
    </nav>
  );

  // ── 渲染：中间 ──
  // ── 渲染：右边上面（稿「技能库-资料夹」）：图标、名字、几个文件、一句说明，右上角改名 / 移动 / 删除文件夹；
  // 下面一行：搜索、按状态筛、列表 / 大图标、批量删除、批量下载、上传文件 ──
  const curFolder = folderId ? folders.find((f) => f.id === folderId) ?? null : null;
  const sharedTitle = view.kind === 'shared' ? (view.sub === 'company' ? '全公司共享' : view.sub === 'dept' ? `分享给${p?.myDept ?? '我们部门'}` : '分享给我的') : '';
  const crumbsNode = (
    <span className="dv-crumbs">
      {crumbs.map((c, i) => (
        <React.Fragment key={c.id ?? 'root'}>
          {i > 0 && <Icon name="right" size={14} style={{ color: '#B4B4B4' }} />}
          {i === crumbs.length - 1 ? <span>{c.name}</span>
            : <button type="button" onClick={() => go({ kind: 'drive', owner: view.kind === 'drive' ? view.owner : null, folder: c.id })}>{c.name}</button>}
        </React.Fragment>
      ))}
    </span>
  );
  const info: { title: React.ReactNode; count: string; desc: string } =
    view.kind === 'trash' ? { title: '最近删除', count: `${trash.data?.length ?? 0}个文件`, desc: '删除 30 天后自动彻底删掉；找回的文件要重新交主管审核' }
      : view.kind === 'sync' ? { title: '本地同步', count: sync.data?.sync.enabled ? `${sync.data.sync.tracked}个文件` : '还没开启', desc: '把「我的资料夹」放一份到这台电脑上，两边互相跟着变；只在 RTQEN 客户端里有' }
      : view.kind === 'signups' ? { title: '注册申请', count: `${signupRows.length}个申请`, desc: '选了本部门（含下级部门）非管理岗职位的人；通过后就能登录' }
        : view.kind === 'queue' ? { title: '待我审核', count: `${queueRows.length}个文件`, desc: '本部门（含下级部门）同事交上来的资料；选中一份，右边审' }
          : view.kind === 'shared' ? { title: dq ? `找「${dq}」` : sharedTitle, count: `${shared.data?.length ?? 0}个文件`, desc: '同事分享给全公司、给你们部门的资料；只能看和下载' }
            : { title: dq ? `找「${dq}」` : crumbsNode, count: `${files.length}个文件`,
              desc: viewingMine ? '自己的资料放这里：拖进来就上传，部门主管审核通过后入库' : `${listing?.ownerName ?? ''} 的资料夹 · 只能看，不能改` };
  const head = (
    <div className="dv-head">
      <img className="dvx-ic" src="/front/kb-doc.png" alt="" width={48} height={48} />
      <div className="dv-head-t">
        <h1>{info.title}</h1>
        <div className="dvx-meta"><span className="dvx-cnt">{info.count}</span><span className="dvx-desc" title={info.desc}>{info.desc}</span></div>
      </div>
      {viewingMine && curFolder && !dq && (
        <div className="dvx-tools">
          <button type="button" title="文件夹改名" aria-label="文件夹改名" onClick={() => setDlg({ kind: 'renameFolder', f: curFolder })}><Icon name="edit" size={19} stroke={1.5} /></button>
          <button type="button" title="移动文件夹" aria-label="移动文件夹" onClick={() => setDlg({ kind: 'moveFolder', f: curFolder })}><Icon name="folderInput" size={19} stroke={1.5} /></button>
          <button type="button" title="删除文件夹" aria-label="删除文件夹" onClick={() => setDlg({ kind: 'deleteFolder', f: curFolder })}><Icon name="trash" size={19} stroke={1.5} /></button>
        </div>
      )}
    </div>
  );
  const checkedFiles = view.kind === 'drive' ? files.filter((f) => checked.has(f.id)) : [];
  const downloadMany = async (list: DriveFileRow[]) => {
    for (const f of list) { try { await download(`/api/files/${f.id}`, f.fileName); } catch (e) { setError(errText(e, `「${f.fileName}」下载失败`)); } }
  };
  // 本地同步（只在 RTQEN 客户端里）：自己资料夹最外层的文件夹可以同步到这台电脑。客户端报上来的 tops 就是这些文件夹，对得上号的才有同步这回事
  const syncState = inClient && viewingMine ? sync.data?.sync : undefined;
  const syncable = (id: string) => !!syncState && syncState.phase !== 'need_login' && syncState.tops.some((t) => t.id === id);
  const setTopSync = async (f: DriveFolderRow, on: boolean) => {
    const st = syncState;
    if (!st) return;
    if (on && !st.enabled) { setSyncPreset(f.id); go({ kind: 'sync' }); return; }
    if (!on && !confirmUnsync(f.name)) return;
    const ids = st.tops.filter((t) => t.picked && t.id !== f.id).map((t) => t.id);
    if (on) ids.push(f.id);
    try { await syncCall('picks', { picks: ids, rootFiles: st.rootFiles }); } catch (e) { setError(e instanceof Error ? e.message : '没改成'); }
    sync.reload();
  };
  // 「本地同步」这一页没有搜索、上传这些，整条不要
  const bar = view.kind === 'sync' ? null : (
    <div className="dvx-bar">
      {(view.kind === 'drive' || view.kind === 'shared') && (
        <label className="dv-search"><Icon name="search" size={18} stroke={1.6} />
          <input placeholder={view.kind === 'shared' ? '找文件名、分享人' : '请输入搜索内容'} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}
      {view.kind === 'drive' && !dq && files.length > 0 && (
        <span className="dv-chips">
          {CHIPS.map((c) => (counts[c.key] ?? 0) > 0 || c.key === 'all' ? (
            <button key={c.key} type="button" className={chip === c.key ? 'on' : ''} onClick={() => setChip(c.key)}>{c.label}<b>{counts[c.key] ?? 0}</b></button>
          ) : null)}
        </span>
      )}
      <span className="dvx-acts">
        {view.kind === 'drive' && (
          <span className="dv-toggle">
            <button type="button" className={layout === 'list' ? 'on' : ''} onClick={() => setLayout('list')} aria-label="列表" title="列表"><Icon name="list" size={16} /></button>
            <button type="button" className={layout === 'grid' ? 'on' : ''} onClick={() => setLayout('grid')} aria-label="大图标" title="大图标"><Icon name="grid" size={16} /></button>
          </span>
        )}
        {view.kind === 'drive' && viewingMine && inClient && (
          <button type="button" className="dvx-btn dv-sy-mgr" title="本地同步：哪些文件夹在和这台电脑同步、同步记录、设置" onClick={() => { setSyncPreset(null); go({ kind: 'sync' }); }}>
            <Icon name="refresh" size={15} />同步管理{syncState?.enabled && <i className={'dv-sy-dot ' + syncTone(syncState)} />}
          </button>
        )}
        {view.kind === 'drive' && viewingMine && (
          <button type="button" className="dvx-btn" disabled={checkedFiles.length === 0} title={checkedFiles.length ? `删除勾上的 ${checkedFiles.length} 个文件` : '先在列表里勾上文件'}
            onClick={() => setDlg({ kind: 'deleteMany' })}>批量删除</button>
        )}
        {view.kind === 'drive' && (
          <button type="button" className="dvx-btn" disabled={checkedFiles.length === 0} title={checkedFiles.length ? `下载勾上的 ${checkedFiles.length} 个文件` : '先在列表里勾上文件'}
            onClick={() => void downloadMany(checkedFiles)}>批量下载</button>
        )}
        <button type="button" className="dvx-btn pri" data-guide="upload" onClick={() => { if (!viewingMine) go({ kind: 'drive', owner: null, folder: null }); fileRef.current?.click(); }}>
          {viewingMine ? '上传文件' : '上传到我的'}
        </button>
      </span>
    </div>
  );
  const banner = canReview && queueCount > 0 && view.kind !== 'queue' && (
    <div className="dv-banner">
      <span className="dv-banner-i"><Icon name="shield" size={16} /></span>
      <div>
        <b>有 {queueCount} 份资料等你审核</b>
        <span>{[...byPerson.entries()].slice(0, 4).map(([n, c]) => `${n || '同事'} ${c} 份`).join(' · ')}</span>
      </div>
      <button type="button" className="pbtn dv-b dv-red" onClick={() => { go({ kind: 'queue' }); setSel(queueRows[0]?.id ?? null); }}>一份份审<Icon name="right" size={14} /></button>
    </div>
  );

  const folderRows = view.kind === 'drive' ? listing?.folders ?? [] : [];
  const row = (f: DriveFileRow, note?: React.ReactNode) => {
    const st = stageOf(f);
    const sub = note ?? (st === 'rejected' ? <span className="dv-bad">驳回：{f.reviewNote}</span>
      : st === 'pending' ? (viewingMine ? `等${p?.approverName ?? '管理员'}审核` : `${listing?.ownerName ?? ''} 交的`)
        : st === 'failed' ? <span className="dv-bad" title={f.parseError ?? undefined}>{f.parseError ?? '解析没成功，管理员会处理'}</span>
          : st === 'parsing' ? '审核通过，正在解析' : st === 'stored' ? '只存档，助手读不了里面的内容' : [f.docCategory, f.folderPath].filter(Boolean).join(' · '));
    return (
      <div key={f.id} className={'dv-row dvx-r' + (sel === f.id ? ' on' : '')} onClick={() => setSel(f.id)} onDoubleClick={() => setPreview({ id: f.id, name: f.fileName })}>
        <span className="dvx-ck" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`勾上${f.fileName}`} checked={checked.has(f.id)} onChange={() => toggleCheck(f.id)} /></span>
        <div className="dv-c-name">
          <ExtBadge name={f.fileName} />
          <div className="dv-c-t">
            <span className="dv-c-n"><span className="dv-ell">{f.fileName}</span>
              {f.version > 1 && <span className="dv-tag">第 {f.version} 版</span>}
              {f.classification === 'Confidential' && <Icon name="lock" size={12} style={{ color: 'var(--ink-3)', flexShrink: 0 }} />}
            </span>
            {sub && <span className="dv-sub dv-ell">{sub}</span>}
          </div>
        </div>
        <span className="dv-m dvx-date">{stamp(f.uploadedAt)}</span>
        <span><StatusPill r={f} /></span>
        <span className="dvx-scope"><ScopeTag v={f.visibility} names={(f.shareDepts ?? []).map((d) => d.name)} /></span>
        <span className="dvx-ops" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          {viewingMine && <button type="button" onClick={() => setDlg({ kind: 'renameFile', f })}>修改名称</button>}
          <button type="button" onClick={() => void download(`/api/files/${f.id}`, f.fileName).catch((e) => setError(errText(e, '下载失败')))}>下载文件</button>
          {viewingMine && <button type="button" onClick={() => setDlg({ kind: 'deleteFile', f })}>删除文件</button>}
        </span>
      </div>
    );
  };
  const folderRow = (f: DriveFolderRow) => {
    const can = syncable(f.id);
    const ss = can ? topStatus(syncState, f.id) : null;
    return (
    <div key={f.id} className="dv-row dvx-r" onClick={() => go({ kind: 'drive', owner: view.kind === 'drive' ? view.owner : null, folder: f.id })}>
      <span className="dvx-ck" />
      <div className="dv-c-name">
        <span className="dv-fold"><Icon name="folder" size={16} />{ss && <SyncMark tone={ss.tone} />}</span>
        <div className="dv-c-t"><span className="dv-c-n"><span className="dv-ell">{f.name}</span></span><span className="dv-sub">{f.files} 个文件{f.pending > 0 ? ` · ${f.pending} 份待审核` : ''}{ss ? ` · ${ss.text}` : ''}</span></div>
      </div>
      <span /><span />
      <span className="dvx-scope" onClick={(e) => e.stopPropagation()}>
        {can && (ss
          ? <button type="button" className="dv-sy-tog" title="不再让这个文件夹和电脑上那一份互相跟着变；两边的文件都不动" onClick={() => void setTopSync(f, false)}>取消同步</button>
          : <button type="button" className="dv-sy-tog go" title="在这台电脑上放一份，两边互相跟着变" onClick={() => void setTopSync(f, true)}><Icon name="refresh" size={13} />同步到电脑</button>)}
      </span>
      <span className="dvx-ops" onClick={(e) => e.stopPropagation()}>
        {viewingMine && <>
          <button type="button" onClick={() => setDlg({ kind: 'renameFolder', f })}>修改名称</button>
          <button type="button" onClick={() => setDlg({ kind: 'moveFolder', f })}>移动</button>
          <button type="button" onClick={() => setDlg({ kind: 'deleteFolder', f })}>删除</button>
        </>}
      </span>
    </div>
    );
  };

  let middle: React.ReactNode;
  if (view.kind === 'sync') {
    middle = <SyncView data={sync.data} reload={sync.reload} preset={syncPreset} onOpenWeb={(id) => go({ kind: 'drive', owner: null, folder: id })} />;
  } else if (view.kind === 'trash') {
    const rows = trash.data ?? [];
    middle = (
      <div className="dv-mid">
        {trash.isLoading ? <div className="dv-pad"><Spinner text="载入…" /></div> : rows.length === 0 ? <div className="dv-empty">没有删掉的文件。</div> : (
          <div className="dv-list sc">
            {rows.map((f) => (
              <div key={f.id} className="dv-row trash">
                <div className="dv-c-name"><ExtBadge name={f.fileName} /><div className="dv-c-t"><span className="dv-c-n"><span className="dv-ell">{f.fileName}</span></span>
                  <span className="dv-sub">{f.deletedAt ? `${when(f.deletedAt)} 删的` : ''}</span></div></div>
                <span className="dv-m">{f.docCategory ?? '—'}</span>
                <span className="dv-m">{fmtSize(f.fileSize)}</span>
                <span className="dv-trash-a">
                  <button type="button" className="gbtn dv-b sm" onClick={() => void post(`/api/drive/trash/${f.id}/restore`).then(refresh, (e) => setError(errText(e, '没找回来')))}><Icon name="undo" size={14} />找回</button>
                  <button type="button" className="gbtn dv-b sm dv-danger" onClick={() => {
                    if (window.confirm(`彻底删除「${f.fileName}」？删了就找不回来了。`)) void del(`/api/drive/trash/${f.id}`).then(refresh, (e) => setError(errText(e, '没删成')));
                  }}>彻底删除</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  } else if (view.kind === 'signups') {
    middle = (
      <div className="dv-mid">
        {signups.isLoading ? <div className="dv-pad"><Spinner text="载入…" /></div> : signupRows.length === 0 ? <div className="dv-empty">没有等审批的注册。</div> : (
          <div className="dv-list sc">
            <div className="dv-row dv-hd"><span>申请人</span><span>职位</span><span>部门</span><span>提交</span><span /></div>
            {signupRows.map((r) => (
              <div key={r.id} className={'dv-row' + (sel === r.id ? ' on' : '')} onClick={() => setSel(r.id)}>
                <div className="dv-c-name"><span className="dv-su-ava sm">{r.displayName.slice(0, 1)}</span>
                  <div className="dv-c-t"><span className="dv-c-n"><span className="dv-ell">{r.displayName}</span></span><span className="dv-sub dv-ell">{r.username}{r.employeeNo ? ` · ${r.employeeNo}` : ''}</span></div></div>
                <span className="dv-m">{r.positionName}</span>
                <span className="dv-m">{r.departmentName}</span>
                <span className="dv-m">{when(r.submittedAt)}</span>
                <span />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  } else if (view.kind === 'shared') {
    const rowsS = shared.data ?? [];
    middle = (
      <div className="dv-mid">
        {shared.isLoading ? <div className="dv-pad"><Spinner text="载入…" /></div> : rowsS.length === 0 ? <div className="dv-empty">{dq ? '没找到。' : '还没有人分享资料给你。'}</div> : (
          <div className="dv-list sc">
            <div className="dv-row dv-hd shared"><span>名称</span><span>分享人</span><span>分享给</span><span>资料类型</span><span>分享时间</span></div>
            {rowsS.map((r) => {
              const mine = r.sharerId === meId;
              const isNew = !mine && !!seenBase && Date.parse(r.sharedAt) > Date.parse(seenBase);
              return (
                <div key={r.id} className={'dv-row shared' + (sel === r.id ? ' on' : '')} onClick={() => setSel(r.id)} onDoubleClick={() => setPreview({ id: r.id, name: r.fileName })}>
                  <div className="dv-c-name"><ExtBadge name={r.fileName} /><div className="dv-c-t"><span className="dv-c-n">
                    <span className="dv-ell" style={isNew ? { fontWeight: 600 } : undefined}>{r.fileName}</span>{isNew && <i className="dv-newdot" title="新分享的" />}
                  </span></div></div>
                  <span className="dv-who"><span className="dv-ava sm">{r.sharerName.slice(0, 1)}</span><span><b>{r.sharerName}{mine ? '（我）' : ''}</b><small>{r.sharerDept ?? ''}</small></span></span>
                  <span><ScopeTag v={r.visibility} names={r.shareDepts.map((d) => d.name)} /></span>
                  <span className="dv-m">{r.docCategory ?? '—'}</span>
                  <span className="dv-m">{when(r.sharedAt)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  } else if (view.kind === 'queue') {
    middle = (
      <div className="dv-mid">
        {queue.isLoading ? <div className="dv-pad"><Spinner text="载入…" /></div> : queueRows.length === 0 ? <div className="dv-empty">都审完了。</div> : queueIdx >= 0 ? (
          // 选中一份：左边一份份、中间直接看原文（设计稿 DriveReview2），右边审
          <div className="rv-split">
            <div className="rv-list sc">
              {queueRows.map((r) => (
                <button key={r.id} type="button" className={'rv-it' + (sel === r.id ? ' on' : '')} onClick={() => setSel(r.id)}>
                  <FileTile name={r.fileName} size={22} />
                  <span className="rv-it-t"><b title={r.fileName}>{r.fileName}</b><small>{r.uploaderName ?? '同事'} · {when(r.uploadedAt)}</small></span>
                </button>
              ))}
            </div>
            <div className="rv-doc">
              <div className="rv-doc-h">
                <FileTile name={queueRows[queueIdx].fileName} size={22} />
                <b className="dv-ell">{queueRows[queueIdx].fileName}</b>
                <button type="button" className="gbtn dv-b sm" onClick={() => void download(`/api/files/${queueRows[queueIdx].id}`, queueRows[queueIdx].fileName).catch((e) => setError(errText(e, '下载失败')))}><Icon name="download" size={14} />下载原件</button>
                <button type="button" className="gbtn dv-b sm" onClick={() => setPreview({ id: queueRows[queueIdx].id, name: queueRows[queueIdx].fileName })}><Icon name="eye" size={14} />打开看全文</button>
              </div>
              <div className="rv-doc-b sc"><FileView key={queueRows[queueIdx].id} src={`/api/files/${queueRows[queueIdx].id}`} fileName={queueRows[queueIdx].fileName} /></div>
            </div>
          </div>
        ) : (
          <div className="dv-list sc">
            {queueRows.map((r) => (
              <div key={r.id} className={'dv-row' + (sel === r.id ? ' on' : '')} onClick={() => setSel(r.id)} onDoubleClick={() => setPreview({ id: r.id, name: r.fileName })}>
                <div className="dv-c-name"><ExtBadge name={r.fileName} /><div className="dv-c-t"><span className="dv-c-n"><span className="dv-ell">{r.fileName}</span></span>
                  <span className="dv-sub dv-ell">{r.uploaderName ?? '同事'} 交的{r.reviewHint ? ` · ${r.reviewHint}` : ''}</span></div></div>
                <span><StatusPill r={r} /></span>
                <span><ScopeTag v={r.visibility ?? 'Company'} names={r.shareDeptNames ?? []} /></span>
                <span className="dv-m">{r.docCategory ?? '—'}</span>
                <span className="dv-m">{when(r.uploadedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  } else {
    const empty = folderRows.length === 0 && shownFiles.length === 0;
    middle = (
      <div className={'dv-mid' + (drag ? ' drag' : '')}
        onDragOver={(e) => { if (viewingMine) { e.preventDefault(); setDrag(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
        onDrop={(e) => void onDrop(e)}>
        {banner}
        {items.isLoading ? <div className="dv-pad"><Spinner text="载入…" /></div> : items.isError ? <div className="dv-pad"><ErrorBox message={(items.error as Error).message} /></div>
          : empty ? (
            <div className="dv-empty">{dq ? '没找到。' : viewingMine ? '这里还是空的。手册、方案、图纸、技术协议都可以拖进来。' : '这里还是空的。'}</div>
          ) : layout === 'list' ? (
            <div className="dv-list sc">
              <div className="dv-row dv-hd dvx-r">
                <span className="dvx-ck"><input type="checkbox" aria-label="全选" checked={shownFiles.length > 0 && shownFiles.every((f) => checked.has(f.id))}
                  onChange={(e) => setChecked(e.target.checked ? new Set(shownFiles.map((f) => f.id)) : new Set())} /></span>
                <span>文件名称</span><span>上传日期</span><span>状态</span><span className="dvx-scope">谁能查到</span><span>操作</span>
              </div>
              {chip === 'all' && folderRows.map(folderRow)}
              {shownFiles.map((f) => row(f))}
            </div>
          ) : (
            <div className="dv-grid sc">
              {chip === 'all' && folderRows.map((f) => (
                <button key={f.id} type="button" className="dv-card" onClick={() => go({ kind: 'drive', owner: view.owner, folder: f.id })}>
                  <span className="dv-fold big"><Icon name="folder" size={26} />{syncable(f.id) && topStatus(syncState, f.id) && <SyncMark tone={topStatus(syncState, f.id)!.tone} />}</span><b className="dv-ell">{f.name}</b><span className="dv-sub">{f.files} 个文件</span>
                </button>
              ))}
              {shownFiles.map((f) => (
                <button key={f.id} type="button" className={'dv-card' + (sel === f.id ? ' on' : '')} onClick={() => setSel(f.id)} onDoubleClick={() => setPreview({ id: f.id, name: f.fileName })}>
                  <ExtBadge name={f.fileName} size={48} /><b className="dv-ell2">{f.fileName}</b><StatusPill r={f} />
                </button>
              ))}
            </div>
          )}
        {viewingMine && (
          <div className="dv-dropbar">
            <button type="button" className="dv-drop" onClick={() => fileRef.current?.click()}>
              <Icon name="cloudUpload" size={18} />把文件或整个文件夹拖到这里上传<span>· PDF、Word、Excel、PPT，可以一次拖很多个</span>
            </button>
            <div className="dv-dropscope">
              <span>传上去后谁能查到</span>
              <button type="button" className="dv-scope-btn" onClick={() => setScopeDlg(true)}><ScopeTag v={share.v} names={share.names} /><Icon name="down" size={14} /></button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── 渲染：右边 ──
  let side: React.ReactNode = null;
  if (view.kind === 'shared' && selShared) {
    side = <SharedDetail f={selShared} mine={selShared.sharerId === meId} myDeptName={p?.myDept ?? null} onPreview={() => setPreview({ id: selShared.id, name: selShared.fileName })} onClose={() => setSel(null)} />;
  } else if (view.kind === 'signups' && signupIdx >= 0) {
    const r = signupRows[signupIdx];
    side = <SignupPanel r={r} pos={signupIdx + 1} total={signupRows.length}
      onNext={signupRows.length > 1 ? () => setSel(signupRows[(signupIdx + 1) % signupRows.length].id) : undefined}
      onDone={() => { const next = signupRows[signupIdx + 1] ?? signupRows[signupIdx - 1]; setSel(next && next.id !== r.id ? next.id : null); refresh(); }}
      onClose={() => setSel(null)} />;
  } else if (view.kind === 'queue' && queueIdx >= 0) {
    const r = queueRows[queueIdx];
    side = <ReviewPanel item={r} pos={queueIdx + 1} total={queueRows.length} categories={categories}
      onNext={queueRows.length > 1 ? () => setSel(queueRows[(queueIdx + 1) % queueRows.length].id) : undefined}
      onDone={() => { const next = queueRows[queueIdx + 1] ?? queueRows[queueIdx - 1]; setSel(next && next.id !== r.id ? next.id : null); refresh(); }}
      onPreview={() => setPreview({ id: r.id, name: r.fileName })} onClose={() => setSel(null)} />;
  } else if (view.kind === 'drive' && selFile) {
    const reviewable = !viewingMine && canReview && selFile.review === 'Pending';
    side = reviewable
      ? <ReviewPanel item={{ ...selFile, uploaderName: listing?.ownerName ?? null, shareDeptNames: (selFile.shareDepts ?? []).map((d) => d.name) }} pos={0} total={0} categories={categories}
        onDone={() => { setSel(null); refresh(); }} onPreview={() => setPreview({ id: selFile.id, name: selFile.fileName })} onClose={() => setSel(null)} />
      : <FileDetail f={selFile} mine={viewingMine} approver={p?.approverName ?? null} categories={categories} folders={myFolders.data ?? []}
        depts={depts.data ?? []} myDeptId={p?.myDeptId ?? null} myDeptName={p?.myDept ?? null}
        onPreview={() => setPreview({ id: selFile.id, name: selFile.fileName })} onChanged={refresh} onClose={() => setSel(null)}
        onDeleted={() => { setSel(null); refresh(); }}
        onNewVersion={(file) => void startUpload([{ file, dirs: [] }], selFile.id)} />;
  }

  return (
    <div className="dv dvx">
      <div className="dv-body">
        {tree}
        <div className="dv-rt">
          {head}
          {bar}
          {error && <div style={{ padding: '10px 0 0 10px' }}><ErrorBox message={error} /></div>}
          <div className={'dv-rt-b' + (side ? ' has-side' : '')}>
            {middle}
            {side}
          </div>
        </div>
      </div>
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => {
        const list = Array.from(e.target.files ?? []); e.target.value = '';
        if (list.length > 0) setToUpload(list.map((file) => ({ file, dirs: [] })));
      }} />
      {ups && <UploadToast items={ups} approver={p?.approverName ?? null} auto={!!p?.autoApprove} scope={scopeSentence(share.v, share.names, p?.myDept ?? null)} onClose={() => setUps(null)} />}
      {toUpload && (
        <UploadDialog picked={toUpload} dest={crumbs.map((c) => c.name).join(' / ')} categories={categories} value={share}
          depts={depts.data ?? []} myDeptId={p?.myDeptId ?? null} myDeptName={p?.myDept ?? null}
          approver={p?.approverName ?? null} auto={!!p?.autoApprove}
          onClose={() => setToUpload(null)}
          onOk={(sc, cats) => { const list = toUpload; setToUpload(null); saveShare(sc); void startUpload(list, undefined, sc, cats); }} />
      )}
      {scopeDlg && <ScopeDialog title="传上去后谁能查到" value={share} depts={depts.data ?? []} myDeptId={p?.myDeptId ?? null} myDeptName={p?.myDept ?? null}
        onOk={(s) => saveShare(s)} onClose={() => setScopeDlg(false)} />}
      {preview && <DocPreviewModal src={`/api/files/${preview.id}`} fileName={preview.name} onClose={() => setPreview(null)} />}
      {conflict && (
        <Dialog title="已经有同名文件" onClose={() => { conflict.resolve('skip'); setConflict(null); }} actions={<>
          <button type="button" className="gbtn dv-b" onClick={() => { conflict.resolve('skip'); setConflict(null); }}>跳过</button>
          <button type="button" className="gbtn dv-b" onClick={() => { conflict.resolve('copy'); setConflict(null); }}>另存一份</button>
          <button type="button" className="pbtn dv-b" onClick={() => { conflict.resolve('version'); setConflict(null); }}>作为新版本</button>
        </>}>
          「{conflict.name}」在这个文件夹里已经有了（{STAGE[stageOf(conflict.existing)][0]}）。
          <ul className="dv-ul">
            <li><b>作为新版本</b>：重新交主管审；通过前旧版照常能查。</li>
            <li><b>另存一份</b>：名字后面加 (2)，两份都留着。</li>
          </ul>
        </Dialog>
      )}
      {dlg?.kind === 'renameFile' && <NameDialog title="修改名称" initial={dlg.f.fileName} ok="改名" onClose={() => setDlg(null)}
        onOk={async (name) => { await patch(`/api/drive/files/${dlg.f.id}`, { name }); refresh(); }} />}
      {(dlg?.kind === 'deleteFile' || dlg?.kind === 'deleteMany') && (() => {
        const list = dlg.kind === 'deleteFile' ? [dlg.f] : checkedFiles;
        return (
          <Dialog title={list.length === 1 ? `删除「${list[0].fileName}」？` : `删除勾上的 ${list.length} 个文件？`} onClose={() => setDlg(null)} actions={<>
            <button type="button" className="gbtn dv-b" onClick={() => setDlg(null)}>取消</button>
            <button type="button" className="pbtn dv-b dv-red" onClick={() => {
              void (async () => {
                const bad: string[] = [];
                for (const f of list) { try { await del(`/api/drive/files/${f.id}`); } catch { bad.push(f.fileName); } }
                setDlg(null); setChecked(new Set());
                if (list.some((f) => f.id === sel)) setSel(null);
                if (bad.length) setError(`没删掉：${bad.join('、')}`);
                refresh();
              })();
            }}><Icon name="trash" size={15} />删除</button>
          </>}>
            删除后<b>库里也会下架</b>，你和主管在助手里都查不到了。<br />30 天内能在「最近删除」找回，找回后重新交主管审核。
          </Dialog>
        );
      })()}
      {dlg?.kind === 'newFolder' && <NameDialog title="新建文件夹" initial="" ok="建好" onClose={() => setDlg(null)}
        onOk={async (name) => { await post('/api/drive/folders', { name, parentId: viewingMine ? folderId : null }); refresh(); }} />}
      {dlg?.kind === 'renameFolder' && <NameDialog title="文件夹改名" initial={dlg.f.name} ok="改名" onClose={() => setDlg(null)}
        onOk={async (name) => { await patch(`/api/drive/folders/${dlg.f.id}`, { name }); refresh(); }} />}
      {dlg?.kind === 'moveFolder' && <MoveDialog folders={myFolders.data ?? []} current={dlg.f.parentId} exclude={dlg.f.id} onClose={() => setDlg(null)}
        onOk={async (t) => { await patch(`/api/drive/folders/${dlg.f.id}`, t === null ? { toRoot: true } : { parentId: t }); refresh(); }} />}
      {dlg?.kind === 'deleteFolder' && (
        <Dialog title={`删除文件夹「${dlg.f.name}」？`} onClose={() => setDlg(null)} actions={<>
          <button type="button" className="gbtn dv-b" onClick={() => setDlg(null)}>取消</button>
          <button type="button" className="pbtn dv-b dv-red" onClick={() => {
            const f = dlg.f;
            void del<{ trashed: number }>(`/api/drive/folders/${f.id}`).then(() => {
              setDlg(null);
              if (folderId === f.id) go({ kind: 'drive', owner: null, folder: f.parentId });
              refresh();
            }, (e) => setError(errText(e, '没删成')));
          }}><Icon name="trash" size={15} />删除</button>
        </>}>
          里面的文件（连同子文件夹里的）都会进「最近删除」，<b>库里同时下架</b>；30 天内能找回。
        </Dialog>
      )}
    </div>
  );
}
