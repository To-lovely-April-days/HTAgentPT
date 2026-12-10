// 文献任务的三张卡（设计稿 LitTask1–3）：
// ① 「要不要开一个文献任务？」——范围写在卡上（查什么、关键词、去哪查、查多少、交什么），能改；不点不开始；
// ② 开了以后就是任务卡：五段进度（检索 → 筛选 → 下全文 → 读全文 → 整理，正在做的那段是彗星尾）、刚才在做的几行、沙箱说明；能先看已读的、能停下；
// ③ 做完：对比表（每篇一行，标「读了全文 / 只读了摘要」）和统计；Excel、Word 是另外的文件卡。
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post } from '../../lib/api';
import type { LitSpec, LitTaskRow, ToolArtifact } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { PixelSprite } from '../../components/pet/PixelSprite';

/** 对话页给的：这条对话的编号、做完后重新载入对话（结果是后台加的一条回答）、发一句话。 */
export const LitSessionCtx = createContext<{ sessionId: string | null; reload: () => void; send: (text: string) => void }>({
  sessionId: null, reload: () => {}, send: () => {},
});

const hm = (iso: string | null | undefined) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '');
const mins = (from: string | null, to?: string | null) => (from ? Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60000)) : 0);
const csv = (s: string) => s.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean);

// ── ① 要不要开文献任务 ───────────────────────────────
export function LitOfferCard({ a, messageId }: { a: Extract<ToolArtifact, { kind: 'lit_offer' }>; messageId?: string }) {
  const { sessionId, send } = useContext(LitSessionCtx);
  const qc = useQueryClient();
  const [taskId, setTaskId] = useState<string | null>(a.taskId);
  const [spec, setSpec] = useState<LitSpec>(a.spec);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (taskId) return <LitTaskCard id={taskId} />;

  const start = async () => {
    if (!sessionId) { setErr('这条对话还没存好，稍等一下再点'); return; }
    setBusy(true); setErr(null);
    try {
      const t = await post<LitTaskRow>('/api/lit-tasks', { sessionId, offerMessageId: messageId ?? null, spec });
      setTaskId(t.id);
      void qc.invalidateQueries({ queryKey: ['lit-tasks'] });
    } catch (e) { setErr(e instanceof ApiError ? e.message : '没开成，再点一次试试'); } finally { setBusy(false); }
  };
  const set = (p: Partial<LitSpec>) => setSpec((s) => ({ ...s, ...p }));
  const num = (v: string, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(v.replace(/\D/g, '')) || lo));
  const where = [spec.papers && '论文（OpenAlex）', spec.patents && '专利（欧洲专利局，含中国专利）'].filter(Boolean).join(' · ');

  return (
    <section className="tool-card lit-offer">
      <div className="lit-offer-hd">
        <b>要不要开一个文献任务？</b>
        <span>要查的文献多，在对话里一次查不完</span>
      </div>
      {a.why && <p className="lit-why">{a.why}</p>}
      <div className="lit-kv">
        <span>查什么</span>
        {edit ? <textarea className="inp" rows={2} value={spec.topic} onChange={(e) => set({ topic: e.target.value })} /> : <b>{spec.topic}</b>}
        <span>关键词</span>
        {edit ? <input className="inp" value={spec.keywords.join('，')} onChange={(e) => set({ keywords: csv(e.target.value) })} placeholder="用逗号隔开，英文为主" />
          : <b className="m lit-kw">{spec.keywords.join(' · ')}</b>}
        <span>去哪查</span>
        {edit ? (
          <span className="lit-checks">
            <label><input type="checkbox" checked={spec.papers} onChange={(e) => set({ papers: e.target.checked })} />论文（OpenAlex）</label>
            <label><input type="checkbox" checked={spec.patents} onChange={(e) => set({ patents: e.target.checked })} />专利（欧洲专利局）</label>
          </span>
        ) : <b>{where}{spec.patents && !a.patentsReady && <em className="lit-warn">（专利库还没配置密钥，这次只查论文）</em>}</b>}
        <span>查多少</span>
        {edit ? (
          <span className="lit-nums">
            最多 <input className="inp m" value={spec.maxPapers} onChange={(e) => set({ maxPapers: num(e.target.value, 10, 60) })} /> 篇，
            读 <input className="inp m" value={spec.maxFull} onChange={(e) => set({ maxFull: num(e.target.value, 0, 20) })} /> 篇全文，
            最长 <input className="inp m" value={spec.minutes} onChange={(e) => set({ minutes: num(e.target.value, 10, 60) })} /> min
          </span>
        ) : <b>最多 <span className="m">{spec.maxPapers}</span> 篇，读 <span className="m">{spec.maxFull}</span> 篇全文，最长 <span className="m">{spec.minutes}</span> min</b>}
        <span>对比哪几项</span>
        {edit ? <input className="inp" value={spec.fields.join('，')} onChange={(e) => set({ fields: csv(e.target.value) })} placeholder="如 工段，温度，压力，停留时间" />
          : <b>{spec.fields.join(' · ')}</b>}
        <span>交什么</span>
        {edit ? <input className="inp" value={spec.purpose} onChange={(e) => set({ purpose: e.target.value })} placeholder="用途，如「5 m³ 预缩聚釜选型参考」" />
          : <b>条件对比表（Excel）· 调研报告（Word）{spec.purpose ? <> · 对「{spec.purpose}」的意思</> : null}</b>}
      </div>
      <p className="lit-box">
        <Icon name="shield" size={14} />
        <span>在单独的「文献沙箱」里跑：只连论文库、专利库和论文库给的开放全文网址；下载的 PDF 在没有网络的沙箱里解析，不碰公司资料库；发出去的关键词会先去掉客户名、项目编号和金额。你可以关掉页面，做完会在右上角提醒你。</span>
      </p>
      {err && <div className="lit-err">{err}</div>}
      <div className="lit-acts">
        <button type="button" className="pbtn" disabled={busy || !spec.topic.trim()} onClick={() => void start()}>{busy ? '正在开…' : '开始文献任务'}</button>
        <button type="button" className="gbtn" onClick={() => send('先在对话里简单查几篇就行，不用开文献任务。')}>先在这儿简单查几篇</button>
        <button type="button" className="gbtn" onClick={() => setEdit(!edit)}>{edit ? '改好了' : '改一下范围'}</button>
        <span className="hint">不点不会开始</span>
      </div>
    </section>
  );
}

