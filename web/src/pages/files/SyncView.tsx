// 资料夹里的「本地同步」这一页：只在 RTQEN 桌面客户端里有。把「我的资料夹」里勾上的文件夹放一份到这台电脑上，两边互相跟着变。
// 同步本身是客户端在做，这里只是它的设置和状态：读写的都是客户端本机入口才有的地址 /__rtqen/sync/…（浏览器里没有这些地址，也就没有这一页）。
// 原来这一页是客户端自己弹出来的一个小窗口（带地址栏，和系统不是一个样子），用户要它像点「最近删除」一样在主窗口里切过去。
// 样式在 drive.css 的 .dv-sy。
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';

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

/** 左边栏那个小圆点、上面那行状态用的颜色：好 / 要留意 / 出错 / 没开。 */
export function syncTone(s: SyncState | undefined): 'ok' | 'warn' | 'bad' | 'off' {
  if (!s || !s.enabled) return 'off';
  if (s.phase === 'error' || s.phase === 'no_root') return 'bad';
  if (s.phase === 'confirm' || s.phase === 'paused' || s.skipped.length > 0) return 'warn';
  return 'ok';
}

/** 隔一会儿问一次客户端同步到哪了。开着这一页时 2 秒一次；没开这一页只是为了左边栏的小圆点，15 秒一次。不在客户端里就不问。 */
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
    const timer = window.setInterval(ask, watching ? 2000 : 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [inClient, watching, tick]);
  return { data, reload: () => setTick((n) => n + 1) };
}

