// 资料夹里的「本地同步」（同步管理）：只在 RTQEN 桌面客户端里有。把「我的资料夹」里选中的最外层文件夹放一份到这台电脑上，两边互相跟着变。
// 同步本身是客户端在做，这里只是它的设置和状态：读写的都是客户端本机入口才有的地址 /__rtqen/sync/…（浏览器里没有这些地址，也就没有这一页）。
// 样子是用户定的，参考的是钉钉的本地同步（2026-12-28）：入口跟着文件夹走（资料夹列表里文件夹上带同步标记、能直接点「同步到电脑」，见 FilesPage），
// 这一页分三个页签——同步的文件夹（一行一个文件夹）、同步记录、设置；在主窗口里切过去，不弹窗口。
// 样式在 drive.css 的 .dv-sy。
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';
import { FileTile } from '../../components/FileTypeIcon';

type Top = { id: string; name: string; files: number; picked: boolean };
type Skipped = { path: string; reason: string; detail: string };
type LogItem = { time: number; path: string; text: string };
type Progress = { path: string; up: boolean; done: number; total: number };
type Confirm = { remote: number; local: number; names: string[] };
/** 客户端报上来的同步状态。phase：off 没开 / need_login 还没认出登录 / paused 暂停 / no_root 同步文件夹不见了 / syncing / ok / confirm 要删太多先问 / error。 */
export type SyncState = {
  phase: 'off' | 'need_login' | 'paused' | 'no_root' | 'syncing' | 'ok' | 'confirm' | 'error';
  text: string; detail: string; user: string; approver: string; autoApprove: boolean;
  root: string; enabled: boolean; paused: boolean;
  tops: Top[]; rootFiles: boolean; rootCount: number;
  skipped: Skipped[]; log: LogItem[]; current: Progress | null; confirm: Confirm | null;
  tracked: number; lastOk: number;
};
export type SyncData = { sync: SyncState; defaultParent: string; defaultRoot: string; copyTag: string; trashName: string; direct: boolean };

/** 一个文件夹、或者整体的同步状况：好了 / 正在同步 / 有没同步上的 / 出错 / 暂停 / 没开。 */
export type SyncTone = 'ok' | 'busy' | 'warn' | 'bad' | 'paused' | 'off';

/** 整体的状况：左边栏那个小圆点、这一页右上角那行状态用。 */
export function syncTone(s: SyncState | undefined): SyncTone {
  if (!s || !s.enabled) return 'off';
  if (s.phase === 'error' || s.phase === 'no_root') return 'bad';
  if (s.phase === 'paused') return 'paused';
  if (s.phase === 'confirm' || s.skipped.length > 0) return 'warn';
  return s.phase === 'syncing' ? 'busy' : 'ok';
}

/** 最外层的一个文件夹同步得怎么样（id 为 null 是「不在任何文件夹里的文件」）。没选它同步时返回 null。
 * 客户端只报整体的状况和一份「没同步上的文件」清单，这里按文件的位置把它们归到各个文件夹头上。 */
export function topStatus(s: SyncState | undefined, id: string | null): { tone: SyncTone; text: string; skipped: number } | null {
  if (!s || !s.enabled) return null;
  const top = id === null ? null : s.tops.find((t) => t.id === id);
  if (id === null ? !s.rootFiles : !top?.picked) return null;
  const inside = (path: string) => (top ? path === top.name || path.startsWith(top.name + '/') : !path.includes('/'));
  const skipped = s.skipped.filter((k) => inside(k.path)).length;
  if (s.phase === 'error' || s.phase === 'no_root') return { tone: 'bad', text: s.text, skipped };
  if (s.phase === 'paused') return { tone: 'paused', text: '暂停了', skipped };
  if (s.current && inside(s.current.path)) return { tone: 'busy', text: '正在同步', skipped };
  if (skipped > 0) return { tone: 'warn', text: `${skipped} 个没同步上`, skipped };
  if (s.phase === 'confirm') return { tone: 'warn', text: '等你确认', skipped };
  return { tone: 'ok', text: '已同步到这台电脑', skipped };
}

/** 文件夹图标右下角的小标记。 */
export function SyncMark({ tone }: { tone: SyncTone }) {
  if (tone === 'off') return null;
  const icon = tone === 'ok' ? 'check' : tone === 'busy' ? 'refresh' : tone === 'paused' ? 'pause' : tone === 'bad' ? 'x' : 'info';
  return <i className={'dv-sy-mark ' + tone} aria-hidden="true"><Icon name={icon} size={9} stroke={3} /></i>;
}

