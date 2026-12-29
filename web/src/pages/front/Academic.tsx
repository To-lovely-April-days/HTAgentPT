// 前台「学术发现」：照客户设计稿「学术发现-所有订阅」「学术发现-期刊库」1:1。
// 我的订阅：左边订阅树（期刊 / 学者 / 关键词，可加可删），右边 AI 速览 + 订阅里新出的论文；期刊库：国际期刊、中国期刊两栏，找刊、订刊、看新论文（中国期刊里的化工学报、化工进展是服务器每天从期刊官网取来的）。
// 论文来自 OpenAlex；卡片上的中文标题、中文要点是大模型翻的，列表出来以后再补上。收藏只自己看，点赞按公司计数。
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type UseInfiniteQueryResult } from '@tanstack/react-query';
import { ApiError, del, fetchBlobUrl, get, post, put } from '../../lib/api';
import { Icon } from '../../components/Icons';

interface Sub { id: string; kind: 'journal' | 'author' | 'keyword'; lang: 'en' | 'zh'; key: string; name: string }
interface Card {
  workId: string; title: string; source: string | null; sourceId: string | null; date: string; cited: number;
  authors: string[]; abstract: string; url: string; lang: string | null;
  fav: boolean; liked: boolean; likes: number; zhTitle: string | null; gist: string | null;
  /** 开放获取的免费全文（PDF 或全文页）；没有就只能去出版社页面看 */
  fullText: string | null;
}
interface Journal { id: string; name: string; publisher: string | null; works: number; subscribed: boolean }
/** note：这一页顶上要说明的话（中国期刊里的化工学报、化工进展从哪来、这次取没取成）。 */
interface FeedPage { items: Card[]; more: boolean; error?: string; journals?: Journal[]; note?: string | null }
interface Author { id: string; name: string; inst: string | null; works: number }
interface Brief { date: string; text: string; refs: { n: number; workId: string; title: string; source: string | null; url: string }[] }

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

// ── 期刊封面小图：同一本刊只取一次，同时最多取 3 张；取不到就显示刊名缩写 ──
const coverCache = new Map<string, Promise<string | null>>();
let coverActive = 0;
const coverWaiting: (() => void)[] = [];
function coverOf(id: string) {
  let p = coverCache.get(id);
  if (!p) {
    p = (async () => {
      if (coverActive >= 3) await new Promise<void>((r) => coverWaiting.push(r));
      coverActive++;
      try { return await fetchBlobUrl(`/api/academic/journal-cover/${id}`); } catch { return null; } finally { coverActive--; coverWaiting.shift()?.(); }
    })();
    coverCache.set(id, p);
  }
  return p;
}
const SMALL = /^(of|and|the|for|in|on|at|to|de|la|le|des|du|et|und|der|die)$/i;
function abbr(name: string) {
  const n = name.trim();
  if (/[\u4e00-\u9fff]/.test(n)) return n.replace(/[^\u4e00-\u9fff]/g, '').slice(0, 2);
  const words = n.replace(/[&(),:.\-–/]/g, ' ').split(/\s+/).filter((w) => w && !SMALL.test(w));
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 3).map((w) => w[0].toUpperCase()).join('');
}

/** 期刊的封面小图（圆形或竖条，看 className）；没有封面就是带刊名缩写的色块。 */
function JournalMark({ id, name, className }: { id: string | null; name: string; className: string }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!id) { setUrl(null); return; }
    let alive = true;
    void coverOf(id).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [id]);
  return url
    ? <img className={className + ' img'} src={url} alt="" aria-hidden="true" />
    : <span className={className} aria-hidden="true">{url === null ? abbr(name) : ''}</span>;
}

