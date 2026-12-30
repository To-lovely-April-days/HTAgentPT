// 做 PPT 时右侧实时看：画好一页多一页；检查出问题的标「在改」；文件做好后换成导出文件的每页图。
// 画的过程中看到的是模型画的页加上系统的标题、页脚（和导出的一样，只是照片的位置先空着）。
import { useMemo, useState } from 'react';
import { Icon } from '../../../components/Icons';
import { Thumb } from '../PptTemplates';

type PageState = 'wait' | 'drawing' | 'drawn' | 'missed' | 'fixing' | 'fallback';
export type PptLivePage = { title: string; state: PageState; svg?: string };
export type PptLive = {
  /** 这一次做 PPT 的编号（步骤编号）、文件名 */
  id: string; file: string;
  pages: PptLivePage[];
  /** 最近画好的是第几页（从 0 数）；没点过哪一页时大图跟着它 */
  last: number;
  /** drawing 在画、在改 / exported 画完了，在检查文件 / theme 没画成，改用固定版式 / done 做好了 / stopped 这一轮结束了但没做完 */
  phase: 'drawing' | 'exported' | 'theme' | 'done' | 'stopped';
  /** 做好后：导出文件每页的图（地址），没有就接着用画的时候那些 */
  shots: string[];
};

const STATES: PageState[] = ['drawing', 'drawn', 'missed', 'fixing', 'fallback'];

/** 收到一条 ppt_live：开头那条（或换了一次做）新建，其余的改对应那一页。 */
export function pptLiveApply(cur: PptLive | null, p: Record<string, unknown>): PptLive | null {
  const id = typeof p.id === 'string' ? p.id : '';
  const total = typeof p.total === 'number' ? Math.max(0, Math.min(60, p.total)) : 0;
  if (!id || total === 0) return cur;
  const page = typeof p.page === 'number' ? p.page : 0;
  const state = p.state as string;
  let next = cur;
  if (!next || next.id !== id || state === 'start') {
    const titles = Array.isArray(p.titles) ? (p.titles as unknown[]) : [];
    next = {
      id, file: typeof p.file === 'string' ? p.file : 'PPT', last: -1, phase: 'drawing', shots: [],
      pages: Array.from({ length: total }, (_, i) => ({ title: typeof titles[i] === 'string' ? (titles[i] as string) : '', state: 'wait' as PageState })),
    };
    if (state === 'start') return next;
  }
  if (page === 0) {
    if (state === 'exported') return { ...next, phase: 'exported' };
    // 没画成、改用固定版式：画的那些用不上了，收掉，等文件做好
    if (state === 'theme') return { ...next, phase: 'theme', last: -1, pages: next.pages.map((x) => ({ title: x.title, state: 'wait' as PageState })) };
    return next;
  }
  const i = page - 1;
  if (i >= next.pages.length || !STATES.includes(state as PageState)) return next;
  const svg = typeof p.svg === 'string' && p.svg.length > 0 ? p.svg : undefined;
  return {
    ...next, phase: 'drawing', last: svg ? i : next.last,
    // 没带图的（正在画、在改、这次没画出来）：原来那张留着
    pages: next.pages.map((x, k) => (k === i ? { ...x, state: state as PageState, svg: svg ?? x.svg } : x)),
  };
}

/** 文件卡到了：是这一份就算做好，换成导出文件的每页图。 */
export function pptLiveDone(cur: PptLive | null, title: string, shots: string[]): PptLive | null {
  if (!cur || cur.phase === 'done' || cur.file !== title) return cur;
  return { ...cur, phase: 'done', shots };
}

/** 这一轮结束了（答完、断了、停了）：还没做好的不再显示「正在画」。 */
export function pptLiveStop(cur: PptLive | null): PptLive | null {
  if (!cur || cur.phase === 'done' || cur.phase === 'stopped') return cur;
  return { ...cur, phase: 'stopped', pages: cur.pages.map((x) => (x.state === 'drawing' || x.state === 'fixing' ? { ...x, state: x.svg ? 'drawn' : 'wait' } : x)) };
}

export const pptLiveRunning = (l: PptLive | null) => !!l && l.phase !== 'done' && l.phase !== 'stopped';

