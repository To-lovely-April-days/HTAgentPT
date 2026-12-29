// 前台「商机线索」：系统每天用联网搜索找最近的招标、采购、采购意向、环评公告，模型挑出和公司设备有关的，列在这里。
// 从上到下：标题栏（搜索、现在找一次）→ 五格数字（全部和四个种类，点一下就是筛选）→ 筛选条（公告时间、来源、关键词）→
// 左边表格、右边选中那一条的详情（打开原文、搜出处、复制标题）。
// 只有标题和搜索引擎给的摘要里的信息；来自转载站的会标出来（看全文多半要登录，可以拿标题去找原始的发布网站）。
// 有「系统设置」权限的人可以改关键词、手动找一轮。
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post, put } from '../../lib/api';
import { Icon } from '../../components/Icons';
import '../../styles/leads.css';

type LeadType = 'tender' | 'plan' | 'award' | 'eia';
interface Lead {
  id: string; type: LeadType; title: string; buyer: string; item: string; region: string;
  /** 公告日期，2026-12-03；没认出来是空 */
  date: string; budget: string; url: string; site: string;
  siteKind: 'official' | 'aggregator' | 'other'; keyword: string; foundAt: string;
}
interface LeadsData {
  enabled: boolean; canManage: boolean; running: boolean; keywords: string[]; note: string;
  lastTry: string | null; lastOk: string | null; error: string | null; added: number; enginesDown: string[];
  counts: Record<string, number>; leads: Lead[];
}

/** 种类：页面上的叫法、数字下面那行小字。排的顺序就是销售该先看的顺序。 */
const TYPES: { code: LeadType; label: string; sub: string; hint: string }[] = [
  { code: 'tender', label: '正在买', sub: '招标、采购、竞价', hint: '招标、采购、竞价公告：还没定卖家，可以去报名' },
  { code: 'plan', label: '打算买', sub: '采购意向、计划', hint: '采购意向、采购计划：还没开始，最早的信号' },
  { code: 'eia', label: '新项目', sub: '环评公示', hint: '环评公示：要新建、扩建、改造生产装置，后面会买设备' },
  { code: 'award', label: '已定卖家', sub: '中标、成交', hint: '中标、成交公告：已经定了，看谁在买、谁中了' },
];
const LABEL = Object.fromEntries(TYPES.map((t) => [t.code, t.label])) as Record<LeadType, string>;
const DAY = 24 * 3600 * 1000;

