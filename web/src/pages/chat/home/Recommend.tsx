// 首页「为你推荐」（设计稿「首页-为你推荐」）：四列卡片——浅紫底上一张论文页的图，下面论文标题和一个灰标签（按哪个方向推的）。
// 点卡片在新窗口看原文（DOI）。底下「发现更多科研内容」再取一页。方向在「你最近在做什么？」里选，标题右边「换方向」能再打开。
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { get } from '../../../lib/api';
import { Icon } from '../../../components/Icons';
import { InterestPicker } from './InterestPicker';

interface Rec { title: string; tag: string; meta: string; url: string }
interface RecPage { items: Rec[]; more: boolean; error?: string }
export interface Interests { picked: boolean; interests: string[] }

export function Recommend() {
  const mine = useQuery({ queryKey: ['discover-interests'], staleTime: 300_000, queryFn: () => get<Interests>('/api/discover/interests') });
  const [pickOpen, setPickOpen] = useState(false);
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
      <div className="hrc-grid">
        {items.map((x) => (
          <a key={x.url + x.title} className="hrc-card" href={x.url} target="_blank" rel="noreferrer" title={x.meta ? `${x.title}\n${x.meta}` : x.title}>
            <span className="hrc-img"><img src="/front/paper.png" alt="" loading="lazy" /></span>
            <span className="hrc-n">{x.title}</span>
            <span className="hrc-tag">{x.tag}</span>
          </a>
        ))}
        {(rec.isLoading || rec.isFetchingNextPage) && Array.from({ length: 4 }, (_, i) => (
          <span key={'s' + i} className="hrc-card hrc-skel" aria-hidden="true"><span className="hrc-img" /><span className="hrc-n" /><span className="hrc-tag" /></span>
        ))}
      </div>
      {err && <div className="hrc-err">{err}</div>}
      {rec.hasNextPage && !rec.isFetchingNextPage && (
        <button type="button" className="hrc-more" onClick={() => void rec.fetchNextPage()}>
          发现更多科研内容<Icon name="chevronsDown" size={18} stroke={1.6} />
        </button>
      )}
      {(ask || pickOpen) && mine.data && <InterestPicker initial={mine.data.interests} onClose={() => setPickOpen(false)} />}
    </section>
  );
}