const TAG: Record<PageState, string> = { wait: '', drawing: '正在画', drawn: '', missed: '没画出来', fixing: '在改', fallback: '固定版式' };

function statusText(l: PptLive): string {
  const n = l.pages.length;
  if (l.phase === 'done') return `做好了 · ${n} 页`;
  if (l.phase === 'stopped') return '这次没做完';
  if (l.phase === 'theme') return '这次没画成，改用固定版式，稍等';
  if (l.phase === 'exported') return '画完了，正在检查文件';
  const fixing = l.pages.filter((x) => x.state === 'fixing').length;
  if (fixing > 0) return `检查出 ${fixing} 页有问题，在改`;
  const ok = l.pages.filter((x) => x.state === 'drawn' || x.state === 'fallback').length;
  return ok >= n ? '画完了，正在检查每一页' : `正在画 · 画好 ${ok}/${n} 页`;
}

/** 一页的图：做好后用导出文件的图，之前用画好的那张，都没有就写现在在干什么。 */
function Slide({ page, shot, n, running }: { page: PptLivePage; shot?: string; n: number; running: boolean }) {
  // 模型画的 SVG 只当图片显示（<img>），里面的脚本、外链都不会跑
  const src = useMemo(() => (page.svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(page.svg) : null), [page.svg]);
  if (shot) return <Thumb path={shot} alt={`第 ${n} 页`} />;
  return (
    <span className="ppt-th">
      {src ? <img src={src} alt={`第 ${n} 页`} />
        : <span className="pl-wait">{page.state === 'drawing' ? '正在画…' : page.state === 'missed' ? '这次没画出来' : page.state === 'drawn' ? '画好了' : running ? '等着画' : ''}</span>}
    </span>
  );
}

export function PptLivePanel({ live, onClose }: { live: PptLive; onClose: () => void }) {
  // 点过哪一页就一直看那一页；没点过，大图跟着最近画好的
  const [picked, setPicked] = useState<number | null>(null);
  const running = pptLiveRunning(live);
  const cur = Math.max(0, Math.min(live.pages.length - 1, picked ?? live.last));
  const page = live.pages[cur];
  return (
    <div className="pv-inner">
      <div className="pv-hd">
        <Icon name="present" size={15} className="pv-ic" />
        <b className="pv-t" title={live.file}>{live.file}</b>
        <span className="pl-st" role="status">{statusText(live)}</span>
        <button type="button" className="refs-x" aria-label="关闭 PPT 预览" onClick={onClose}><Icon name="x" size={14} style={{ display: 'block' }} /></button>
      </div>
      <div className="pl-scroll sc">
        {page && (
          <div className="pl-big">
            <Slide page={page} shot={live.shots[cur]} n={cur + 1} running={running} />
            <div className="pl-cap">
              <span className="m">{cur + 1} / {live.pages.length}</span>
              <b>{page.title || `第 ${cur + 1} 页`}</b>
              {running && TAG[page.state] && <span className="pl-cap-s">{TAG[page.state]}</span>}
              {!running && page.state === 'fallback' && <span className="pl-cap-s">这一页用了固定版式</span>}
              {picked !== null && running && <button type="button" className="pl-follow" onClick={() => setPicked(null)}>跟着最新的看</button>}
            </div>
          </div>
        )}
        <div className="pl-grid">
          {live.pages.map((x, i) => (
            <button key={i} type="button" className={'pl-pg' + (i === cur ? ' on' : '') + (running && (x.state === 'drawing' || x.state === 'fixing') ? ' busy' : '')}
              aria-label={`看第 ${i + 1} 页`} aria-current={i === cur ? 'true' : undefined} onClick={() => setPicked(i)}>
              <span className="pl-pg-i">
                <Slide page={x} shot={live.shots[i]} n={i + 1} running={running} />
                {running && TAG[x.state] && x.svg && <span className="pl-tag">{TAG[x.state]}</span>}
              </span>
              <span className="pl-pg-n">{String(i + 1).padStart(2, '0')}</span>
            </button>
          ))}
        </div>
        {live.phase !== 'done' && live.phase !== 'theme' && live.pages.some((x) => x.svg) && (
          <p className="pl-note">这里是画的过程，照片的位置先空着；导出的文件做好后会换成文件里每一页的样子。</p>
        )}
      </div>
    </div>
  );
}
