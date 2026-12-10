// 后台「自我改进」（设计稿 Evo1–3）：
// 总览——上面一条闭环（收集 → 找到原因 → 提了改法 → 测试题通过 → 等你定 → 已采用），左边等你定的改法，右边测试题成绩、走势和这周错在哪一步；
// 改动记录——采用过的改法（能撤回）、走势图上标采用的时间、自动程度、每晚自动跑、小模型（以后）；
// 一条改法——从哪几道错题来、系统判断、要改的地方（像改文件一样标出加了哪几行）、测试题改前改后；采用 / 不采用 / 改一下再测 / 撤回。
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, download, get, post, put } from '../../../lib/api';
import { ErrorBox, Spinner } from '../../../components/Common';
import { Icon } from '../../../components/Icons';

type Status = 'Proposed' | 'Testing' | 'Ready' | 'Adopted' | 'Rejected' | 'Reverted' | 'Failed';
interface Row { id: string; code: string; type: string; title: string; status: Status; issues: number; createdAt: string; testedAt: string | null; error: string | null; better: number; worse: number; note: string | null }
interface RunPt { id: string; startedAt: string; changes: string | null; retrieval: number | null; answer: number | null }
interface Overview {
  days: number;
  loop: { collected: number; feedback: number; system: number; causes: number; proposed: number; byType: Record<string, number>; passed: number; pending: number; adopted: number };
  pending: Row[];
  eval: { questions: number; runs: RunPt[]; ask: number | null };
  marks: { code: string; at: string; reverted: boolean }[];
  week: { category: string | null; n: number }[];
  settings: { auto: string; nightly: string; evalUser: string | null };
  doing: string | null;
}
interface Change { value?: string | null; aliases: string[]; skillId?: string | null; skillName?: string | null; add?: string | null; text?: string | null; userId?: string | null; userName?: string | null; kind?: string | null }
interface TestRow { code: string; question: string; source: string; before: boolean; after: boolean; answer: string }
interface Test { rows: TestRow[]; better: number; worse: number; total?: number; seconds?: number; note?: string | null;
  retrieval?: { before: number | null; after: number | null }; answer?: { before: number | null; after: number | null } }
interface Item {
  id: string; code: string; type: string; title: string; status: Status; diagnosis: string | null; category: string | null;
  expectDoc: string | null; expectPoint: string | null; error: string | null; auto: boolean; createdAt: string; testedAt: string | null;
  decidedAt: string | null; revertedAt: string | null; evalQuestion: string | null;
  change: Change; evidence: string[] | null; test: Test | null; current: Record<string, unknown> | null;
  sources: { id: string; question: string; answer: string; comment: string | null; createdAt: string; reason: string | null; who: string }[];
  doing: string | null;
}
interface IntentSummary {
  target: number; usable: number; confirmed: number; unconfirmed: number; excluded: number; since: string | null;
  routes: { route: string; label: string; n: number }[]; tools: { tool: string; label: string; n: number }[];
}
interface HistRow { id: string; code: string; type: string; title: string; status: Status; decidedAt: string | null; revertedAt: string | null; auto: boolean; by: string | null; gain: number | null }