async function call<T = Record<string, never>>(name: string, body?: unknown): Promise<T> {
  const r = await fetch('/__rtqen/sync/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = (await r.json().catch(() => ({}))) as { message?: string };
  if (!r.ok) throw new Error(j.message || '没成');
  return j as T;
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

export function SyncView({ data, reload }: { data: SyncData | null; reload: () => void }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  // 还没开启时用户另选的地方（选的是「放在哪个文件夹下面」，客户端回的 root 是最后那个同步文件夹的完整位置）
  const [chosen, setChosen] = useState<{ path: string; root: string } | null>(null);
  // 勾选改到一半的样子；没动过就跟着客户端报上来的走
  const [draft, setDraft] = useState<{ picks: Set<string>; rootFiles: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  if (!data) return <div className="dv-mid"><div className="dv-pad"><span className="dv-muted">正在问客户端…</span></div></div>;
  const s = data.sync;

  const run = async <T,>(p: Promise<T>): Promise<T | undefined> => {
    setMsg(''); setBusy(true);
    try { return await p; }
    catch (e) { if (alive.current) setMsg(e instanceof Error ? e.message : '没成'); return undefined; }
    finally { if (alive.current) { setBusy(false); reload(); } }
  };

  const tone = syncTone(s);
  const picks = draft?.picks ?? new Set(s.enabled ? s.tops.filter((t) => t.picked).map((t) => t.id) : []);
  const rootFiles = draft ? draft.rootFiles : s.enabled && s.rootFiles;
  const toggle = (id: string | null) => {
    const next = new Set(picks); let rf = rootFiles;
    if (id === null) rf = !rf; else if (next.has(id)) next.delete(id); else next.add(id);
    setDraft({ picks: next, rootFiles: rf });
  };
  const chooseFolder = async () => {
    const got = await run(call<{ path: string; root?: string }>('choose', { path: s.enabled ? s.root : chosen?.path ?? data.defaultParent }));
    if (!got || !got.path || !got.root) return;
    if (!s.enabled) { setChosen({ path: got.path, root: got.root }); return; }
    if (got.root === s.root) return;
    if (window.confirm(`把同步文件夹换到：\n${got.root}\n\n原来那个文件夹和里面的文件留在原处不动；新的地方会重新从服务器下载一份。`))
      void run(call('setup', { path: got.path, picks: s.tops.filter((t) => t.picked).map((t) => t.id), rootFiles: s.rootFiles }));
  };

  // 还没认出登录：客户端要等页面发过一次带登录状态的请求才知道是谁，进了资料夹这一页马上就有，一般一闪而过
  if (s.phase === 'need_login') {
    return <div className="dv-mid"><div className="dv-pad"><span className="dv-muted">正在认出你的登录，稍等一两秒…</span></div></div>;
  }

  const cur = s.current;
  const pct = cur && cur.total ? Math.min(100, Math.round((cur.done * 100) / cur.total)) : 0;
  const c = s.confirm;
  const askParts: string[] = [];
  if (c?.remote) askParts.push(`电脑上少了 ${c.remote} 个文件（照删的话，服务器上那些会进「最近删除」）`);
  if (c?.local) askParts.push(`服务器上少了 ${c.local} 个文件（照删的话，电脑上那些会进${data.trashName}）`);

  const pickCard = (
    <div className="dv-sy-card">
      <h3>同步哪些文件夹</h3>
      <div className="dv-sy-picks">
        {s.tops.map((t) => (
          <label key={t.id}><input type="checkbox" checked={picks.has(t.id)} onChange={() => toggle(t.id)} /><span className="dv-ell">{t.name}</span><em>{t.files} 个文件</em></label>
        ))}
        <label><input type="checkbox" checked={rootFiles} onChange={() => toggle(null)} /><span className="dv-ell">不在任何文件夹里的文件</span><em>{s.rootCount} 个文件</em></label>
      </div>
      <div className="dv-sy-acts">
        {!s.enabled && (
          <button type="button" className="dvx-btn pri" disabled={busy}
            onClick={() => void run(call('setup', { path: chosen?.path ?? '', picks: [...picks], rootFiles })).then(() => { setDraft(null); setChosen(null); })}>开启同步</button>
        )}
        {s.enabled && draft && (
          <>
            <button type="button" className="dvx-btn pri" disabled={busy} onClick={() => void run(call('picks', { picks: [...picks], rootFiles })).then(() => setDraft(null))}>保存</button>
            <button type="button" className="dvx-btn" disabled={busy} onClick={() => setDraft(null)}>不改了</button>
          </>
        )}
      </div>
    </div>
  );

  const folderCard = (
    <div className="dv-sy-card">
      <h3>放在这台电脑的哪里</h3>
      <div className="dv-sy-path">
        <code title={s.enabled ? s.root : chosen?.root ?? data.defaultRoot}>{s.enabled ? s.root : chosen?.root ?? data.defaultRoot}</code>
        <button type="button" className="dvx-btn" disabled={busy} onClick={() => void chooseFolder()}>换个地方…</button>
      </div>
      {cur && (
        <div className="dv-sy-cur">
          <span className="dv-ell">{cur.path}</span>
          <small>{cur.up ? '正在上传' : '正在下载'} {pct}% · {size(cur.total)}</small>
          <i className="dv-prog"><i style={{ width: `${pct}%` }} /></i>
        </div>
      )}
    </div>
  );

  return (
    <div className="dv-mid">
      <div className="dv-sy sc">
        <div className="dv-sy-top">
          <span className={'dv-sy-st ' + tone}><i />
            <b>{s.text}</b>
            {s.phase === 'ok' && s.lastOk > 0 && <span>· {clock(s.lastOk)}</span>}
            {s.enabled && !s.paused && <span>· {data.direct ? '内网直连' : '经中转'}</span>}
          </span>
          {s.enabled && (
            <span className="dv-sy-top-a">
              <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(call('open'))}><Icon name="folderOpen" size={15} />打开文件夹</button>
              <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(call('pause', { paused: !s.paused }))}>
                <Icon name={s.paused ? 'play' : 'pause'} size={14} />{s.paused ? '继续同步' : '暂停'}
              </button>
            </span>
          )}
        </div>
        {(msg || s.detail) && <div className={'dv-sy-msg' + (msg ? ' bad' : '')}>{msg || s.detail}</div>}

        {c && (
          <div className="dv-sy-ask">
            <b>要删的文件太多，先停下了</b>
            <p>{askParts.join('；')}。是你自己删的吗？</p>
            <p className="dv-muted">{c.names.join('、')}{c.remote + c.local > c.names.length ? ' 等' : ''}</p>
            <div className="dv-sy-acts">
              <button type="button" className="dvx-btn pri" disabled={busy} onClick={() => void run(call('answer', { yes: true }))}>是我删的，照删</button>
              <button type="button" className="dvx-btn" disabled={busy} onClick={() => void run(call('answer', { yes: false }))}>不删，两边都留着</button>
            </div>
          </div>
        )}

        {!s.enabled ? (
          <div className="dv-sy-cols">
            <div className="dv-sy-col">
              <div className="dv-sy-card">
                <h3>开启以后会怎样</h3>
                <p className="dv-sy-p">把「我的资料夹」放一份到这台电脑上，之后两边自动保持一样：</p>
                <ul className="dv-sy-rules">
                  <li>电脑上放进去、改了的文件，自动传上去{s.autoApprove ? '' : `（和现在一样，要${s.approver || '主管'}审核通过才入库）`}</li>
                  <li>网页上传的、改的，电脑上跟着变</li>
                  <li>电脑上删了，服务器上那份进「最近删除」（30 天内能找回）</li>
                  <li>网页上删了，电脑上那份进{data.trashName}</li>
                  <li>两边都改了，两份都留着，电脑上那份名字后面加「{data.copyTag}」</li>
                </ul>
                <p className="dv-sy-p dv-muted">RTQEN 开着的时候才同步。单个文件最大 512 MB；被加密软件加过密的不上传。</p>
              </div>
            </div>
            <div className="dv-sy-col">{folderCard}{pickCard}</div>
          </div>
        ) : (
          <div className="dv-sy-cols">
            <div className="dv-sy-col">
              {folderCard}
              {pickCard}
              <p className="dv-sy-foot">RTQEN 开着的时候才同步。
                <button type="button" className="dv-link" disabled={busy} onClick={() => {
                  if (window.confirm('停用这台电脑的同步？\n\n两边的文件都不会动，只是以后不再互相跟着变。以后再开、还选原来的文件夹，会接着同步。')) void run(call('off')).then(() => setDraft(null));
                }}>停用这台电脑的同步</button>
              </p>
            </div>
            <div className="dv-sy-col">
              <div className="dv-sy-card">
                <h3>没同步的{s.skipped.length > 0 && <i className="dv-sy-n">{s.skipped.length}</i>}
                  {s.skipped.length > 0 && <button type="button" className="dv-link" disabled={busy} onClick={() => void run(call('retry'))}>再试一次</button>}</h3>
                {s.skipped.length === 0 ? <p className="dv-sy-none">没有。勾上的文件夹都同步好了。</p> : (
                  <div className="dv-sy-list">
                    {s.skipped.slice(0, 50).map((k) => (
                      <div key={k.path}><span className="dv-ell" title={k.path}>{k.path}</span><small><b>{k.reason}</b>{k.detail ? ` · ${k.detail}` : ''}</small></div>
                    ))}
                    {s.skipped.length > 50 && <div><small>还有 {s.skipped.length - 50} 个没列出来</small></div>}
                  </div>
                )}
              </div>
              <div className="dv-sy-card">
                <h3>同步记录</h3>
                {s.log.length === 0 ? <p className="dv-sy-none">还没有记录。</p> : (
                  <div className="dv-sy-list">
                    {s.log.map((k, i) => (
                      <div key={i}><span className="dv-ell" title={k.path}>{k.path}</span><small>{k.text} · {clock(k.time)}</small></div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