export default function AcademicPage() {
  const [tab, setTab] = useState<'sub' | 'lib'>('sub');
  const [libSeed, setLibSeed] = useState({ q: '', n: 0 });
  const [brief, setBrief] = useState<Brief | null>(null);
  const [headQ, setHeadQ] = useState('');

  return (
    <div className="aca-page">
      <header className="aca-top">
        <nav className="aca-tabs" aria-label="学术发现">
          <button type="button" className={tab === 'sub' ? 'on' : ''} onClick={() => setTab('sub')}>我的订阅</button>
          <button type="button" className={tab === 'lib' ? 'on' : ''} onClick={() => setTab('lib')}>期刊库</button>
        </nav>
        {tab === 'sub' && (
          <form className="aca-hsearch" onSubmit={(e) => {
            e.preventDefault();
            if (!headQ.trim()) return;
            setLibSeed((s) => ({ q: headQ.trim(), n: s.n + 1 }));
            setTab('lib');
          }}>
            <Icon name="search" size={19} stroke={2.2} />
            <input value={headQ} onChange={(e) => setHeadQ(e.target.value)} placeholder="搜索站内学术发现，如文献、期刊" aria-label="搜索文献、期刊" />
          </form>
        )}
      </header>
      {tab === 'sub'
        ? <SubsView brief={brief} setBrief={setBrief} goLib={() => setTab('lib')} />
        : <LibraryView seed={libSeed} />}
    </div>
  );
}

// ── 我的订阅 ──────────────────────────────────────────

type Sel = 'all' | 'favs' | string;

function SubsView({ brief, setBrief, goLib }: { brief: Brief | null; setBrief: (b: Brief) => void; goLib: () => void }) {
  const qc = useQueryClient();
  const subs = useQuery({ queryKey: ['acad-subs'], queryFn: () => get<Sub[]>('/api/academic/subs') });
  const [sel, setSel] = useState<Sel>('all');
  const list = subs.data ?? [];
  const sig = list.map((s) => s.id).join(',');

  const feed = useInfiniteQuery({
    queryKey: ['acad-feed', sel, sel === 'all' ? sig : ''],
    enabled: subs.isSuccess,
    initialPageParam: 1,
    staleTime: 10 * 60_000,
    queryFn: ({ pageParam }) => get<FeedPage>(sel === 'favs'
      ? `/api/academic/favs?page=${pageParam}`
      : `/api/academic/feed?sub=${encodeURIComponent(sel)}&page=${pageParam}`),
    getNextPageParam: (last, all) => (last.more && all.length < 30 ? all.length + 1 : undefined),
  });

  const remove = useMutation({
    mutationFn: (id: string) => del(`/api/academic/subs/${id}`),
    onSuccess: (_, id) => {
      if (sel === id) setSel('all');
      void qc.invalidateQueries({ queryKey: ['acad-subs'] });
      void qc.invalidateQueries({ queryKey: ['acad-explore'] });
    },
  });

  const empty = sel === 'favs'
    ? <div className="aca-empty">还没有收藏的论文。看到有用的，点卡片下面的「收藏」，就会收在这里。</div>
    : list.length === 0
      ? (
        <div className="aca-empty">
          还没有订阅。去「期刊库」订几本常看的期刊，或者在左边「学者订阅」「关键词订阅」右边点 ＋ 添加。
          <button type="button" className="aca-empty-go" onClick={goLib}>去期刊库</button>
        </div>
      )
      : <div className="aca-empty">暂时没有新论文。</div>;

  return (
    <div className="aca-body">
      <SubTree subs={list} loading={subs.isLoading} sel={sel} setSel={setSel} goLib={goLib}
        onRemove={(id) => remove.mutate(id)} />
      <div className="aca-main">
        {sel === 'all' && <BriefBanner brief={brief} setBrief={setBrief} hasSubs={list.length > 0} />}
        <PaperGrid feed={feed} empty={empty} />
      </div>
    </div>
  );
}

