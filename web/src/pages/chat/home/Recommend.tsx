// 首页「为你推荐」（设计稿「首页-为你推荐」）：四列卡片——浅紫底上一张论文里的真图，下面论文标题和一个灰标签（按哪个方向推的）。
// 推什么跟着人走：助手记下的他在做的事排前面，再是他在「你最近在做什么？」里选的方向（标题右边「换方向」能再打开）。
// 每页穿插 4 份公司资料（同样按这些方向在公司资料库里找最接近的，权限和问答一样），左上角标「公司资料」，点开在平台里看。
// 点论文卡片在新窗口看原文（DOI）。底下「发现更多科研内容」再取一页。
// 一行排不满时卡片居中（比如论文库连不上、只剩几份公司资料）：列数按宽度算好交给样式，卡片大小和排满时一样。
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { fetchBlobUrl, get } from '../../../lib/api';
import { Icon } from '../../../components/Icons';
import { InterestPicker } from './InterestPicker';
import { DocPreviewModal } from '../ResultCards';

interface Rec { title: string; tag: string; meta: string; url: string; cover: string | null; kind?: 'paper' | 'doc'; docId?: string | null; fileName?: string | null }
interface RecPage { items: Rec[]; more: boolean; error?: string }
export interface Interests { picked: boolean; interests: string[] }

export function Recommend() {
  const mine = useQuery({ queryKey: ['discover-interests'], staleTime: 300_000, queryFn: () => get<Interests>('/api/discover/interests') });
  const [pickOpen, setPickOpen] = useState(false);
  const [doc, setDoc] = useState<Rec | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(4);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    // 每张卡片最窄 240、间隔 10：这个宽度放得下几列
    const fit = () => setCols(Math.max(1, Math.floor((el.clientWidth + 10) / 250)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const key = (mine.data?.interests ?? []).join('|');
  const rec = useInfiniteQuery({
    queryKey: ['discover-rec', key], enabled: mine.isSuccess, staleTime: 30 * 60_000,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => get<RecPage>(`/api/discover/recommend?page=${pageParam}`),
    getNextPageParam: (last, all) => (last.more && all.length < 20 ? all.length + 1 : undefined),
  });
  const items = (rec.data?.pages ?? []).flatMap((p) => p.items);
  const err = rec.data?.pages.at(-1)?.error ?? (rec.isError ? '推荐暂时取不到，过一会儿再看' : null);
  // 第一次进来（还没选过、也没跳过）：先问方向
  const ask = mine.isSuccess && !mine.data.picked;

  return (
    <section className="hrc" aria-label="为你推荐">
      <div className="hrc-h">
        <h2 className="hrc-t">为你推荐</h2>
        {mine.isSuccess && <button type="button" className="hrc-pick" onClick={() => setPickOpen(true)}>换方向</button>}
      </div>
      <div className="hrc-grid" ref={grid} style={{ '--hrc-cols': cols } as CSSProperties}>
        {items.map((x) => x.kind === 'doc' && x.docId ? (
          <button key={'d' + x.docId} type="button" className="hrc-card" onClick={() => setDoc(x)} title={`${x.title}\n${x.meta}`}>
            <span className="hrc-img"><Cover src={x.cover} doc /><span className="hrc-co">公司资料</span></span>
            <span className="hrc-n">{x.title}</span>
            <span className="hrc-tag">{x.tag}</span>
          </button>
        ) : (
          <a key={x.url + x.title} className="hrc-card" href={x.url} target="_blank" rel="noreferrer" title={x.meta ? `${x.title}\n${x.meta}` : x.title}>
            <span className="hrc-img"><Cover src={x.cover} /></span>
            <span className="hrc-n">{x.title}</span>
            <span className="hrc-tag">{x.tag}</span>
          </a>
        ))}
        {/* 加载时的占位卡片：正好排满一行（接着上一页时，先把没排满的那一行补齐），不会偏在一边 */}
        {(rec.isLoading || rec.isFetchingNextPage) && Array.from({ length: cols + (cols - (items.length % cols)) % cols }, (_, i) => (
          <span key={'s' + i} className="hrc-card hrc-skel" aria-hidden="true"><span className="hrc-img" /><span className="hrc-n" /><span className="hrc-tag" /></span>
        ))}
      </div>
      {err && <div className="hrc-err">{err}</div>}
      {rec.hasNextPage && !rec.isFetchingNextPage && (
        <button type="button" className="hrc-more" onClick={() => void rec.fetchNextPage()}>
          发现更多科研内容<Icon name="chevronsDown" size={18} stroke={1.6} />
        </button>
      )}
      {doc?.docId && (
        <DocPreviewModal src={`/api/files/${doc.docId}`} fileName={doc.fileName ?? doc.title} note={doc.meta} onClose={() => setDoc(null)} />
      )}
      {(ask || pickOpen) && mine.data && <InterestPicker initial={mine.data.interests} onClose={() => setPickOpen(false)} />}
    </section>
  );
}

// 论文图第一次要服务器去下全文、挑插图，慢；一次只取两张，别占满浏览器的连接把别的请求堵住。取到的记住，翻回来不再取。
const got = new Map<string, string | null>();
let running = 0;
const waiting: (() => void)[] = [];
async function load(src: string): Promise<string | null> {
  if (got.has(src)) return got.get(src) ?? null;
  if (running >= 2) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    const u = await fetchBlobUrl(src).catch(() => null);
    got.set(src, u);
    return u;
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** 论文里的真图；还没取到、这篇没有开放全文的，先放稿里那张论文页的示意图。 */
function Cover({ src, doc }: { src: string | null; doc?: boolean }) {
  const [url, setUrl] = useState<string | null>(src ? got.get(src) ?? null : null);
  useEffect(() => {
    if (!src || got.has(src)) return;
    let alive = true;
    void load(src).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [src]);
  return url
    ? <img className={doc ? 'hrc-cv doc' : 'hrc-cv'} src={url} alt="" />
    : <img src="/front/paper.png" alt="" loading="lazy" />;
}
