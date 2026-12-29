// 前台「商机线索」：系统每天用联网搜索找最近的招标、采购、采购意向、环评公告，模型挑出和公司设备有关的，列在这里。
// 只有标题和搜索引擎给的摘要里的信息（谁要买、买什么、在哪、哪天发的）；要看全文点开原文。
// 来自转载站的会标出来：那些网站看全文多半要登录，可以拿标题去找原始的发布网站。
// 有「系统设置」权限的人可以改关键词、手动找一轮。
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post, put } from '../../lib/api';
import { Icon } from '../../components/Icons';
import '../../styles/leads.css';

interface Lead {
  id: string; type: 'tender' | 'plan' | 'award' | 'eia'; title: string; buyer: string; item: string; region: string;
  /** 公告日期，2026-12-03；没认出来是空 */
  date: string; budget: string; url: string; site: string;
  siteKind: 'official' | 'aggregator' | 'other'; keyword: string; foundAt: string;
}
interface LeadsData {
  enabled: boolean; canManage: boolean; running: boolean; keywords: string[]; note: string;
  counts: Record<string, number>; leads: Lead[];
}

/** 种类：页面上的叫法、鼠标停上去的解释。排的顺序就是销售该先看的顺序。 */
const TYPES: { code: Lead['type']; label: string; hint: string }[] = [
  { code: 'tender', label: '正在买', hint: '招标、采购、竞价公告：还没定卖家，可以去报名' },
  { code: 'plan', label: '打算买', hint: '采购意向、采购计划：还没开始，最早的信号' },
  { code: 'eia', label: '新项目', hint: '环评公示：要新建、扩建、改造生产装置，后面会买设备' },
  { code: 'award', label: '已定卖家', hint: '中标、成交公告：已经定了，看谁在买、谁中了' },
];
const LABEL = Object.fromEntries(TYPES.map((t) => [t.code, t.label])) as Record<Lead['type'], string>;

export default function LeadsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'all' | Lead['type']>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // 正在找的时候每 15 秒看一眼，找完了就停
  const data = useQuery({
    queryKey: ['leads'],
    queryFn: () => get<LeadsData>('/api/leads'),
    refetchInterval: (query) => (query.state.data?.running ? 15000 : false),
  });
  const d = data.data;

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

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (d?.leads ?? []).filter((l) => (tab === 'all' || l.type === tab)
      && (!k || [l.title, l.buyer, l.item, l.region, l.site].some((s) => s.toLowerCase().includes(k))));
  }, [d, tab, q]);

  return (
    <div className="agl-page ld-page">
      <header className="agl-head">
        <div className="agl-hl">
          <h1 className="agl-t">商机线索</h1>
          <p className="agl-d">每天自动找最近的招标、采购意向和环评公告，挑出和公司设备有关的。</p>
        </div>
        <label className="agl-search">
          <Icon name="search" size={22} stroke={2.2} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜单位、设备、地区" aria-label="在线索里搜" />
        </label>
      </header>

      {data.isLoading && <p className="agl-empty">正在取…</p>}
      {data.isError && <p className="agl-empty">{data.error instanceof ApiError ? data.error.message : '取不到商机线索'}</p>}
      {d && (
        <>
          <div className="ld-bar">
            <div className="ld-tabs" role="tablist" aria-label="线索的种类">
              <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>
                全部<span>{d.leads.length}</span>
              </button>
              {TYPES.map((t) => (
                <button key={t.code} type="button" role="tab" aria-selected={tab === t.code} className={tab === t.code ? 'on' : ''} title={t.hint} onClick={() => setTab(t.code)}>
                  {t.label}<span>{d.counts[t.code] ?? 0}</span>
                </button>
              ))}
            </div>
            {d.canManage && (
              <button type="button" className="gbtn" disabled={d.running || refresh.isPending || !d.enabled} onClick={() => { setMsg(null); refresh.mutate(); }}>
                <Icon name="refresh" size={13} />{d.running ? '正在找…' : '现在找一次'}
              </button>
            )}
          </div>

          <p className="ld-note">{d.running ? '正在找新的线索，要一两分钟，找完这一页会自己更新。' : d.note}{msg && <span className="ld-msg"> {msg}</span>}</p>

          <div className="ld-words">
            <span className="ld-words-t">关键词</span>
            {editing === null ? (
              <>
                {d.keywords.map((k) => <span key={k} className="ld-word">{k}</span>)}
                {d.canManage && <button type="button" className="ld-edit" onClick={() => { setMsg(null); setEditing(d.keywords.join('、')); }}><Icon name="edit" size={12} />改</button>}
              </>
            ) : (
              <>
                <input className="ld-words-in" value={editing} autoFocus aria-label="关键词，用顿号或逗号隔开" onChange={(e) => setEditing(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveWords.mutate(editing); if (e.key === 'Escape') setEditing(null); }} />
                <button type="button" className="pbtn" disabled={saveWords.isPending} onClick={() => saveWords.mutate(editing)}>保存</button>
                <button type="button" className="gbtn" onClick={() => setEditing(null)}>取消</button>
                <span className="ld-words-h">用顿号或逗号隔开，最多 12 个；清空就恢复默认的。</span>
              </>
            )}
          </div>

          <div className="ld-list">
            {shown.map((l) => (
              <article key={l.id} className="ld-row">
                <span className={'ld-type ' + l.type} title={TYPES.find((t) => t.code === l.type)?.hint}>{LABEL[l.type] ?? l.type}</span>
                <div className="ld-main">
                  <a className="ld-title" href={l.url} target="_blank" rel="noopener noreferrer" title="打开原文">{l.title}</a>
                  <div className="ld-meta">
                    {l.buyer && <span><b>{l.type === 'eia' ? '建设单位' : '买方'}</b>{l.buyer}</span>}
                    {l.item && <span><b>{l.type === 'eia' ? '项目' : '要买'}</b>{l.item}</span>}
                    {l.region && <span><b>地区</b>{l.region}</span>}
                    {l.budget && <span><b>预算</b>{l.budget}</span>}
                  </div>
                </div>
                <div className="ld-side">
                  <span className="ld-date">{l.date || '日期没认出来'}</span>
                  <span className={'ld-site ' + l.siteKind} title={l.siteKind === 'aggregator' ? '这是转载公告的网站，看全文多半要登录；可以拿标题去找原始的发布网站' : l.siteKind === 'official' ? '政府、学校、研究院所自己的网站' : undefined}>
                    {l.site}{l.siteKind === 'aggregator' ? ' · 转载站' : l.siteKind === 'official' ? ' · 官方' : ''}
                  </span>
                </div>
              </article>
            ))}
          </div>
          {shown.length === 0 && <p className="agl-empty">{d.leads.length === 0 ? '还没有找到线索' : '这一类里没有对得上的'}</p>}
          {d.leads.length > 0 && <p className="ld-foot">买方、要买的东西、地区、预算是模型从标题和摘要里读出来的，可能读错，以原文为准。</p>}
        </>
      )}
    </div>
  );
}
