// 前台「商机线索」：系统每天用联网搜索找最近的招标、采购、采购意向、环评公告，模型挑出和公司设备有关的，列在这里。
// 样子照用户给的参考图：浅灰底、大圆角白卡片、胶囊形的页签和按钮、深绿主色、能展开的表格行。
// 从上到下：标题和搜索 →「最近一轮」信息卡（什么时候更新的、现在找一次）→ 表格卡：种类页签（带下划线、带条数）、
// 一行筛选（公告时间、来源是分段按钮，关键词是下拉）、表格（点一行展开看详情：打开原文、搜出处、复制标题）。
// 只有标题和搜索引擎给的摘要里的信息；来自转载站的会标出来（看全文多半要登录，可以拿标题去找原始的发布网站）。
// 公告日期是后台认的（网址、标题和摘要、原文里的发布时间），超过期限的旧公告后台不收。
// 都试过了还认不出日期的照样列出来，但不当成新的：不标「新」、不算进「近 7 天」、排在最后，「公告时间」里能单独筛出来看。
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
  /** 日期从哪认的：url 网址 / text 标题和摘要 / page 原文 / none 都试过了没认出来；空的是后台还没核过 */
  dateBy?: string | null;
}
interface LeadsData {
  enabled: boolean; canManage: boolean; running: boolean; keywords: string[]; note: string;
  lastTry: string | null; lastOk: string | null; error: string | null; added: number; enginesDown: string[];
  /** 上一轮因为公告日期太早没收（或从已有的里清掉）的条数；公告日期超过多少天的不收 */
  dropped?: number; maxAgeDays?: number;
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

/** 公告日期离今天几天（今天是 0）。没认出公告日期的返回 null：不拿「找到它的那天」顶替，那样十年前的旧公告会被当成今天的。 */
const daysAgo = (l: Lead, now: number) => (l.date ? Math.max(0, Math.floor((now - new Date(l.date + 'T00:00:00').getTime()) / DAY)) : null);
const agoText = (n: number) => (n === 0 ? '今天' : n === 1 ? '昨天' : `${n} 天前`);
/** 公告日期是从哪认的，给人看的说法。 */
const DATE_BY: Record<string, string> = { url: '按网址里的日期', text: '按标题和摘要里写的', page: '按原文里的发布时间' };
const dayText = (iso: string) => { const t = new Date(iso); return `${t.getMonth() + 1} 月 ${t.getDate()} 日`; };
const whenText = (iso: string | null) => {
  if (!iso) return '';
  const t = new Date(iso);
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

export default function LeadsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'all' | LeadType>('all');
  // 公告时间：0 全部 / 7、30 近几天 / -1 只看没认出日期的
  const [range, setRange] = useState<0 | 7 | 30 | -1>(0);
  const [src, setSrc] = useState<'all' | 'official' | 'aggregator'>('all');
  const [kw, setKw] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [words, setWords] = useState(false);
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

  // 种类以外的筛选（时间、来源、关键词、搜索）先筛一遍：页签上的条数和表格都按这个算，数字和下面对得上
  const pool = useMemo(() => {
    const k = q.trim().toLowerCase();
    const inRange = (l: Lead) => {
      const ago = daysAgo(l, now);
      return range === 0 || (range === -1 ? ago === null : ago !== null && ago < range);
    };
    const rows = (d?.leads ?? []).filter((l) => inRange(l)
      && (src === 'all' || l.siteKind === src)
      && (!kw || l.keyword === kw)
      && (!k || [l.title, l.buyer, l.item, l.region, l.site].some((s) => s.toLowerCase().includes(k))));
    // 公告日期新的在前；没认出日期的排在最后（按找到的时间）。后台存的时候也是这么排的，这里再排一遍是为了更新后第一轮还没跑时也对
    return rows.sort((a, b) => (a.date && b.date ? b.date.localeCompare(a.date) : a.date ? -1 : b.date ? 1 : b.foundAt.localeCompare(a.foundAt)));
    // now 每次渲染都变，不放进依赖：差几毫秒不影响按天算的结果
  }, [d, range, src, kw, q]);
  const shown = useMemo(() => (tab === 'all' ? pool : pool.filter((l) => l.type === tab)), [pool, tab]);
  const usedWords = useMemo(() => Array.from(new Set((d?.leads ?? []).map((l) => l.keyword))).filter(Boolean), [d]);
  const week = (d?.leads ?? []).filter((l) => (daysAgo(l, now) ?? 99) < 7).length;
  const undated = (d?.leads ?? []).filter((l) => !l.date).length;

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => setMsg('标题复制好了。'), () => setMsg('复制不了，手动选中标题复制。'));
  };

  return (
    <div className="ldp">
      <header className="ldp-head">
        <div className="ldp-hl">
          <h1 className="ldp-t">商机线索</h1>
          <p className="ldp-d">每天自动找最近的招标、采购意向和环评公告，挑出和公司设备有关的。</p>
        </div>
        <label className="ldp-search">
          <Icon name="search" size={19} stroke={2} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜单位、设备、地区…" aria-label="在线索里搜" />
        </label>
      </header>

      {data.isLoading && <div className="ldp-card ldp-empty">正在取…</div>}
      {data.isError && <div className="ldp-card ldp-empty">{data.error instanceof ApiError ? data.error.message : '取不到商机线索'}</div>}
      {d && (
        <>
          <section className="ldp-card ldp-info" aria-label="最近一轮">
            <div className="ldp-info-l">
              <div className="ldp-info-t"><Icon name="target" size={19} />最近一轮</div>
              <p className="ldp-info-d">
                {d.running ? '正在找新的线索、核对公告日期，要几分钟，找完这一页会自己更新。'
                  : !d.enabled ? '商机线索在后台关着，不会自动去找。'
                    : !d.lastTry ? '还没有找过。服务启动几分钟后会自动找第一轮，要几分钟。'
                      : d.error ? `上一次没找成：${d.error}。${d.leads.length > 0 ? '下面是之前找到的。' : ''}`
                        : `每天自动找一轮：按关键词搜最近一个月的公告，模型挑出真的线索；公告日期超过 ${d.maxAgeDays ?? 60} 天的不收。近 7 天的公告 ${week} 条`
                          + `${d.dropped ? `，上一轮有 ${d.dropped} 条日期太早没收` : ''}。`}
                {msg && <b> {msg}</b>}
              </p>
            </div>
            <div className="ldp-info-r">
              {d.enginesDown.length > 0 && <span className="ldp-chip warn" title="这几个搜索引擎上次没回应，所以能搜到的会少一些">{d.enginesDown.join('、')}没回应</span>}
              {d.lastTry && (
                <span className="ldp-box">{whenText(d.lastTry)} 更新
                  <span className={'ldp-chip ' + (d.error ? 'warn' : 'ok')}>{d.error ? '没找成' : `新找到 ${d.added} 条`}</span>
                </span>
              )}
              {d.canManage && (
                <button type="button" className="ldp-pill" disabled={d.running || refresh.isPending || !d.enabled} onClick={() => { setMsg(null); refresh.mutate(); }}>
                  <Icon name="refresh" size={15} />{d.running ? '正在找…' : '现在找一次'}
                </button>
              )}
            </div>
          </section>

          {words && (
            <section className="ldp-card ldp-words" aria-label="找线索用的关键词">
              <span className="ldp-words-t">找线索用的关键词</span>
              {editing === null ? (
                <>
                  {d.keywords.map((k) => <span key={k} className="ldp-chip plain">{k}</span>)}
                  {d.canManage && <button type="button" className="ldp-pill sm" onClick={() => { setMsg(null); setEditing(d.keywords.join('、')); }}><Icon name="edit" size={13} />改关键词</button>}
                  <span className="ldp-words-h">每个词配「招标公告、采购公告、采购意向、环评公示」各搜一次，只要最近一个月的。{!d.canManage && '要改请找有系统设置权限的同事。'}</span>
                </>
              ) : (
                <>
                  <input className="ldp-words-in" value={editing} autoFocus aria-label="关键词，用顿号或逗号隔开，最多 12 个"
                    onChange={(e) => setEditing(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveWords.mutate(editing); if (e.key === 'Escape') setEditing(null); }} />
                  <button type="button" className="ldp-pill sm pri" disabled={saveWords.isPending} onClick={() => saveWords.mutate(editing)}>保存</button>
                  <button type="button" className="ldp-pill sm" onClick={() => setEditing(null)}>取消</button>
                  <span className="ldp-words-h">用顿号或逗号隔开，最多 12 个，每个 2 到 20 个字；清空就恢复默认的。下一轮开始用。</span>
                </>
              )}
            </section>
          )}

          <section className="ldp-card ldp-board">
            <div className="ldp-utabs" role="tablist" aria-label="线索的种类">
              {[{ code: 'all' as const, label: '全部', hint: '所有种类' }, ...TYPES].map((t) => (
                <button key={t.code} type="button" role="tab" aria-selected={tab === t.code} title={t.hint}
                  className={'t' + (tab === t.code ? ' on' : '')} onClick={() => setTab(t.code)}>
                  {t.label}<small>{t.code === 'all' ? pool.length : pool.filter((l) => l.type === t.code).length}</small>
                </button>
              ))}
              <span className="sp" />
              <button type="button" className={'ldp-utabs-r' + (words ? ' on' : '')} aria-expanded={words} title="找线索用的关键词"
                onClick={() => { setWords(!words); setEditing(null); }}>
                <Icon name="sliders" size={14} />关键词 {d.keywords.length} 个
              </button>
            </div>

            <div className="ldp-frow">
              <span className="ldp-fg">
                <span>公告时间</span>
                <span className="ldp-seg">
                  {([[0, '全部'], [7, '近 7 天'], [30, '近 30 天']] as const).map(([v, label]) => (
                    <button key={v} type="button" className={range === v ? 'on' : ''} aria-pressed={range === v} onClick={() => setRange(v)}>{label}</button>
                  ))}
                  {(undated > 0 || range === -1) && (
                    <button type="button" className={range === -1 ? 'on' : ''} aria-pressed={range === -1} onClick={() => setRange(-1)}
                      title="网址、标题、摘要、原文都试过了，还是认不出公告日期的。可能是旧公告，不算进「近 7 天」，排在最后">没认出日期 {undated}</button>
                  )}
                </span>
              </span>
              <span className="ldp-fg">
                <span>来源</span>
                <span className="ldp-seg">
                  {([['all', '全部'], ['official', '官方网站'], ['aggregator', '转载站']] as const).map(([v, label]) => (
                    <button key={v} type="button" className={src === v ? 'on' : ''} aria-pressed={src === v} onClick={() => setSrc(v)}>{label}</button>
                  ))}
                </span>
              </span>
              {usedWords.length > 1 && (
                <span className="ldp-fg">
                  <span>关键词</span>
                  <span className="ldp-select">
                    <select value={kw} aria-label="搜到它的关键词" onChange={(e) => setKw(e.target.value)}>
                      <option value="">全部</option>
                      {usedWords.map((w) => <option key={w} value={w}>{w}</option>)}
                    </select><Icon name="down" size={14} />
                  </span>
                </span>
              )}
              <span className="ldp-foot">共 {shown.length} 条，{range === -1 ? '按找到的时间从新到旧' : `按公告日期从新到旧${shown.some((l) => !l.date) ? '，没认出日期的排在最后' : ''}`}</span>
            </div>

            <div className="ldp-table">
              <div className="ldp-th">
                <span /><span>公告</span><span>种类</span><span>买方 / 建设单位</span><span className="ldp-c-item">要买的 / 项目</span><span className="ldp-c-region">地区</span><span>公告日期</span>
              </div>
              {shown.map((l) => {
                const ago = daysAgo(l, now);
                const isOpen = open === l.id;
                return (
                  <div key={l.id} className={'ldp-row' + (isOpen ? ' open' : '')}>
                    <button type="button" className="ldp-tr" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : l.id)}>
                      <span className="ldp-chev"><Icon name="down" size={15} /></span>
                      <span>
                        <span className="ldp-title">{l.title}</span>
                        <span className="ldp-sub">
                          {ago !== null && now - new Date(l.foundAt).getTime() < DAY && <span className="ldp-mini new">新</span>}
                          <span className={'ldp-mini' + (l.siteKind === 'official' ? ' official' : '')}>
                            {l.siteKind === 'official' ? '官方 · ' : l.siteKind === 'aggregator' ? '转载站 · ' : ''}{l.site}
                          </span>
                        </span>
                      </span>
                      <span><span className={'ldp-chip ' + l.type} title={TYPES.find((t) => t.code === l.type)?.hint}>{LABEL[l.type] ?? l.type}</span></span>
                      <span className="ldp-cell">{l.buyer || <span className="ldp-dim">没读出来</span>}</span>
                      <span className="ldp-cell ldp-c-item">{l.item || <span className="ldp-dim">—</span>}</span>
                      <span className="ldp-cell ldp-c-region">{l.region || <span className="ldp-dim">—</span>}</span>
                      <span className="ldp-date">{l.date || <span className="ldp-dim">没认出日期</span>}<small>{ago !== null ? agoText(ago) : `${dayText(l.foundAt)}找到`}</small></span>
                    </button>
                    {isOpen && (
                      <div className="ldp-more">
                        <dl className="ldp-kv">
                          <dt>公告日期</dt>
                          <dd>{l.date ? <>{l.date}{DATE_BY[l.dateBy ?? ''] && <span className="ldp-dim">（{DATE_BY[l.dateBy ?? '']}）</span>}</>
                            : <span className="ldp-dim">{l.dateBy === 'none' ? '网址、标题、摘要、原文里都没认出来' : '还没核过，下一轮会核'}</span>}</dd>
                          <dt>{l.type === 'eia' ? '建设单位' : '买方'}</dt><dd>{l.buyer || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                          <dt>地区</dt><dd>{l.region || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                          <dt>{l.type === 'eia' ? '项目' : '要买'}</dt><dd>{l.item || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                          <dt>预算</dt><dd>{l.budget || <span className="ldp-dim">标题和摘要里没写</span>}</dd>
                          <dt>搜到它的词</dt><dd>{l.keyword}</dd>
                          <dt>找到时间</dt><dd>{whenText(l.foundAt)}</dd>
                        </dl>
                        <div className="ldp-acts">
                          <div className="ldp-acts-r">
                            <a className="ldp-pill sm pri" href={l.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />打开原文</a>
                            <a className="ldp-pill sm" href={'https://cn.bing.com/search?q=' + encodeURIComponent(l.title)} target="_blank" rel="noopener noreferrer"
                              title="拿这条的标题去搜，找原始的发布网站"><Icon name="search" size={14} />搜出处</a>
                            <button type="button" className="ldp-pill sm" onClick={() => copy(l.title)}><Icon name="copy" size={14} />复制标题</button>
                          </div>
                          {l.siteKind === 'aggregator' && <p className="ldp-hint">这一条来自转载公告的网站，看全文多半要登录。点「搜出处」拿标题去找原始的发布网站。</p>}
                          {!l.date && <p className="ldp-hint">这一条没认出公告日期，可能是旧公告。先打开原文看清日期再跟。</p>}
                          {l.type === 'award' && <p className="ldp-hint">这是已经定了卖家的公告，当线索晚了；可以看看谁在买、谁中了标。</p>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              {shown.length === 0 && <p className="ldp-empty">{d.leads.length === 0 ? '还没有找到线索' : '这样筛下来没有对得上的，放宽一点试试'}</p>}
            </div>
            <div className="ldp-foot">买方、要买的、地区、预算是模型从标题和摘要里读出来的，可能读错，以原文为准。</div>
          </section>
        </>
      )}
    </div>
  );
}