function SubTree({ subs, loading, sel, setSel, goLib, onRemove }: {
  subs: Sub[]; loading: boolean; sel: Sel; setSel: (s: Sel) => void; goLib: () => void; onRemove: (id: string) => void;
}) {
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<'author' | 'keyword' | null>(null);
  const open = (k: string) => !shut[k];
  const flip = (k: string) => setShut((s) => ({ ...s, [k]: !s[k] }));
  const of = (kind: Sub['kind'], lang?: Sub['lang']) => subs.filter((s) => s.kind === kind && (!lang || s.lang === lang));

  const item = (s: Sub) => (
    <div key={s.id} className={'aca-it' + (sel === s.id ? ' on' : '')}>
      <button type="button" className="aca-it-b" onClick={() => setSel(s.id)} title={s.name}>
        {s.kind === 'journal' ? <JournalMark id={s.key} name={s.name} className="aca-dot" /> : <span className="aca-dot" aria-hidden="true" />}
        <span className="aca-it-n">{s.name}</span>
      </button>
      <button type="button" className="aca-it-x" onClick={() => onRemove(s.id)} title="取消订阅" aria-label={`取消订阅 ${s.name}`}>
        <Icon name="x" size={15} stroke={2} />
      </button>
    </div>
  );
  const sub = (k: string, label: string, rows: Sub[]) => (
    <div className="aca-sg">
      <button type="button" className="aca-sh" onClick={() => flip(k)} aria-expanded={open(k)}>
        <Icon name={open(k) ? 'down' : 'right'} size={14} stroke={2.6} />{label}（{rows.length}）
      </button>
      {open(k) && rows.map(item)}
    </div>
  );
  const group = (k: string, label: string, count: number | null, onAdd: () => void, addTip: string, body: ReactNode) => (
    <div className="aca-g">
      <div className="aca-gh">
        <button type="button" className="aca-gh-b" onClick={() => flip(k)} aria-expanded={open(k)}>
          <Icon name={open(k) ? 'down' : 'right'} size={14} stroke={2.6} />{label}{count !== null && `（${count}）`}
        </button>
        <button type="button" className="aca-add" onClick={onAdd} title={addTip} aria-label={addTip}><Icon name="plus" size={16} stroke={2.2} /></button>
      </div>
      {open(k) && body}
    </div>
  );

  return (
    <aside className="aca-side" aria-label="我的订阅">
      <div className="aca-side-t">订阅</div>
      <button type="button" className={'aca-row' + (sel === 'all' ? ' on' : '')} onClick={() => setSel('all')}>所有订阅</button>
      <button type="button" className={'aca-row' + (sel === 'favs' ? ' on' : '')} onClick={() => setSel('favs')}>我的收藏</button>
      <div className="aca-line" />
      {loading ? <div className="aca-side-ld">加载中…</div> : (
        <>
          {group('journal', '期刊订阅', of('journal').length, goLib, '去期刊库订阅期刊', (
            <>{sub('journal-en', '英文期刊', of('journal', 'en'))}{sub('journal-zh', '中国期刊', of('journal', 'zh'))}</>
          ))}
          {group('author', '学者订阅', of('author').length || null, () => { setAdding('author'); setShut((s) => ({ ...s, author: false })); }, '订阅学者', (
            <>
              {adding === 'author' && <AddAuthor onDone={() => setAdding(null)} />}
              <div className="aca-sg">{of('author').map(item)}</div>
            </>
          ))}
          {group('keyword', '关键词订阅', of('keyword').length, () => { setAdding('keyword'); setShut((s) => ({ ...s, keyword: false })); }, '订阅关键词', (
            <>
              {adding === 'keyword' && <AddKeyword onDone={() => setAdding(null)} />}
              {sub('keyword-en', '英文文献', of('keyword', 'en'))}{sub('keyword-zh', '中文文献', of('keyword', 'zh'))}
            </>
          ))}
        </>
      )}
    </aside>
  );
}

function useAddSub(onDone: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { kind: Sub['kind']; key: string; name: string; lang?: Sub['lang'] }) => post<Sub>('/api/academic/subs', b),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['acad-subs'] });
      void qc.invalidateQueries({ queryKey: ['acad-explore'] });
      onDone();
    },
  });
}