/** 隔一会儿问一次客户端同步到哪了。开着这一页时 2 秒一次；平时是为了文件夹上的标记和左边栏的小圆点，10 秒一次。不在客户端里就不问。 */
export function useSyncStatus(inClient: boolean, watching: boolean): { data: SyncData | null; reload: () => void } {
  const [data, setData] = useState<SyncData | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!inClient) return;
    let alive = true;
    const ask = () => {
      fetch('/__rtqen/sync/status', { cache: 'no-store' })
        .then((r) => (r.ok ? (r.json() as Promise<SyncData>) : null))
        .then((d) => { if (alive && d) setData(d); })
        .catch(() => { /* 客户端正在退出之类，下一次再问 */ });
    };
    ask();
    const timer = window.setInterval(ask, watching ? 2000 : 10000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [inClient, watching, tick]);
  return { data, reload: () => setTick((n) => n + 1) };
}

/** 叫客户端做一件事（开启、改选了哪些、暂停、打开文件夹…）。没成会抛出带原因的错。 */
export async function syncCall<T = Record<string, never>>(name: string, body?: unknown): Promise<T> {
  const r = await fetch('/__rtqen/sync/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = (await r.json().catch(() => ({}))) as { message?: string };
  if (!r.ok) throw new Error(j.message || '没成');
  return j as T;
}

/** 取消同步前问的那句话。两边的文件都不动，这一点要说清楚，不然没人敢点。 */
export function confirmUnsync(name: string): boolean {
  return window.confirm(`取消同步「${name}」？\n\n两边的文件都不会动：服务器上的还在，电脑上那一份也留在原来的地方，只是以后不再互相跟着变。`);
}

function clock(sec: number): string {
  if (!sec) return '';
  const d = new Date(sec * 1000), now = new Date(), p = (x: number) => String(x).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? t : `${d.getMonth() + 1}-${d.getDate()} ${t}`;
}

function size(n: number): string {
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' 字节';
}

/** 路径最后那一截（文件名），和前面的位置。 */
function split(path: string): [name: string, dir: string] {
  const i = path.lastIndexOf('/');
  return i < 0 ? [path, ''] : [path.slice(i + 1), path.slice(0, i)];
}

const ROOT_NAME = '不在任何文件夹里的文件';
type Tab = 'folders' | 'log' | 'settings';

export function SyncView({ data, reload, preset, onOpenWeb }: {
  data: SyncData | null; reload: () => void;
  /** 在资料夹列表里对着某个文件夹点了「同步到电脑」、而同步还没开过：带着它进来，这里先把它勾上 */
  preset?: string | null;
  /** 「在网页里打开」：回到资料夹列表里的这个文件夹（null 是最外层） */
  onOpenWeb: (folderId: string | null) => void;
}) {
  const [tab, setTab] = useState<Tab>('folders');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  // 还没开启时用户另选的地方（选的是「放在哪个文件夹下面」，客户端回的 root 是最后那个同步文件夹的完整位置）
  const [chosen, setChosen] = useState<{ path: string; root: string } | null>(null);
  // 还没开启时勾了哪些；null 是还没动过
  const [draft, setDraft] = useState<{ picks: Set<string>; rootFiles: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  if (!data) return <div className="dv-mid"><div className="dv-pad"><span className="dv-muted">正在问客户端…</span></div></div>;
  const s = data.sync;
  // 还没认出登录：客户端要等页面发过一次带登录状态的请求才知道是谁，进了资料夹这一页马上就有，一般一闪而过
  if (s.phase === 'need_login') {
    return <div className="dv-mid"><div className="dv-pad"><span className="dv-muted">正在认出你的登录，稍等一两秒…</span></div></div>;
  }

  const run = async <T,>(p: Promise<T>): Promise<T | undefined> => {
    setMsg(''); setBusy(true);
    try { return await p; }
    catch (e) { if (alive.current) setMsg(e instanceof Error ? e.message : '没成'); return undefined; }
    finally { if (alive.current) { setBusy(false); reload(); } }
  };
  const pickedIds = s.tops.filter((t) => t.picked).map((t) => t.id);
  /** 改选了哪些文件夹（已经开启以后）。 */
  const setPicks = (ids: string[], rootFiles: boolean) => run(syncCall('picks', { picks: ids, rootFiles }));
  const chooseFolder = async () => {
    const got = await run(syncCall<{ path: string; root?: string }>('choose', { path: s.enabled ? s.root : chosen?.path ?? data.defaultParent }));
    if (!got || !got.path || !got.root) return;
    if (!s.enabled) { setChosen({ path: got.path, root: got.root }); return; }
    if (got.root === s.root) return;
    if (window.confirm(`把同步文件夹换到：\n${got.root}\n\n原来那个文件夹和里面的文件留在原处不动；新的地方会重新从服务器下载一份。`))
      void run(syncCall('setup', { path: got.path, picks: pickedIds, rootFiles: s.rootFiles }));
  };

  const where = s.enabled ? s.root : chosen?.root ?? data.defaultRoot;
  const whereCard = (
    <div className="dv-sy-card">
      <h3>放在这台电脑的哪里</h3>
      <div className="dv-sy-path">
        <code title={where}>{where}</code>
        <button type="button" className="dvx-btn" disabled={busy} onClick={() => void chooseFolder()}>换个地方…</button>
      </div>
      <p className="dv-sy-p dv-muted" style={{ marginTop: 8, marginBottom: 0 }}>同步的文件夹都放在这里面，一个文件夹对一个，就是电脑上的普通文件夹：往里放文件、用 Word 直接改、删掉，都会自动同步。</p>
    </div>
  );
  const rulesCard = (
    <div className="dv-sy-card">
      <h3>同步是怎么回事</h3>
      <ul className="dv-sy-rules">
        <li>电脑上放进去、改了的文件，自动传上去{s.autoApprove ? '' : `（和现在一样，要${s.approver || '主管'}审核通过才入库）`}</li>
        <li>网页上传的、改的，电脑上跟着变</li>
        <li>电脑上删了，服务器上那份进「最近删除」（30 天内能找回）</li>
        <li>网页上删了，电脑上那份进{data.trashName}</li>
        <li>两边都改了，两份都留着，电脑上那份名字后面加「{data.copyTag}」</li>
      </ul>
      <p className="dv-sy-p dv-muted" style={{ marginBottom: 0 }}>RTQEN 开着的时候才同步。单个文件最大 512 MB；被加密软件加过密的不上传。</p>
    </div>
  );

  // ── 还没开启：选放在哪、同步哪些文件夹，然后开启 ──
  if (!s.enabled) {
    const picks = draft?.picks ?? new Set(preset ? [preset] : []);
    const rootFiles = draft?.rootFiles ?? false;
    const toggle = (id: string | null) => {
      const next = new Set(picks); let rf = rootFiles;
      if (id === null) rf = !rf; else if (next.has(id)) next.delete(id); else next.add(id);
      setDraft({ picks: next, rootFiles: rf });
    };
    const none = picks.size === 0 && !rootFiles;
    return (
      <div className="dv-mid">
        <div className="dv-sy sc">
          <div className="dv-sy-top"><span className="dv-sy-st off"><i /><b>本地同步还没开</b><span>选好要同步的文件夹，点「开启同步」</span></span></div>
          {(msg || s.detail) && <div className={'dv-sy-msg' + (msg ? ' bad' : '')}>{msg || s.detail}</div>}
          <div className="dv-sy-cols">
            <div className="dv-sy-col">
              <div className="dv-sy-card">
                <h3>同步哪些文件夹</h3>
                <div className="dv-sy-rows">
                  {s.tops.map((t) => (
                    <label key={t.id} className={'dv-sy-row pick' + (picks.has(t.id) ? ' on' : '')}>
                      <input type="checkbox" checked={picks.has(t.id)} onChange={() => toggle(t.id)} />
                      <span className="dv-fold"><Icon name="folder" size={16} /></span>
                      <span className="dv-sy-row-t"><b className="dv-ell">{t.name}</b><small>{t.files} 个文件</small></span>
                    </label>
                  ))}
                  <label className={'dv-sy-row pick' + (rootFiles ? ' on' : '')}>
                    <input type="checkbox" checked={rootFiles} onChange={() => toggle(null)} />
                    <span className="dv-fold plain"><Icon name="file" size={16} /></span>
                    <span className="dv-sy-row-t"><b className="dv-ell">{ROOT_NAME}</b><small>{s.rootCount} 个文件</small></span>
                  </label>
                </div>
                <div className="dv-sy-acts">
                  <button type="button" className="dvx-btn pri" disabled={busy || none} title={none ? '先勾上要同步的文件夹' : undefined}
                    onClick={() => void run(syncCall('setup', { path: chosen?.path ?? '', picks: [...picks], rootFiles })).then(() => { setDraft(null); setChosen(null); })}>开启同步</button>
                </div>
              </div>
            </div>
            <div className="dv-sy-col">{whereCard}{rulesCard}</div>
          </div>
        </div>
      </div>
    );
  }

  // ── 已经开启 ──
  const tone = syncTone(s);
  const cur = s.current;
  const pct = cur && cur.total ? Math.min(100, Math.round((cur.done * 100) / cur.total)) : 0;
  const c = s.confirm;
  const askParts: string[] = [];
  if (c?.remote) askParts.push(`电脑上少了 ${c.remote} 个文件（照删的话，服务器上那些会进「最近删除」）`);
  if (c?.local) askParts.push(`服务器上少了 ${c.local} 个文件（照删的话，电脑上那些会进${data.trashName}）`);
  const synced = s.tops.filter((t) => t.picked);
  const rest = s.tops.filter((t) => !t.picked);
  const canAdd = rest.length > 0 || !s.rootFiles;

  /** 「同步的文件夹」里的一行。id 为 null 是「不在任何文件夹里的文件」。 */
  const syncedRow = (id: string | null, name: string, files: number) => {
    const st = topStatus(s, id);
    return (
      <div key={id ?? 'root'} className="dv-sy-row">
        <span className={'dv-fold' + (id === null ? ' plain' : '')}><Icon name={id === null ? 'file' : 'folder'} size={16} />{st && <SyncMark tone={st.tone} />}</span>
        <span className="dv-sy-row-t"><b className="dv-ell">{name}</b><small className={st?.tone === 'warn' || st?.tone === 'bad' ? 'warn' : ''}>{files} 个文件 · {st?.text ?? ''}</small></span>
        <span className="dv-sy-row-a">
          <button type="button" disabled={busy} onClick={() => void run(syncCall('open', id === null ? {} : { sub: name }))}>打开本地文件夹</button>
          <button type="button" onClick={() => onOpenWeb(id)}>在网页里打开</button>
          <button type="button" disabled={busy} onClick={() => {
            if (!confirmUnsync(name)) return;
            void (id === null ? setPicks(pickedIds, false) : setPicks(pickedIds.filter((x) => x !== id), s.rootFiles));
          }}>取消同步</button>
        </span>
      </div>
    );
  };

  return (
    <div className="dv-mid">
      <div className="dv-sy sc">
        <div className="dv-sy-top">
          <span className="dv-sy-tabs" role="tablist">
            {([['folders', '同步的文件夹', 0], ['log', '同步记录', s.skipped.length], ['settings', '设置', 0]] as const).map(([k, label, n]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {label}{n > 0 && <i className="dv-sy-n">{n}</i>}
              </button>
            ))}
          </span>
          <span className="dv-sy-top-a">
            <span className={'dv-sy-st ' + tone}><i />
              <b>{s.text}</b>
              {s.phase === 'ok' && s.lastOk > 0 && <span>· {clock(s.lastOk)}</span>}
              {!s.paused && <span>· {data.direct ? '内网直连' : '经中转'}</span>}
            </span>
            <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(syncCall('pause', { paused: !s.paused }))}>
              <Icon name={s.paused ? 'play' : 'pause'} size={14} />{s.paused ? '继续同步' : '暂停同步'}
            </button>
          </span>
        </div>
        {(msg || s.detail) && <div className={'dv-sy-msg' + (msg ? ' bad' : '')}>{msg || s.detail}</div>}

        {c && (
          <div className="dv-sy-ask">
            <b>要删的文件太多，先停下了</b>
            <p>{askParts.join('；')}。是你自己删的吗？</p>
            <p className="dv-muted">{c.names.join('、')}{c.remote + c.local > c.names.length ? ' 等' : ''}</p>
            <div className="dv-sy-acts">
              <button type="button" className="dvx-btn pri" disabled={busy} onClick={() => void run(syncCall('answer', { yes: true }))}>是我删的，照删</button>
              <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(syncCall('answer', { yes: false }))}>不删，两边都留着</button>
            </div>
          </div>
        )}

        {cur && (
          <div className="dv-sy-cur">
            <span className="dv-ell">{cur.up ? '正在上传' : '正在下载'}：{cur.path}</span>
            <small>{pct}% · {size(cur.total)}</small>
            <i className="dv-prog"><i style={{ width: `${pct}%` }} /></i>
          </div>
        )}

        {tab === 'folders' && (
          <>
            <div className="dv-sy-rows">
              {synced.map((t) => syncedRow(t.id, t.name, t.files))}
              {s.rootFiles && syncedRow(null, ROOT_NAME, s.rootCount)}
              {synced.length === 0 && !s.rootFiles && <p className="dv-sy-none pad">现在没有在同步的文件夹。点下面的「再同步一个文件夹」选一个。</p>}
            </div>
            {/* 一个文件夹都还没建：这一页只列得出散放的文件，下面也没有「再同步一个文件夹」，要说一句为什么 */}
            {s.tops.length === 0 && <p className="dv-sy-none pad">「我的资料夹」里还没有文件夹。新建一个文件夹、把资料放进去，它就会列在这里，可以单独同步到这台电脑。</p>}
            <div className="dv-sy-acts">
              <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(syncCall('open'))}><Icon name="folderOpen" size={15} />打开本地文件夹</button>
              {canAdd && <button type="button" className={'dvx-btn' + (adding ? '' : ' pri')} onClick={() => setAdding((v) => !v)}><Icon name={adding ? 'x' : 'plus'} size={14} />{adding ? '不加了' : '再同步一个文件夹'}</button>}
            </div>
            {adding && canAdd && (
              <div className="dv-sy-card">
                <h3>还没同步的</h3>
                <div className="dv-sy-rows">
                  {rest.map((t) => (
                    <div key={t.id} className="dv-sy-row">
                      <span className="dv-fold"><Icon name="folder" size={16} /></span>
                      <span className="dv-sy-row-t"><b className="dv-ell">{t.name}</b><small>{t.files} 个文件</small></span>
                      <span className="dv-sy-row-a"><button type="button" disabled={busy} onClick={() => void setPicks([...pickedIds, t.id], s.rootFiles)}>同步到这台电脑</button></span>
                    </div>
                  ))}
                  {!s.rootFiles && (
                    <div className="dv-sy-row">
                      <span className="dv-fold plain"><Icon name="file" size={16} /></span>
                      <span className="dv-sy-row-t"><b className="dv-ell">{ROOT_NAME}</b><small>{s.rootCount} 个文件</small></span>
                      <span className="dv-sy-row-a"><button type="button" disabled={busy} onClick={() => void setPicks(pickedIds, true)}>同步到这台电脑</button></span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'log' && (
          <>
            {s.skipped.length > 0 && (
              <div className="dv-sy-card">
                <h3>没同步上的<i className="dv-sy-n">{s.skipped.length}</i>
                  <button type="button" className="dv-link" disabled={busy} onClick={() => void run(syncCall('retry'))}>再试一次</button></h3>
                <div className="dv-sy-rows">
                  {s.skipped.slice(0, 50).map((k) => {
                    const [name, dir] = split(k.path);
                    return (
                      <div key={k.path} className="dv-sy-row">
                        <span className="dv-sy-ft"><FileTile name={name} size={24} /><SyncMark tone="warn" /></span>
                        <span className="dv-sy-row-t"><b className="dv-ell" title={k.path}>{name}</b>
                          <small className="warn">{k.reason}{k.detail ? ` · ${k.detail}` : ''}{dir ? ` · 在 ${dir}` : ''}</small></span>
                      </div>
                    );
                  })}
                  {s.skipped.length > 50 && <p className="dv-sy-none pad">还有 {s.skipped.length - 50} 个没列出来</p>}
                </div>
              </div>
            )}
            {s.log.length === 0 ? <p className="dv-sy-none pad">还没有同步记录。</p> : (
              <div className="dv-sy-rows">
                {s.log.map((k, i) => {
                  const [name, dir] = split(k.path);
                  return (
                    <div key={i} className="dv-sy-row">
                      <span className="dv-sy-ft"><FileTile name={name} size={24} /><SyncMark tone="ok" /></span>
                      <span className="dv-sy-row-t"><b className="dv-ell" title={k.path}>{name}</b><small>{k.text} · {clock(k.time)}{dir ? ` · 在 ${dir}` : ''}</small></span>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === 'settings' && (
          <div className="dv-sy-cols">
            <div className="dv-sy-col">
              {whereCard}
              <div className="dv-sy-card">
                <h3>停用</h3>
                <p className="dv-sy-p">停用以后两边的文件都不会动，只是不再互相跟着变。以后再开、还选原来的文件夹，会接着同步。</p>
                <div className="dv-sy-acts">
                  <button type="button" className="dvx-btn" disabled={busy} onClick={() => {
                    if (window.confirm('停用这台电脑的同步？\n\n两边的文件都不会动，只是以后不再互相跟着变。')) void run(syncCall('off')).then(() => { setDraft(null); setTab('folders'); });
                  }}>停用这台电脑的同步</button>
                </div>
              </div>
            </div>
            <div className="dv-sy-col">{rulesCard}</div>
          </div>
        )}
      </div>
    </div>
  );
}