/** 这一条算哪天的：有公告日期用公告日期，没有就用找到它的那天。 */
const dayOf = (l: Lead) => (l.date ? new Date(l.date + 'T00:00:00').getTime() : new Date(l.foundAt).getTime());
/** 离今天几天（今天是 0）。 */
const daysAgo = (l: Lead, now: number) => Math.max(0, Math.floor((now - dayOf(l)) / DAY));
const agoText = (n: number) => (n === 0 ? '今天' : n === 1 ? '昨天' : `${n} 天前`);
const whenText = (iso: string | null) => {
  if (!iso) return '';
  const t = new Date(iso);
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

export default function LeadsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'all' | LeadType>('all');
  const [range, setRange] = useState<0 | 7 | 30>(0);
  const [src, setSrc] = useState<'all' | 'official' | 'aggregator'>('all');
  const [kw, setKw] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // 正在找的时候每 15 秒看一眼，找完了就停
  const data = useQuery({
    queryKey: ['leads'],
    queryFn: () => get<LeadsData>('/api/leads'),
    refetchInterval: (query) => (query.state.data?.running ? 15000 : false),
  });
  const d = data.data;
  const now = Date.now();

  const refresh = useMutation({
    mutationFn: () => post<{ started: boolean; message: string }>('/api/leads/refresh'),
    onSuccess: (r) => { setMsg(r.message); void qc.invalidateQueries({ queryKey: ['leads'] }); },
    onError: (e) => setMsg(e instanceof ApiError ? e.message : '没有找成'),
  });
  const saveWords = useMutation({
    mutationFn: (keywords: string) => put<{ keywords: string[] }>('/api/leads/keywords', { keywords }),
    onSuccess: () => { setEditing(null); setMsg('关键词改好了，下一轮开始用。'); void qc.invalidateQueries({ queryKey: ['leads'] }); },
    onError: (e) => setMsg(e instanceof ApiError ? e.message : '没有改成'),
  });

  // 种类以外的筛选（时间、来源、关键词、搜索）先筛一遍：五格数字和表格都按这个算，数字和下面对得上
  const pool = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (d?.leads ?? []).filter((l) => (range === 0 || daysAgo(l, now) < range)
      && (src === 'all' || l.siteKind === src)
      && (!kw || l.keyword === kw)
      && (!k || [l.title, l.buyer, l.item, l.region, l.site].some((s) => s.toLowerCase().includes(k))));
    // now 每次渲染都变，不放进依赖：差几毫秒不影响按天算的结果
  }, [d, range, src, kw, q]);
  const shown = useMemo(() => (tab === 'all' ? pool : pool.filter((l) => l.type === tab)), [pool, tab]);
  const cur = shown.find((l) => l.id === picked) ?? shown[0] ?? null;
  const stat = (rows: Lead[]) => ({ n: rows.length, week: rows.filter((l) => daysAgo(l, now) < 7).length });
  const usedWords = useMemo(() => Array.from(new Set((d?.leads ?? []).map((l) => l.keyword))).filter(Boolean), [d]);

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => setMsg('标题复制好了。'), () => setMsg('复制不了，手动选中标题复制。'));
  };

  return (
    <div className="ldp">
      <header className="ldp-top">
        <h1 className="ldp-t">商机线索</h1>
        <p className="ldp-d">每天自动找最近的招标、采购意向和环评公告，挑出和公司设备有关的</p>
        <label className="ldp-search">
          <Icon name="search" size={20} stroke={2.2} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜单位、设备、地区" aria-label="在线索里搜" />
        </label>
        {d?.canManage && (
          <button type="button" className="ldp-btn" disabled={d.running || refresh.isPending || !d.enabled} onClick={() => { setMsg(null); refresh.mutate(); }}>
            <Icon name="refresh" size={14} />{d.running ? '正在找…' : '现在找一次'}
          </button>
        )}
      </header>

      <div className="ldp-body">
        {data.isLoading && <p className="ldp-empty">正在取…</p>}
        {data.isError && <p className="ldp-empty">{data.error instanceof ApiError ? data.error.message : '取不到商机线索'}</p>}
        {d && (
          <>
            <div className="ldp-stats" role="tablist" aria-label="线索的种类">
              {[{ code: 'all' as const, label: '全部', sub: '', hint: '所有种类' }, ...TYPES].map((t) => {
                const s = stat(t.code === 'all' ? pool : pool.filter((l) => l.type === t.code));
                return (
                  <button key={t.code} type="button" role="tab" aria-selected={tab === t.code} title={t.hint}
                    className={'ldp-stat ' + (t.code === 'all' ? '' : t.code) + (tab === t.code ? ' on' : '')} onClick={() => setTab(t.code)}>
                    <span className="ldp-stat-l">{t.label}</span>
                    <span className="ldp-stat-n">{s.n}</span>
                    <span className="ldp-stat-s">{t.sub}{t.sub && ' · '}近 7 天 {s.week > 0 ? <b>+{s.week}</b> : '0'}</span>
                  </button>
                );
              })}
            </div>

            <div className="ldp-filters">
              <span className="ldp-f">
                <span className="ldp-f-l">公告时间</span>
                <span className="ldp-seg">
                  {([[0, '全部'], [7, '近 7 天'], [30, '近 30 天']] as const).map(([v, label]) => (
                    <button key={v} type="button" className={range === v ? 'on' : ''} aria-pressed={range === v} onClick={() => setRange(v)}>{label}</button>
                  ))}
                </span>
              </span>
              <span className="ldp-f">
                <span className="ldp-f-l">来源</span>
                <span className="ldp-seg">
                  {([['all', '全部'], ['official', '官方网站'], ['aggregator', '转载站']] as const).map(([v, label]) => (
                    <button key={v} type="button" className={src === v ? 'on' : ''} aria-pressed={src === v} onClick={() => setSrc(v)}>{label}</button>
                  ))}
                </span>
              </span>
              {usedWords.length > 1 && (
                <label className="ldp-f">
                  <span className="ldp-f-l">关键词</span>
                  <select className="ldp-sel" value={kw} onChange={(e) => setKw(e.target.value)}>
                    <option value="">全部关键词</option>
                    {usedWords.map((w) => <option key={w} value={w}>{w}</option>)}
                  </select>
                </label>
              )}
              <span className="ldp-meta">
                {d.lastTry ? `上次更新 ${whenText(d.lastTry)}${d.error ? '' : `，新找到 ${d.added} 条`} · 每天自动找一轮` : '还没有找过'}
              </span>
            </div>

            {d.running && <div className="ldp-warn info"><Icon name="refresh" size={14} /><span>正在找新的线索，要一两分钟，找完这一页会自己更新。</span></div>}
            {!d.running && !d.enabled && <div className="ldp-warn"><Icon name="warn" size={14} /><span>商机线索在后台关着，不会自动去找。</span></div>}
            {!d.running && d.enabled && !d.lastTry && <div className="ldp-warn info"><Icon name="info" size={14} /><span>还没有找过。服务启动几分钟后会自动找第一轮，要一两分钟。</span></div>}
            {!d.running && d.error && <div className="ldp-warn"><Icon name="warn" size={14} /><span>上一次（{whenText(d.lastTry)}）没找成：{d.error}。{d.leads.length > 0 && '下面是之前找到的。'}</span></div>}
            {!d.running && d.enginesDown.length > 0 && <div className="ldp-warn"><Icon name="warn" size={14} /><span>这几个搜索引擎上次没回应：{d.enginesDown.join('、')}，所以能搜到的会少一些。</span></div>}
            {msg && <div className="ldp-warn info"><Icon name="info" size={14} /><span>{msg}</span></div>}

            <div className="ldp-main">
              <div className="ldp-table">
                <div className="ldp-th">
                  <span>种类</span><span>公告</span><span className="ldp-h-item">要买的 / 项目</span><span className="ldp-h-region">地区</span><span>公告日期</span>
                </div>
                <div className="ldp-rows">
                  {shown.map((l) => {
                    const ago = daysAgo(l, now);
                    return (
                      <button key={l.id} type="button" className={'ldp-tr' + (cur?.id === l.id ? ' on' : '')} aria-current={cur?.id === l.id ? 'true' : undefined} onClick={() => setPicked(l.id)}>
                        <span><span className={'ldp-tag ' + l.type}>{LABEL[l.type] ?? l.type}</span></span>
                        <span className="ldp-c-main">
                          <span className="ldp-title">{now - new Date(l.foundAt).getTime() < DAY && <span className="ldp-new">新</span>}{l.title}</span>
                          <span className="ldp-buyer">{l.buyer || <span className="ldp-dim">{l.type === 'eia' ? '建设单位没读出来' : '买方没读出来'}</span>}</span>
                        </span>
                        <span className="ldp-c-item">{l.item || <span className="ldp-dim">—</span>}</span>
                        <span className="ldp-c-region">{l.region || <span className="ldp-dim">—</span>}</span>
                        <span className="ldp-c-date">{l.date || <span className="ldp-dim">没认出来</span>}<small>{l.date ? agoText(ago) : `${agoText(ago)}找到`}</small></span>
                      </button>
                    );
                  })}
                  {shown.length === 0 && <p className="ldp-empty">{d.leads.length === 0 ? '还没有找到线索' : '这样筛下来没有对得上的，放宽一点试试'}</p>}
                </div>
              </div>

              {cur && (
                <aside className="ldp-detail" aria-label="选中的线索">
                  <div className="ldp-detail-h">
                    <span className={'ldp-tag ' + cur.type} title={TYPES.find((t) => t.code === cur.type)?.hint}>{LABEL[cur.type] ?? cur.type}</span>
                    <span>{cur.date ? `公告日期 ${cur.date} · ${agoText(daysAgo(cur, now))}` : '公告日期没认出来'}</span>
                  </div>
                  <h2 className="ldp-detail-t">{cur.title}</h2>
                  <dl className="ldp-kv">
                    <dt>{cur.type === 'eia' ? '建设单位' : '买方'}</dt><dd>{cur.buyer || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                    <dt>{cur.type === 'eia' ? '项目' : '要买'}</dt><dd>{cur.item || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                    <dt>地区</dt><dd>{cur.region || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                    <dt>预算</dt><dd>{cur.budget || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                    <dt>来源</dt>
                    <dd>{cur.site}{cur.siteKind !== 'other' && <span className={'ldp-src ' + cur.siteKind}>{cur.siteKind === 'official' ? '官方' : '转载站'}</span>}</dd>
                    <dt>关键词</dt><dd>{cur.keyword}</dd>
                    <dt>找到时间</dt><dd>{whenText(cur.foundAt)}</dd>
                  </dl>
                  <div className="ldp-acts">
                    <a className="ldp-btn pri" href={cur.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />打开原文</a>
                    <a className="ldp-btn" href={'https://cn.bing.com/search?q=' + encodeURIComponent(cur.title)} target="_blank" rel="noopener noreferrer"
                      title="拿这条的标题去搜，找原始的发布网站"><Icon name="search" size={14} />搜出处</a>
                    <button type="button" className="ldp-btn" onClick={() => copy(cur.title)}>复制标题</button>
                  </div>
                  {cur.siteKind === 'aggregator' && <p className="ldp-hint">这一条来自转载公告的网站，看全文多半要登录。点「搜出处」拿标题去找原始的发布网站。</p>}
                  {cur.type === 'award' && <p className="ldp-hint">这是已经定了卖家的公告，当线索晚了；可以看看谁在买、谁中了标。</p>}
                </aside>
              )}
            </div>

            <div className="ldp-foot">
              <span>找线索用的关键词</span>
              {editing === null ? (
                <>
                  {d.keywords.map((k) => <span key={k} className="ldp-word">{k}</span>)}
                  {d.canManage && <button type="button" className="ldp-link" onClick={() => { setMsg(null); setEditing(d.keywords.join('、')); }}>改</button>}
                  <span className="ldp-foot-r">买方、要买的、地区、预算是模型从标题和摘要里读出来的，可能读错，以原文为准</span>
                </>
              ) : (
                <>
                  <input className="ldp-words-in" value={editing} autoFocus aria-label="关键词，用顿号或逗号隔开，最多 12 个" placeholder="用顿号或逗号隔开，最多 12 个；清空就恢复默认的"
                    onChange={(e) => setEditing(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveWords.mutate(editing); if (e.key === 'Escape') setEditing(null); }} />
                  <button type="button" className="ldp-btn pri" disabled={saveWords.isPending} onClick={() => saveWords.mutate(editing)}>保存</button>
                  <button type="button" className="ldp-btn" onClick={() => setEditing(null)}>取消</button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