function AddKeyword({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState('');
  const add = useAddSub(onDone);
  return (
    <form className="aca-addbox" onSubmit={(e) => { e.preventDefault(); if (v.trim().length >= 2) add.mutate({ kind: 'keyword', key: v.trim(), name: v.trim() }); }}>
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="输入关键词，回车订阅" aria-label="关键词"
        onKeyDown={(e) => { if (e.key === 'Escape') onDone(); }} />
      <div className="aca-addhint">{add.isError ? errText(add.error, '没订上，再试一次') : '英文词看英文文献，中文词看中文文献'}</div>
    </form>
  );
}

function AddAuthor({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(v.trim()), 350); return () => clearTimeout(t); }, [v]);
  const found = useQuery({ queryKey: ['acad-authors', q], enabled: q.length >= 2, staleTime: 600_000, queryFn: () => get<Author[]>(`/api/academic/authors?q=${encodeURIComponent(q)}`) });
  const add = useAddSub(onDone);
  return (
    <div className="aca-addbox">
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="学者姓名（英文拼写）" aria-label="学者姓名"
        onKeyDown={(e) => { if (e.key === 'Escape') onDone(); }} />
      {q.length >= 2 && (
        <div className="aca-pick" role="listbox" aria-label="找到的学者">
          {found.isLoading && <div className="aca-addhint">查找中…</div>}
          {found.data?.length === 0 && <div className="aca-addhint">没找到，换个拼法试试</div>}
          {found.data?.map((a) => (
            <button key={a.id} type="button" role="option" aria-selected="false" className="aca-pick-it"
              onClick={() => add.mutate({ kind: 'author', key: a.id, name: a.name })}>
              <b>{a.name}</b><span>{[a.inst, `${a.works} 篇`].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
      )}
      {add.isError && <div className="aca-addhint">{errText(add.error, '没订上，再试一次')}</div>}
    </div>
  );
}

// ── AI 速览 ──────────────────────────────────────────

function BriefBanner({ brief, setBrief, hasSubs }: { brief: Brief | null; setBrief: (b: Brief) => void; hasSubs: boolean }) {
  const now = new Date();
  const gen = useMutation({
    mutationFn: (force: boolean) => post<Brief>('/api/academic/brief', { force }),
    onSuccess: setBrief,
  });
  const refs = new Map((brief?.refs ?? []).map((r) => [r.n, r]));
  const lines = (brief?.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);

  const withRefs = (line: string) => line.split(/(\[\d+(?:\s*[,，、]\s*\d+)*\])/g).map((part, i) => {
    const m = /^\[([\d\s,，、]+)\]$/.exec(part);
    if (!m) return <span key={i}>{part}</span>;
    return (
      <span key={i} className="aca-refs">
        {m[1].split(/[\s,，、]+/).filter(Boolean).map((n) => {
          const r = refs.get(Number(n));
          return r
            ? <a key={n} href={r.url} target="_blank" rel="noreferrer" title={`${r.title}${r.source ? '\n' + r.source : ''}`}>{n}</a>
            : <span key={n}>{n}</span>;
        })}
      </span>
    );
  });

  return (
    <section className={'aca-brief' + (brief ? ' has' : '')} aria-label="AI 速览">
      <img className="aca-brief-art" src="/front/academic/brief.png" alt="" aria-hidden="true" />
      <div className="aca-brief-h">
        <Icon name="list" size={28} stroke={2.2} />
        <b>AI 速览</b><span className="aca-brief-bar">｜</span><span>{now.getMonth() + 1}月{now.getDate()}日</span>
      </div>
      {brief ? (
        <div className="aca-brief-txt">
          {lines.map((l, i) => l.startsWith('-') || l.startsWith('•')
            ? <p key={i} className="li">{withRefs(l.replace(/^[-•]\s*/, ''))}</p>
            : <p key={i}>{withRefs(l)}</p>)}
        </div>
      ) : (
        <p className="aca-brief-s">{gen.isError ? errText(gen.error, '没生成出来，过一会儿再点一次') : hasSubs ? '来看看今天有哪些更新的内容' : '先订阅几个期刊、学者或关键词，这里每天帮你把新论文讲一遍'}</p>
      )}
      <button type="button" className="aca-brief-go" disabled={gen.isPending || !hasSubs} onClick={() => gen.mutate(!!brief)}>
        {gen.isPending ? '生成中…' : brief ? '重新生成' : '点击生成'}
      </button>
    </section>
  );
}

// ── 期刊库 ──────────────────────────────────────────

function LibraryView({ seed }: { seed: { q: string; n: number } }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<'intl' | 'cn'>('intl');
  const [v, setV] = useState(seed.q);
  const [q, setQ] = useState(seed.q);
  const [journal, setJournal] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => { setV(seed.q); setQ(seed.q); setJournal(null); }, [seed]);

  const feed = useInfiniteQuery({
    queryKey: ['acad-explore', scope, q, journal?.id ?? ''],
    initialPageParam: 1,
    staleTime: 10 * 60_000,
    queryFn: ({ pageParam }) => get<FeedPage>(`/api/academic/explore?scope=${scope}&q=${encodeURIComponent(q)}`
      + (journal ? `&journal=${journal.id}` : '') + `&page=${pageParam}`),
    getNextPageParam: (last, all) => (last.more && all.length < 30 ? all.length + 1 : undefined),
  });
  const journals = feed.data?.pages[0]?.journals ?? [];
  const note = scope === 'cn' && !journal ? feed.data?.pages[0]?.note : null;

  const sub = useMutation({
    mutationFn: (j: Journal) => post('/api/academic/subs', { kind: 'journal', lang: scope === 'cn' ? 'zh' : 'en', key: j.id, name: j.name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['acad-subs'] });
      void qc.invalidateQueries({ queryKey: ['acad-explore'] });
    },
  });

  const switchScope = (s: 'intl' | 'cn') => { setScope(s); setJournal(null); };

  return (
    <div className="aca-lib">
      <nav className="aca-scope" aria-label="期刊范围">
        <button type="button" className={scope === 'intl' ? 'on' : ''} onClick={() => switchScope('intl')}>国际期刊</button>
        <button type="button" className={scope === 'cn' ? 'on' : ''} onClick={() => switchScope('cn')}>中国期刊</button>
      </nav>
      <h1 className="aca-lib-t">探索</h1>
      <div className="aca-col">
        <form className="aca-lsearch" onSubmit={(e) => { e.preventDefault(); setJournal(null); setQ(v.trim()); }}>
          <Icon name="search" size={19} stroke={2.2} />
          <input value={v} onChange={(e) => setV(e.target.value)} placeholder="搜索站内学术发现，如文献、期刊" aria-label="搜索文献、期刊" />
        </form>
        {(journal || q) && (
          <div className="aca-filter">
            {journal ? <>只看「{journal.name}」的新论文</> : <>「{q}」的相关期刊和近三年论文</>}
            <button type="button" onClick={() => { if (journal) setJournal(null); else { setQ(''); setV(''); } }}>
              {journal ? '返回' : '清除'}
            </button>
          </div>
        )}
        {!journal && journals.length > 0 && (
          <div className="aca-jl">
            {journals.map((j) => (
              <div key={j.id} className="aca-j">
                <JournalMark id={j.id} name={j.name} className="aca-jcv" />
                <button type="button" className="aca-j-b" onClick={() => setJournal({ id: j.id, name: j.name })} title="看这本刊的新论文">
                  <b>{j.name}</b>
                  <span>{[j.publisher, `${j.works.toLocaleString()} 篇`].filter(Boolean).join(' · ')}</span>
                </button>
                <button type="button" className={'aca-j-sub' + (j.subscribed ? ' on' : '')} disabled={j.subscribed || sub.isPending}
                  onClick={() => sub.mutate(j)}>{j.subscribed ? '已订阅' : '订阅'}</button>
              </div>
            ))}
          </div>
        )}
        {note && <p className="aca-note">{note}</p>}
        <PaperGrid feed={feed} empty={<div className="aca-empty">没找到相关的论文，换个词试试。</div>} />
      </div>
    </div>
  );
}

// ── 论文卡片 ──────────────────────────────────────────

type Feed = UseInfiniteQueryResult<InfiniteData<FeedPage, unknown>, Error>;

function PaperGrid({ feed, empty }: { feed: Feed; empty: ReactNode }) {
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (feed.data?.pages ?? []).flatMap((p) => p.items).filter((c) => !seen.has(c.workId) && !!seen.add(c.workId));
  }, [feed.data]);
  const zh = useZh(items);
  const [marks, setMarks] = useState<Record<string, Partial<Pick<Card, 'fav' | 'liked' | 'likes'>>>>({});
  const err = feed.data?.pages.at(-1)?.error ?? (feed.isError ? '论文库暂时连不上，过一会儿再看' : null);

  const more = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed;
  useEffect(() => {
    const el = more.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !isFetchingNextPage) void fetchNextPage(); }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const toggle = async (c: Card, kind: 'fav' | 'like') => {
    const cur = { ...c, ...marks[c.workId] };
    const on = kind === 'fav' ? !cur.fav : !cur.liked;
    const next = kind === 'fav' ? { fav: on } : { liked: on, likes: Math.max(0, cur.likes + (on ? 1 : -1)) };
    setMarks((m) => ({ ...m, [c.workId]: { ...m[c.workId], ...next } }));
    try {
      const z = zh[c.workId];
      if (on) await put(`/api/academic/marks/${c.workId}/${kind}`, { card: { ...c, zhTitle: z?.title ?? c.zhTitle, gist: z?.gist ?? c.gist } });
      else await del(`/api/academic/marks/${c.workId}/${kind}`);
    } catch {
      setMarks((m) => ({ ...m, [c.workId]: { ...m[c.workId], fav: cur.fav, liked: cur.liked, likes: cur.likes } }));
    }
  };

  return (
    <>
      <div className="aca-grid">
        {items.map((c) => <PaperCard key={c.workId} c={{ ...c, ...marks[c.workId] }} zh={zh[c.workId]} onMark={(k) => void toggle(c, k)} />)}
        {(feed.isLoading || feed.isFetchingNextPage) && Array.from({ length: feed.isLoading ? 4 : 2 }, (_, i) => <SkelCard key={'s' + i} />)}
      </div>
      {!feed.isLoading && items.length === 0 && !err && empty}
      {err && <div className="aca-err">{err}</div>}
      <div ref={more} className="aca-more">
        {hasNextPage && !isFetchingNextPage && <button type="button" onClick={() => void fetchNextPage()}>加载更多</button>}
      </div>
    </>
  );
}