// ── ② 任务进度 ───────────────────────────────────────
const STAGES: [string, string][] = [['search', '检索'], ['screen', '筛选'], ['download', '下全文'], ['read', '读全文'], ['organize', '整理']];
const ORDER = ['search', 'screen', 'download', 'read', 'organize', 'done'];

export function LitTaskCard({ id }: { id: string }) {
  const { reload } = useContext(LitSessionCtx);
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['lit-task', id],
    queryFn: () => get<LitTaskRow>(`/api/lit-tasks/${id}`),
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      return !st || st === 'Queued' || st === 'Running' || st === 'Stopping' ? 3000 : false;
    },
  });
  const [showRead, setShowRead] = useState(false);
  const [stopping, setStopping] = useState(false);
  const t = q.data;
  // 做完了：结果是后台加在这条对话里的一条回答，重新载入一次对话就看得到
  const was = useRef<string | undefined>(undefined);
  useEffect(() => {
    const st = t?.status;
    if (was.current && was.current !== 'Done' && st === 'Done') { reload(); void qc.invalidateQueries({ queryKey: ['lit-tasks'] }); }
    was.current = st;
  }, [t?.status, reload, qc]);

  if (!t) return <section className="tool-card lit-task"><div className="lit-task-hd"><b>文献任务</b><span className="hint">{q.isError ? '读不到这个任务了' : '载入…'}</span></div></section>;
  const p = t.progress;
  const live = t.status === 'Queued' || t.status === 'Running' || t.status === 'Stopping';
  const at = ORDER.indexOf(p.stage);
  const readItems = p.items.filter((i) => i.read && (i.full || i.rows.length > 0));
  const nums: Record<string, string> = {
    search: `${p.found} 篇`, screen: `相关 ${p.relevant} 篇`,
    download: `${p.downloaded} / ${p.fullWanted}`, read: `${p.read} / ${Math.max(p.downloaded, p.read)}`, organize: '对比表、报告',
  };
  // 细进度：各段占的份量（读全文最慢）
  const frac = t.status === 'Done' ? 1 : Math.min(0.98, [0.03, 0.1, 0.18, 0.4, 0.92, 1][Math.max(0, at)]
    + (p.stage === 'download' && p.fullWanted > 0 ? (p.downloaded / p.fullWanted) * 0.22 : 0)
    + (p.stage === 'read' && p.downloaded > 0 ? (p.read / p.downloaded) * 0.5 : 0));
  const stop = async () => {
    setStopping(true);
    try { await post(`/api/lit-tasks/${id}/stop`); await q.refetch(); } finally { setStopping(false); }
  };
  const status = t.status === 'Queued' ? '排着，前面的做完就开始'
    : t.status === 'Running' ? `进行中 · 已用 ${mins(t.startedAt)} min / 最长 ${t.spec.minutes} min · ${hm(t.startedAt)} 开始`
      : t.status === 'Stopping' ? '在停：先把已经读到的整理出来'
        : t.status === 'Done' ? `做完了 · ${hm(t.finishedAt)} · 用时 ${mins(t.startedAt, t.finishedAt)} min · 结果在下面`
          : `没做成：${t.error ?? '原因没记下'}`;

  return (
    <section className={'tool-card lit-task' + (live ? ' live' : '')}>
      <div className="lit-task-hd">
        {live && (
          <span className="ts-pet lit-pet" style={{ ['--ts-speed' as string]: '0.6s' }} aria-hidden="true">
            <PixelSprite pose="read1" width={30} className="ts-f1" />
            <PixelSprite pose="read2" width={30} className="ts-f2" />
          </span>
        )}
        <span className="lit-task-t">
          <b>文献任务 · {t.title}</b>
          <span className={t.status === 'Failed' ? 'bad' : ''}>{status}</span>
        </span>
        <span className="lit-task-a">
          {readItems.length > 0 && <button type="button" className="gbtn" onClick={() => setShowRead(!showRead)}>{showRead ? '收起' : `先看已读的 ${readItems.length} 篇`}</button>}
          {live && t.status !== 'Stopping' && <button type="button" className="gbtn" disabled={stopping} onClick={() => void stop()}>停下</button>}
        </span>
      </div>

      <div className="lit-stages">
        {STAGES.map(([k, label], i) => {
          const st = t.status === 'Done' || i < at ? 'done' : i === at && live ? 'now' : 'todo';
          return (
            <div key={k} className={'lit-st ' + st}>
              <span className={'pl-mk sm ' + (st === 'done' ? 'done' : st === 'now' ? 'now' : 'todo')}>
                {st === 'done' ? <Icon name="check" size={10} stroke={3} /> : i + 1}
              </span>
              <span className="lit-st-t"><b>{label}</b><small className="m">{i <= at || t.status === 'Done' ? nums[k] : '—'}</small></span>
            </div>
          );
        })}
      </div>
      <div className="lit-bar"><i style={{ width: `${Math.round(Math.max(0, frac) * 100)}%` }} /></div>

      {p.logs.length > 0 && (
        <div className="lit-log">
          <span className="lit-sec">刚才在做</span>
          {p.logs.slice(0, live ? 4 : 2).map((l, i) => (
            <div key={i} className="lit-log-r">
              <span className="m">{hm(l.at)}</span>
              <span className="lit-log-t">{l.text}{l.detail && <small>{l.detail}</small>}</span>
            </div>
          ))}
        </div>
      )}

      {showRead && (
        <div className="lit-read">
          {readItems.map((it) => (
            <div key={it.n} className="lit-read-r">
              <span className="refs-n">{it.n}</span>
              <span className="lit-read-t">
                <a href={it.url} target="_blank" rel="noopener noreferrer"><b>{it.title}</b></a>
                <small>{it.kind}{it.year ? ` · ${it.year}` : ''} · <em className={it.full ? 'full' : 'abs'}>{it.full ? '读了全文' : '只读了摘要'}</em></small>
                {it.rows.slice(0, 3).map((r, j) => (
                  <span key={j} className="lit-read-v">{t.spec.fields.filter((f) => r[f] && r[f] !== '—').map((f) => `${f} ${r[f]}`).join(' · ') || '—'}{r.page ? `（第 ${r.page} 页）` : ''}</span>
                ))}
                {it.rows.length === 0 && it.note && <span className="lit-read-v">{it.note}</span>}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="lit-foot">
        <span>沙箱只能连 <span className="m">api.openalex.org</span>、<span className="m">ops.epo.org</span> 和开放全文 · 已下载 <span className="m">{p.downloaded}</span> 个 PDF（<span className="m">{(p.bytes / 1048576).toFixed(1)} MB</span>）</span>
        {p.notes.map((n, i) => <span key={i} className="lit-note">{n}</span>)}
      </div>
    </section>
  );
}

// ── ③ 做完的对比表 ───────────────────────────────────
export function LitResultCard({ a }: { a: Extract<ToolArtifact, { kind: 'lit_result' }> }) {
  const [all, setAll] = useState(false);
  const rows = all ? a.rows : a.rows.slice(0, 8);
  return (
    <section className="tool-card lit-result">
      <div className="tool-card-hd">
        <span className="tool-ic lit" aria-hidden="true">献</span>
        <b>对比表</b>
        <span className="hint">{a.rows.length} 行 · 每篇的条件照原文摘录，原文里没有的写「—」</span>
      </div>
      <div className="lit-table-w">
        <table className="pj-table lit-table">
          <thead><tr><th>编号</th><th>来源</th>{a.fields.map((f) => <th key={f}>{f}</th>)}<th>读的是</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="m"><a href={r.url} target="_blank" rel="noopener noreferrer" title={r.title}>[{r.n}]</a></td>
                <td className="pj-mute" title={r.title}>{r.kind}{r.year ? ` · ${r.year}` : ''}</td>
                {a.fields.map((f) => <td key={f} className="m">{r.values[f] ?? '—'}</td>)}
                <td><em className={'lit-tag ' + (r.full ? 'full' : 'abs')}>{r.full ? '读了全文' : '只读了摘要'}</em>{r.page ? <span className="pj-mute m"> p.{r.page}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {a.rows.length > 8 && <button type="button" className="tool-link lit-more" onClick={() => setAll(!all)}>{all ? '收起' : `看全部 ${a.rows.length} 行`}</button>}
      <div className="lit-stats">
        检索 <b className="m">{a.stats.found}</b> 篇 · 相关 <b className="m">{a.stats.relevant}</b> 篇 · 读全文 <b className="m">{a.stats.full}</b> 篇 · 只读摘要 <b className="m">{a.stats.abstractOnly}</b> 篇 · 用时 <b className="m">{a.stats.minutes}</b> min
        {a.stopped && <span> · 中途停下，按已读到的整理</span>}
      </div>
      {a.notes.length > 0 && <div className="lit-stats">{a.notes.join('；')}</div>}
    </section>
  );
}