export const TYPE_LABEL: Record<string, string> = { alias: '别名', skill: '技能', rule: '提示词', memory: '记忆' };
const HEAD: Record<string, string> = { alias: '加别名', skill: '改技能', rule: '加公司规则', memory: '记住个人习惯' };
const CAT_LABEL: Record<string, string> = {
  missing: '资料里没有', parse: '解析出错', alias: '说法对不上（缺别名）', crowded: '被别的资料挤掉', model: '模型答错', not_issue: '不是问题',
};
const day = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toTimeString().slice(0, 5);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
};
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)} %`);
const errText = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

/** 测试题前后：+3 题变对 · 没有变差的 */
function TestCell({ r }: { r: Row }) {
  if (r.status === 'Testing' || r.status === 'Proposed') return <span className="ev-muted"><span className="comet sm" aria-hidden="true" /> 正在拿测试题试</span>;
  if (r.status === 'Failed') return <span className="ev-bad">没试成{r.error ? `：${r.error}` : ''}</span>;
  if (r.note) return <span className="ev-muted">{r.note}</span>;
  return (
    <span>
      <b className={r.better > 0 ? 'ev-good' : ''}>+{r.better} 题变对</b>
      <span className={r.worse > 0 ? 'ev-bad' : 'ev-muted'}> · {r.worse > 0 ? `${r.worse} 题变差` : '没有变差的'}</span>
    </span>
  );
}

/** 走势：查得准、答得全两条线；采用改法的时间画虚线（撤回了的灰一点）。 */
function Trend({ runs, marks, height = 150 }: { runs: RunPt[]; marks: Overview['marks']; height?: number }) {
  const pts = runs.filter((r) => r.retrieval != null || r.answer != null);
  if (pts.length < 2) return <div className="ev-empty">跑过两次以上才画得出走势。</div>;
  const W = 520, H = height, L = 34, R = 10, T = 10, B = 22;
  const vals = pts.flatMap((r) => [r.retrieval, r.answer]).filter((v): v is number => v != null);
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 5) / 5) * 5), hi = Math.min(100, Math.ceil((Math.max(...vals) + 2) / 5) * 5);
  const t0 = Date.parse(pts[0].startedAt), t1 = Date.parse(pts[pts.length - 1].startedAt);
  const x = (iso: string) => L + ((Date.parse(iso) - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - T - B);
  const line = (k: 'retrieval' | 'answer') => pts.filter((p) => p[k] != null).map((p) => `${x(p.startedAt).toFixed(1)},${y(p[k]!).toFixed(1)}`).join(' ');
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <svg className="ev-trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="测试题成绩走势">
      {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line-soft)" /><text x={L - 6} y={y(v) + 3} textAnchor="end" className="ev-ax">{Math.round(v)}</text></g>)}
      {marks.filter((m) => Date.parse(m.at) >= t0 && Date.parse(m.at) <= t1).map((m) => (
        <g key={m.code}>
          <line x1={x(m.at)} x2={x(m.at)} y1={T} y2={H - B} stroke={m.reverted ? 'var(--line-strong)' : 'var(--accent-line)'} strokeDasharray="3 3" />
          <text x={x(m.at) + 3} y={T + 9} className="ev-ax mk">{m.code}</text>
        </g>
      ))}
      <polyline points={line('retrieval')} fill="none" stroke="var(--accent)" strokeWidth={2} />
      <polyline points={line('answer')} fill="none" stroke="var(--ink-4)" strokeWidth={2} strokeDasharray="5 3" />
      {pts.map((p, i) => (i === 0 || i === pts.length - 1 || pts.length <= 6) && <text key={p.id} x={x(p.startedAt)} y={H - 6} textAnchor="middle" className="ev-ax">{day(p.startedAt)}</text>)}
    </svg>
  );
}

export default function EvolvePage() {
  const [tab, setTab] = useState<'overview' | 'history'>('overview');
  const [days, setDays] = useState(30);
  const nav = useNavigate();
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ['evolve-overview', days], queryFn: () => get<Overview>(`/api/evolve/overview?days=${days}`), refetchInterval: 8000 });
  const hist = useQuery({ queryKey: ['evolve-history'], enabled: tab === 'history', queryFn: () => get<HistRow[]>('/api/evolve/history') });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg(ok); await qc.invalidateQueries({ queryKey: ['evolve-overview'] }); await qc.invalidateQueries({ queryKey: ['evolve-history'] }); }
    catch (e) { setMsg(errText(e, '没办成')); } finally { setBusy(false); }
  };
  const o = ov.data;

  return (
    <div className="ev sc">
      <div className="ev-bar">
        <span className="ev-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>总览</button>
          <button type="button" role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>改动记录</button>
        </span>
        <span className="ev-sub">从答错的题里找原因、提改法、拿测试题测；你点了「采用」才上线，随时能撤回。</span>
        <span className="ev-bar-r">
          {o?.doing && <span className="ev-doing"><span className="comet sm" aria-hidden="true" />{o.doing}</span>}
          {tab === 'overview' && (
            <span className="cs-sort">
              {([[7, '本周'], [30, '本月'], [3650, '全部']] as const).map(([d, l]) => (
                <button key={d} type="button" className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{l}</button>
              ))}
            </span>
          )}
          <button type="button" className="gbtn" disabled={busy} onClick={() => void act(() => post('/api/evolve/propose'), '开始找了：看还没处理的错题，找原因、提改法，再拿测试题试')}>
            <Icon name="search" size={14} />现在找一遍改法
          </button>
          <button type="button" className="gbtn" onClick={() => nav('/admin/quality')}>测试题和跑分<Icon name="right" size={13} /></button>
        </span>
      </div>
      {msg && <div className="ev-msg">{msg}</div>}
      {ov.isLoading && <div style={{ padding: 30 }}><Spinner text="载入…" /></div>}
      {ov.error && <div style={{ padding: 16 }}><ErrorBox message={errText(ov.error, '载入失败')} /></div>}

      {o && tab === 'overview' && (
        <>
          {/* 闭环 */}
          <section className="ev-card ev-loop">
            {[
              ['收集', o.loop.collected, `点了「没帮上」${o.loop.feedback} · 系统发现 ${o.loop.system}`],
              ['找到原因', o.loop.causes, o.loop.collected > o.loop.causes ? `还有 ${o.loop.collected - o.loop.causes} 条说不清` : '都找到了'],
              ['提了改法', o.loop.proposed, Object.entries(o.loop.byType).filter(([, n]) => n > 0).map(([t, n]) => `${TYPE_LABEL[t]} ${n}`).join(' · ') || '—'],
              ['测试题通过', o.loop.passed, '没变差的才往下走'],
              ['等你定', o.loop.pending, '看完点采用或不采用'],
              ['已采用', o.loop.adopted, '随时能撤回'],
            ].map(([t, n, sub], i) => (
              <div key={t as string} className={'ev-step' + (i === 4 && (n as number) > 0 ? ' hot' : '')}>
                <span className="ev-step-t">{t}</span>
                <b className="m">{n as number}</b>
                <small>{sub}</small>
                {i < 5 && <i className="ev-arrow" aria-hidden="true"><Icon name="right" size={14} /></i>}
              </div>
            ))}
            <p className="ev-loop-n"><Icon name="refresh" size={13} />采用的错题自动变成测试题，下回改别的也拿它来测</p>
          </section>

          <div className="ev-cols">
            {/* 左：等你定的改法 */}
            <section className="ev-card ev-main">
              <div className="ev-card-h">
                <b>等你定的改法 · <span className="m">{o.pending.length}</span></b>
                {o.pending.some((r) => r.status === 'Ready') && (
                  <button type="button" className="gbtn sm" disabled={busy} onClick={() => {
                    if (window.confirm('全部按建议处理：测试没变差、有变对的采用，有变差的不采用，没变化的留着你自己看。')) void act(() => post('/api/evolve/accept-suggested'), '按建议处理了');
                  }}>全部按建议处理</button>
                )}
              </div>
              {o.pending.length === 0 ? <div className="ev-empty">现在没有等你定的改法。错题多了点「现在找一遍改法」，或者等每晚 03:00 自动找。</div> : (
                <table className="pj-table ev-table">
                  <thead><tr><th>类型</th><th>改什么</th><th>从哪来</th><th>测试题前后</th><th className="r">时间</th></tr></thead>
                  <tbody>
                    {o.pending.map((r) => (
                      <tr key={r.id} onClick={() => nav(`/admin/evolve/${r.id}`)}>
                        <td><span className={'ev-type ' + r.type}>{TYPE_LABEL[r.type] ?? r.type}</span></td>
                        <td className="pj-strong ev-title" title={r.title}>{r.title}</td>
                        <td className="pj-mute">{r.issues} 条错题</td>
                        <td><TestCell r={r} /></td>
                        <td className="m r pj-mute">{day(r.testedAt ?? r.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            {/* 右：测试题 */}
            <aside className="ev-side">
              <section className="ev-card">
                <div className="ev-card-h">
                  <b>测试题 · <span className="m">{o.eval.questions}</span> 题</b>
                  <span className="ev-muted">{o.settings.nightly === 'on' ? '每晚 03:00 自动跑' : '每晚自动跑已关'}</span>
                </div>
                {(() => {
                  const rs = o.eval.runs;
                  const last = rs[rs.length - 1], prev = rs[rs.length - 2];
                  return (
                    <div className="ev-kv">
                      <span>查得准{prev?.retrieval != null && <small>上次 {prev.retrieval.toFixed(1)}</small>}</span><b className="m">{pct(last?.retrieval)}</b>
                      <span>答得全{prev?.answer != null && <small>上次 {prev.answer.toFixed(1)}</small>}</span><b className="m">{pct(last?.answer)}</b>
                      <span>该问才问</span><b className="m">{pct(o.eval.ask)}</b>
                    </div>
                  );
                })()}
                <Trend runs={o.eval.runs} marks={o.marks} />
                <div className="ev-legend"><span><i className="a" />查得准 %</span><span><i className="b" />答得全 %</span><span><i className="c" />采用改法</span></div>
                {!o.settings.evalUser && <p className="ev-warn">还没有测试账号：先在「回答质量 → 测试题」里跑一遍，或在系统设置里配，改法才试得了。</p>}
              </section>
              <section className="ev-card">
                <div className="ev-card-h"><b>这周错在哪一步</b></div>
                {o.week.length === 0 ? <div className="ev-empty">这周还没有错题。</div> : o.week.map((w) => {
                  const max = Math.max(...o.week.map((x) => x.n));
                  return (
                    <div key={w.category ?? 'none'} className="ev-bar-r2">
                      <span>{w.category ? CAT_LABEL[w.category] ?? w.category : '还没判断'}</span>
                      <i><i style={{ width: `${(w.n / max) * 100}%` }} /></i>
                      <b className="m">{w.n}</b>
                    </div>
                  );
                })}
              </section>
            </aside>
          </div>
        </>
      )}

      {o && tab === 'history' && (
        <div className="ev-cols">
          <section className="ev-card ev-main">
            <div className="ev-card-h"><b>改动记录</b><span className="ev-muted">每一条采用了的改法、当时测试题的变化；哪条有问题就撤回</span></div>
            <Trend runs={o.eval.runs} marks={o.marks} height={170} />
            {hist.isLoading ? <Spinner text="载入…" /> : (hist.data ?? []).length === 0 ? <div className="ev-empty">还没有采用过的改法。</div> : (
              <table className="pj-table ev-table">
                <thead><tr><th>日期</th><th>编号</th><th>类型</th><th>改了什么</th><th className="r">查得准</th><th>谁采用</th><th /></tr></thead>
                <tbody>
                  {(hist.data ?? []).map((r) => (
                    <tr key={r.id} onClick={() => nav(`/admin/evolve/${r.id}`)}>
                      <td className="m pj-mute">{day(r.decidedAt)}</td>
                      <td className="m">{r.code}</td>
                      <td><span className={'ev-type ' + r.type}>{TYPE_LABEL[r.type] ?? r.type}</span></td>
                      <td className="ev-title" title={r.title}>{r.title}</td>
                      <td className={'m r ' + (r.gain == null ? 'pj-mute' : r.gain > 0 ? 'ev-good' : r.gain < 0 ? 'ev-bad' : 'pj-mute')}>{r.gain == null ? '—' : `${r.gain > 0 ? '+' : ''}${r.gain.toFixed(1)} %`}</td>
                      <td className="pj-mute">{r.status === 'Rejected' ? '没采用' : r.by ?? '—'}</td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        {r.status === 'Adopted'
                          ? <button type="button" className="dv-link u" disabled={busy} onClick={() => { if (window.confirm(`撤回 ${r.code}「${r.title}」？撤回后马上恢复成改之前的样子。`)) void act(() => post(`/api/evolve/items/${r.id}/revert`), `${r.code} 撤回了`); }}>撤回</button>
                          : <span className="pj-mute">{r.status === 'Reverted' ? '已撤回' : '—'}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <aside className="ev-side">
            <section className="ev-card">
              <div className="ev-card-h"><b>自动程度</b></div>
              {([
                ['suggest', '只提建议（推荐）', '每条改法都等你点「采用」'],
                ['alias', '小改动测试通过就自动上线', '只限别名；变差 0 题、有变对的才上；上线后在改动记录里看得到'],
              ] as const).map(([k, t, sub]) => (
                <button key={k} type="button" className={'dv-radio ev-radio' + (o.settings.auto === k ? ' on' : '')} disabled={busy}
                  onClick={() => void act(() => put('/api/evolve/settings', { auto: k }))}>
                  <i /><span><b>{t}</b><em>{sub}</em></span>
                </button>
              ))}
              <div className="dv-radio ev-radio off"><i /><span><b>全部自动</b><em>不建议：提示词、技能改错了影响面大，所以不提供</em></span></div>
              <label className="ev-switch">
                <input type="checkbox" checked={o.settings.nightly === 'on'} disabled={busy}
                  onChange={(e) => void act(() => put('/api/evolve/settings', { nightly: e.target.checked ? 'on' : 'off' }))} />
                每晚 03:00 自动找改法、试改法、跑一遍测试题
              </label>
            </section>
            <IntentCard />
          </aside>
        </div>
      )}
    </div>
  );
}

/** 一条改法（设计稿 Evo2）。 */
export function EvolveItemPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['evolve-item', id], queryFn: () => get<Item>(`/api/evolve/items/${id}`),
    refetchInterval: (query) => (query.state.data?.status === 'Testing' || query.state.data?.status === 'Proposed' ? 4000 : false),
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [edit, setEdit] = useState<Change | null>(null);
  const [expect, setExpect] = useState<{ doc: string; point: string }>({ doc: '', point: '' });
  const i = q.data;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg(ok); setEdit(null); await q.refetch(); void qc.invalidateQueries({ queryKey: ['evolve-overview'] }); void qc.invalidateQueries({ queryKey: ['evolve-history'] }); }
    catch (e) { setMsg(errText(e, '没办成')); } finally { setBusy(false); }
  };
  if (q.isLoading) return <div style={{ padding: 30 }}><Spinner text="载入…" /></div>;
  if (!i) return <div style={{ padding: 16 }}><ErrorBox message={errText(q.error, '这条改法找不到了')} /></div>;
  const decidable = i.status === 'Ready' || i.status === 'Failed';
  const t = i.test;
  const cur = i.current ?? {};
  const statusText: Record<Status, string> = {
    Proposed: '排着等试', Testing: '正在拿测试题试', Ready: '等你定', Adopted: `已采用${i.auto ? '（自动）' : ''} · ${day(i.decidedAt)}`,
    Rejected: `没采用 · ${day(i.decidedAt)}`, Reverted: `已撤回 · ${day(i.revertedAt)}`, Failed: '没试成',
  };

  return (
    <div className="ev sc">
      <div className="ev-crumb"><Link to="/admin/evolve">自我改进</Link><Icon name="right" size={12} />{decidable ? '等你定' : '改法'}<Icon name="right" size={12} />#{i.code}</div>
      <header className="ev-card ev-head">
        <div className="ev-head-t">
          <h1>{HEAD[i.type] ?? '改法'}：{i.title}</h1>
          <p>改法 #{i.code} · 系统 {day(i.createdAt)} 提的 · 从 {i.sources.length} 条错题来 · <b className={i.status === 'Failed' ? 'ev-bad' : ''}>{statusText[i.status]}</b>
            {i.status === 'Testing' && i.doing && <> · <span className="comet sm" aria-hidden="true" /> {i.doing}</>}</p>
        </div>
        <span className="ev-head-a">
          {(decidable || i.status === 'Proposed') && <button type="button" className="gbtn" disabled={busy} onClick={() => { setEdit({ ...i.change, aliases: [...(i.change.aliases ?? [])] }); setExpect({ doc: i.expectDoc ?? '', point: i.expectPoint ?? '' }); }}>改一下再测</button>}
          {(decidable || i.status === 'Proposed') && <button type="button" className="gbtn" disabled={busy} onClick={() => void act(() => post(`/api/evolve/items/${i.id}/reject`), '不采用，这条改法不上线')}>不采用</button>}
          {decidable && <button type="button" className="pbtn" disabled={busy} onClick={() => void act(() => post(`/api/evolve/items/${i.id}/adopt`), '采用了，已经上线')}>采用</button>}
          {i.status === 'Adopted' && <button type="button" className="gbtn ev-bad" disabled={busy} onClick={() => { if (window.confirm('撤回后马上恢复成改之前的样子。')) void act(() => post(`/api/evolve/items/${i.id}/revert`), '撤回了'); }}>撤回</button>}
        </span>
      </header>
      {msg && <div className="ev-msg">{msg}</div>}
      {i.error && <div className="ev-msg bad">没试成：{i.error}</div>}

      <div className="ev-cols">
        {/* 左：从哪来、系统判断 */}
        <section className="ev-card ev-src">
          <div className="ev-card-h"><b>从哪来 · {i.sources.length} 条错题</b></div>
          {i.sources.map((s) => (
            <div key={s.id} className="ev-issue">
              <span className="ev-issue-h"><b>{s.who}</b><span className="m">{day(s.createdAt)}</span>{s.reason && <em>{s.reason}</em>}</span>
              <span className="ev-issue-q">{s.question}</span>
              <span className="ev-issue-a">回答：{s.answer || '（没写出回答）'}{s.comment ? <> · <b>补的：</b>{s.comment}</> : null}</span>
            </div>
          ))}
          <div className="ev-judge">
            <span className="ev-judge-h">系统判断：{i.category ? CAT_LABEL[i.category] ?? i.category : '说不清'}</span>
            {i.diagnosis && <p>{i.diagnosis}</p>}
            {(i.evidence ?? []).length > 0 && <ul>{(i.evidence ?? []).map((e, k) => <li key={k}>{e}</li>)}</ul>}
          </div>
        </section>

        {/* 右：要改的地方、测出来怎样 */}
        <section className="ev-card ev-main">
          <div className="ev-card-h"><b>要改的地方</b><span className={'ev-type ' + i.type}>{TYPE_LABEL[i.type]}</span></div>
          {edit ? (
            <div className="ev-edit">
              {i.type === 'alias' && <>
                <label><span>资料里的说法</span><input className="inp" value={edit.value ?? ''} onChange={(e) => setEdit({ ...edit, value: e.target.value })} /></label>
                <label><span>别名（用逗号隔开）</span><input className="inp" value={edit.aliases.join('，')} onChange={(e) => setEdit({ ...edit, aliases: e.target.value.split(/[,，、]/).map((x) => x.trim()).filter(Boolean) })} /></label>
              </>}
              {i.type === 'skill' && <label><span>给「{edit.skillName}」加的话</span><textarea className="inp" rows={3} value={edit.add ?? ''} onChange={(e) => setEdit({ ...edit, add: e.target.value })} /></label>}
              {(i.type === 'rule' || i.type === 'memory') && <label><span>{i.type === 'rule' ? '规则' : `记在${edit.userName ?? '提问人'}那里的话`}</span><textarea className="inp" rows={2} value={edit.text ?? ''} onChange={(e) => setEdit({ ...edit, text: e.target.value })} /></label>}
              <label><span>错题应该查到的资料（存测试题用，可空）</span><input className="inp" value={expect.doc} onChange={(e) => setExpect({ ...expect, doc: e.target.value })} /></label>
              <label><span>答案要点（可空）</span><input className="inp" value={expect.point} onChange={(e) => setExpect({ ...expect, point: e.target.value })} /></label>
              <div className="ev-edit-a">
                <button type="button" className="pbtn" disabled={busy} onClick={() => void act(() => post(`/api/evolve/items/${i.id}/test`, { change: edit, expectDoc: expect.doc, expectPoint: expect.point }), '改好了，排着重新试')}>按这个再测</button>
                <button type="button" className="gbtn" onClick={() => setEdit(null)}>不改了</button>
              </div>
            </div>
          ) : (
            <pre className="ev-diff">
              {i.type === 'alias' && <>
                <span className="ctx">资料 → 别名 → 常用说法{cur.value ? '' : '（新加一条）'}</span>{'\n'}
                <span className="add">+ {[i.change.value, ...i.change.aliases].join(' = ')}</span>{'\n'}
                {typeof cur.aliases === 'string' && cur.aliases && <span className="ctx">  原来的别名：{cur.aliases as string}</span>}
              </>}
              {i.type === 'skill' && <>
                <span className="ctx">技能「{i.change.skillName}」{typeof cur.version === 'number' ? ` v${cur.version}` : ''}</span>{'\n'}
                {typeof cur.body === 'string' && (cur.body as string).split('\n').slice(-4).map((l, k) => <span key={k} className="ctx">  {l}{'\n'}</span>)}
                <span className="add">+ ## 补充{'\n'}+ - {i.change.add}</span>
              </>}
              {i.type === 'rule' && <>
                <span className="ctx">公司规则（加在助手的提示后面）</span>{'\n'}
                {Array.isArray(cur.rules) && (cur.rules as string[]).map((r, k) => <span key={k} className="ctx">  - {r}{'\n'}</span>)}
                <span className="add">+ - {i.change.text}</span>
              </>}
              {i.type === 'memory' && <>
                <span className="ctx">{i.change.userName} 的记忆（只影响他自己）</span>{'\n'}
                <span className="add">+ [{i.change.kind}] {i.change.text}</span>
              </>}
            </pre>
          )}

          <div className="ev-card-h" style={{ marginTop: 14 }}>
            <b>拿测试题测了一遍{t?.rows ? ` · 受影响的 ${t.rows.length} 题` : ''}</b>
            {t?.seconds != null && <span className="ev-muted m">用时 {Math.floor(t.seconds / 60)} min {Math.round(t.seconds % 60)} s</span>}
          </div>
          {i.status === 'Testing' || i.status === 'Proposed' ? <div className="ev-empty"><span className="comet sm" aria-hidden="true" /> 正在试：每题不带改法、带改法各问一遍</div>
            : !t ? <div className="ev-empty">还没试。</div>
              : t.rows.length === 0 ? <div className="ev-empty">{t.note ?? '没有受影响的测试题。'}</div> : (
                <>
                  <table className="pj-table ev-table">
                    <thead><tr><th>题号</th><th>题目</th><th>改之前</th><th>改之后</th></tr></thead>
                    <tbody>
                      {t.rows.map((r, k) => (
                        <tr key={k} className="static">
                          <td className="m">{r.code}</td>
                          <td className="ev-title" title={r.answer}>{r.question}</td>
                          <td className={r.before ? 'ev-good' : 'ev-bad'}>{r.before ? '对' : '错'}</td>
                          <td className={r.after ? 'ev-good' : 'ev-bad'}><b>{r.after ? '对' : '错'}</b></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="ev-kv ev-kv4">
                    <span>查得准</span><b className="m">{pct(t.retrieval?.before)} → {pct(t.retrieval?.after)}</b>
                    <span>答得全</span><b className="m">{pct(t.answer?.before)} → {pct(t.answer?.after)}</b>
                    <span>变对的</span><b className="m ev-good">{t.better} 题</b>
                    <span>变差的</span><b className={'m ' + (t.worse > 0 ? 'ev-bad' : '')}>{t.worse} 题</b>
                  </div>
                </>
              )}
          <p className="ev-foot">
            {i.evalQuestion ? `这道错题已经存成测试题 ${i.evalQuestion}，以后改别的也拿它来测。`
              : i.expectDoc || i.expectPoint ? '采用后，这道错题会存成测试题，以后改别的也拿它来测。'
                : '错题里没写应该查到哪份资料、答案是什么，采用后不存测试题（可以点「改一下再测」补上）。'}
          </p>
        </section>
      </div>
      <button type="button" className="tool-link" style={{ margin: '0 0 20px' }} onClick={() => nav('/admin/evolve')}><Icon name="back" size={13} />回自我改进</button>
    </div>
  );
}

/** 小模型：意图识别的训练例子攒了多少（从已经存下的问答里整理，不另外记），能导出给训练用。 */
function IntentCard() {
  const q = useQuery({ queryKey: ['evolve-intent'], queryFn: () => get<IntentSummary>('/api/evolve/intent-data'), staleTime: 300_000 });
  const [err, setErr] = useState<string | null>(null);
  const d = q.data;
  const pctDone = d ? Math.min(100, Math.round((d.usable / d.target) * 100)) : 0;
  return (
    <section className="ev-card">
      <div className="ev-card-h"><b>小模型 · 意图识别</b><span className="ev-later">{d && d.usable >= d.target ? '够了' : '在攒'}</span></div>
      <p className="ev-p">从对话里攒「这句话该怎么处理、用哪些工具」的例子；攒够了用 LoRA 训一个小模型（3B–7B），先和大模型并排跑、只记录不使用，对得上才换上。</p>
      {q.isLoading && <Spinner text="正在数…" />}
      {d && (
        <>
          <div className="ev-int-n"><b className="m">{d.usable.toLocaleString()}</b><span> / {d.target.toLocaleString()} 条</span></div>
          <div className="ev-int-bar"><i style={{ width: `${pctDone}%` }} /></div>
          <div className="ev-kv">
            <span>点了「有帮助」的</span><b className="m">{d.confirmed}</b>
            <span>没反馈、也没记成错题的</span><b className="m">{d.unconfirmed}</b>
            <span>排除（没帮上、错题）</span><b className="m ev-muted">{d.excluded}</b>
          </div>
          {d.routes.length > 0 && <div className="ev-int-tags">{d.routes.map((r) => <span key={r.route}>{r.label} <b className="m">{r.n}</b></span>)}</div>}
          {d.tools.length > 0 && <div className="ev-int-tags">{d.tools.map((t) => <span key={t.tool}>{t.label} <b className="m">{t.n}</b></span>)}</div>}
          <button type="button" className="gbtn" style={{ marginTop: 10 }} disabled={d.usable === 0}
            onClick={() => void download('/api/evolve/intent-data/export', 'intent-examples.jsonl').catch((e) => setErr(errText(e, '没导出成')))}>
            <Icon name="download" size={14} />导出训练数据
          </button>
          {err && <p className="ev-warn">{err}</p>}
          <p className="ev-foot">近半年的问答，不另外记东西。导出的题目里可能有客户信息，只在公司内部的机器上用。</p>
        </>
      )}
    </section>
  );
}