/** 卡片上的中文标题、中文要点：列表出来以后一批一批（每批 12 篇）去要，翻好的服务器存着，下次直接带回来。 */
function useZh(items: Card[]) {
  const [map, setMap] = useState<Record<string, { title: string; gist: string } | null>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    // 从期刊官网取来的（编号 C 开头）本来就是中文，不用翻
    const todo = items.filter((c) => !c.workId.startsWith('C') && !c.zhTitle && !c.gist && !asked.current.has(c.workId)).map((c) => c.workId);
    if (todo.length === 0) return;
    todo.forEach((id) => asked.current.add(id));
    for (let i = 0; i < todo.length; i += 12) {
      const ids = todo.slice(i, i + 12);
      post<{ workId: string; title: string; gist: string }[]>('/api/academic/zh', { ids })
        .then((rows) => setMap((m) => {
          const n = { ...m };
          ids.forEach((id) => { n[id] = null; });
          rows.forEach((r) => { n[r.workId] = { title: r.title, gist: r.gist }; });
          return n;
        }))
        .catch(() => setMap((m) => { const n = { ...m }; ids.forEach((id) => { n[id] = null; }); return n; }));
    }
  }, [items]);
  const out: Record<string, { title: string; gist: string } | null | undefined> = {};
  for (const c of items) out[c.workId] = c.zhTitle || c.gist ? { title: c.zhTitle ?? '', gist: c.gist ?? '' } : map[c.workId];
  return out;
}

/** 加载中的卡片：和真卡片一样的骨架（期刊、日期、标题、中文、作者、摘要、按钮），一道浅光从左往右扫。 */
function SkelCard() {
  return (
    <div className="aca-card aca-skel" aria-hidden="true">
      <div className="aca-src"><span className="aca-av sk" /><i className="sk" style={{ width: 168 }} /></div>
      <div className="aca-meta"><i className="sk" style={{ width: 104 }} /><i className="sk" style={{ width: 46, marginLeft: 34 }} /></div>
      <div className="aca-sk-ti"><i className="sk" /><i className="sk" /><i className="sk" style={{ width: '58%' }} /></div>
      <div className="aca-sk-zh"><i className="sk" /><i className="sk" style={{ width: '72%' }} /></div>
      <div className="aca-meta"><i className="sk" style={{ width: 120 }} /><i className="sk" style={{ width: 120, marginLeft: 12 }} /></div>
      <div className="aca-abs aca-sk-abs"><i className="sk" /><i className="sk" /><i className="sk" style={{ width: '64%' }} /></div>
      <div className="aca-act"><i className="sk btn" /><i className="sk btn" /><i className="sk btn s" /></div>
    </div>
  );
}

const kfmt = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
const isZh = (s: string) => /[一-鿿]/.test(s);

function PaperCard({ c, zh, onMark }: { c: Card; zh: { title: string; gist: string } | null | undefined; onMark: (k: 'fav' | 'like') => void }) {
  const [copied, setCopied] = useState(false);
  const zhTitle = zh?.title && !isZh(c.title) && zh.title !== c.title ? zh.title : '';
  const abs = zh?.gist || c.abstract;
  // 从期刊官网取来的中文刊论文：没有被引次数，原文在期刊官网
  const fromSite = c.workId.startsWith('C');
  const share = async () => {
    try { await navigator.clipboard.writeText(`${zhTitle ? zhTitle + '\n' : ''}${c.title}\n${c.url}`); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* 浏览器不让复制就算了 */ }
  };
  return (
    <article className="aca-card">
      <div className="aca-src"><JournalMark id={c.sourceId} name={c.source ?? ''} className="aca-av" /><span className="aca-src-n" title={c.source ?? ''}>{c.source ?? '未注明期刊'}</span></div>
      <div className="aca-meta">
        <span className="aca-date"><Icon name="calendar" size={17} stroke={1.8} />{c.date || '—'}</span>
        {!fromSite && <span className="aca-hot" title={`被引用 ${c.cited} 次`}><Icon name="flame" size={19} stroke={1.8} />{kfmt(c.cited)}</span>}
      </div>
      <h3 className="aca-ti"><a href={c.url} target="_blank" rel="noreferrer" title={c.title}>{c.title}</a></h3>
      {zh === undefined && !isZh(c.title)
        ? <div className="aca-zh aca-zh-ld" aria-label="正在翻译"><i /><i /></div>
        : zhTitle && <p className="aca-zh" title={zhTitle}>{zhTitle}</p>}
      {c.authors.length > 0 && (
        <div className="aca-au">
          {c.authors.slice(0, 2).map((a, i) => (
            <span key={i} className="aca-au-i" title={a}><span className="aca-au-av" aria-hidden="true">{a.trim()[0]?.toUpperCase()}</span>{a}</span>
          ))}
        </div>
      )}
      {abs && <div className="aca-abs" title={c.abstract || undefined}>摘要：{abs}</div>}
      <div className="aca-act">
        <button type="button" className={c.fav ? 'on' : ''} onClick={() => onMark('fav')} aria-pressed={c.fav}><Icon name="star" size={16} stroke={1.8} />{c.fav ? '已收藏' : '收藏'}</button>
        <button type="button" className={c.liked ? 'on' : ''} onClick={() => onMark('like')} aria-pressed={c.liked}
          title={c.likes > 0 ? `公司里 ${c.likes} 人点过赞` : undefined}><Icon name="thumbUp" size={16} stroke={1.8} />点赞{c.likes > 0 && ` ${c.likes}`}</button>
        <button type="button" className="aca-share" onClick={() => void share()} title={copied ? '已复制标题和链接' : '复制标题和链接，发给同事'} aria-label="分享">
          {copied ? <Icon name="check" size={17} stroke={2} /> : <Icon name="reply" size={18} stroke={1.8} />}
        </button>
        <a className="aca-orig" href={c.fullText || c.url} target="_blank" rel="noreferrer"
          title={c.fullText ? '开放获取，可以免费看全文' : fromSite ? '打开期刊官网的论文页' : '打开出版社的论文页；全文多半要订阅才能看'}>
          <Icon name="external" size={16} stroke={1.9} />{c.fullText ? '免费全文' : '查看原文'}
        </a>
      </div>
    </article>
  );
}
