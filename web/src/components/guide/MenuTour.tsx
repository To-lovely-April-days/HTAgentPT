// 菜单指引（设计稿「第一次进来的菜单指引」）：第一次进首页时自动出来一次。先是正中一张欢迎卡，
// 开始后页面压暗，菜单一项一项圈出来（靛蓝圈 + 淡紫晕），旁边一个小气泡说这项是干什么的，最后停在 ? 上。
// 气泡默认在圈的下面；圈在页面底部（左下角自己的名字）、下面放不下时，气泡改到圈的上面。
// 只讲这个人能看到的菜单（页面上找不到的那项不出现）。每一步都能跳过，Esc 也是跳过；← → 上一步、下一步。
// 跳过和看完都按账号记在这台电脑上，不再自己出来；教程窗口顶上「重看菜单指引」能再看。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { guide, useGuide } from './guideStore';

export interface TourStep { sel: string; title: string; text: string }

/** 顶栏各项气泡里的话：按地址给（顶栏上写的名字当标题）。没在这里的项只出标题。 */
export const TOUR_TEXT: Record<string, string> = {
  '/chat': '问资料、算参数、出文件，都在这里问。回答里数字后面的小方块是出处，点一下看原文。',
  '/files': '你的资料放这里：传上来交主管审，审过后在对话里就能查到。上传时选好「谁能查到」。',
  '/cases': '故障案例：遇到问题先看看以前有没有处理过类似的。',
  '/prices': '价格库：查材料、配件的单价和历史价格。',
  '/generate': '按模板填技术协议这类文件，没填完的随时接着填。',
  '/tickets': '报修工单：客户报的修在这里处理。',
  '/approvals': '本部门同事交上来的资料，在这里审。',
  '/review': '各公司交上来的共享资料，在这里审。',
  '/admin': '用户、角色、资料库、模型这些设置都在这里。',
};
export const TOUR_HELP: TourStep = { sel: '.gd-help', title: '? 使用教程', text: '资料夹怎么用的动画演示在这里，这份菜单指引也能在这里重看。' };

/** 主界面放一个：第一次进首页（ready 之后、开场动画放完）自动开；教程窗口里点「重看」也从这里开。 */
export function MenuTourHost({ uid, steps, ready }: { uid: string; steps: TourStep[]; ready: boolean }) {
  const g = useGuide();
  useEffect(() => {
    if (!ready || steps.length === 0 || guide.tourSeen(uid)) return;
    // 等开场动画（.splash）放完、首页浮上来，再停一下
    let t = 0;
    const wait = () => { t = window.setTimeout(() => (document.querySelector('.splash') ? wait() : guide.startTour()), document.querySelector('.splash') ? 300 : 900); };
    wait();
    return () => window.clearTimeout(t);
  }, [ready, uid, steps.length]);
  if (!g.tour) return null;
  return <MenuTour steps={steps} onEnd={() => guide.endTour(uid)} />;
}

function MenuTour({ steps, onEnd }: { steps: TourStep[]; onEnd: () => void }) {
  // 打开那一刻页面上有的才讲（没权限的项根本不在顶栏上）。只在打开时定一次：顶栏每次重画都给新数组，跟着变会一直重量
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const live = useMemo(() => steps.filter((s) => document.querySelector(s.sel)), []);
  const n = live.length;
  const [i, setI] = useState(-1);   // -1 = 欢迎卡
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = i >= 0 ? live[i] : null;

  const measure = useCallback(() => {
    const el = step ? document.querySelector(step.sel) : null;
    setRect(el ? el.getBoundingClientRect() : null);
  }, [step]);
  useLayoutEffect(() => { measure(); }, [measure]);
  // 气泡自己有多高：画出来以后量一下，用来判断下面放不放得下（每一步的字数不一样，高度不一样）
  const bubble = useRef<HTMLDivElement>(null);
  const [bubbleH, setBubbleH] = useState(0);
  useLayoutEffect(() => { setBubbleH(bubble.current?.offsetHeight ?? 0); }, [i, rect]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  const next = useCallback(() => { if (i >= n - 1) onEnd(); else setI(i + 1); }, [i, n, onEnd]);
  const prev = useCallback(() => setI((x) => Math.max(0, x - 1)), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onEnd(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); prev(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [next, prev, onEnd, i]);

  // 一项都找不到（顶栏还没出来之类）：直接结束
  useEffect(() => { if (n === 0) onEnd(); }, [n, onEnd]);
  if (n === 0) return null;

  const dots = <span className="mt-dots" aria-hidden="true">{live.map((_, k) => <i key={k} className={k === i ? 'on' : undefined} />)}</span>;

  // 欢迎卡：没有圈，正中一张
  if (!step) {
    return (
      <div className="mt-mask" role="dialog" aria-modal="true" aria-label="菜单指引">
        <div className="mt-card mt-welcome">
          <b className="mt-t">第一次来？先认识一下上面的菜单</b>
          <span className="mt-x">一共 {n} 项，半分钟看完。不想看就跳过——以后点右上角的 ? 还能再看。</span>
          <div className="mt-a">
            <button type="button" className="kb kb-text kb-sm" onClick={onEnd}>跳过</button>
            <button type="button" className="kb kb-pri kb-sm" style={{ marginLeft: 'auto' }} autoFocus onClick={() => setI(0)}>开始</button>
          </div>
        </div>
      </div>
    );
  }

  const last = i === n - 1;
  const r = rect;
  const round = !!r && r.width < 44;   // ? 这种小圆按钮：圈也是圆的
  const ring = r && (round
    ? { left: r.left + r.width / 2 - (r.width + 12) / 2, top: r.top + r.height / 2 - (r.width + 12) / 2, width: r.width + 12, height: r.width + 12, borderRadius: '50%' }
    : { left: r.left - 6, top: r.top - 4, width: r.width + 12, height: r.height + 8, borderRadius: 10 });
  const cx = r ? r.left + r.width / 2 : window.innerWidth / 2;
  const left = Math.max(16, Math.min(window.innerWidth - 316, cx - 40));
  const below = r ? r.bottom + 16 : 80;
  // 下面放不下、上面放得下：放到圈的上面，小箭头朝下
  const up = !!r && bubbleH > 0 && below + bubbleH > window.innerHeight - 12 && r.top - 16 - bubbleH >= 12;
  const top = up && r ? r.top - 16 - bubbleH : below;
  return (
    <div className="mt-layer" role="dialog" aria-modal="true" aria-label={`菜单指引：${step.title}`}>
      {/* 压暗用圈的大阴影做（圈外整屏压暗、圈里透出原样）；挡住点击，免得点穿到下面 */}
      <div className="mt-block" />
      {ring && <i className="mt-ring" style={ring} />}
      <div className="mt-card mt-bubble" style={{ left, top }} key={i} ref={bubble}>
        <i className={'mt-arrow' + (up ? ' dn' : '')} style={{ left: cx - left - 6 }} />
        <span className="mt-n">{i + 1} / {n}</span>
        <b className="mt-t">{step.title}</b>
        {step.text && <span className="mt-x">{step.text}</span>}
        <div className="mt-a">
          {!last && <button type="button" className="kb kb-text kb-sm" onClick={onEnd}>跳过</button>}
          {dots}
          {i > 0 && <button type="button" className="kb kb-ghost kb-sm" onClick={prev}>上一步</button>}
          <button type="button" className="kb kb-pri kb-sm" autoFocus onClick={next}>{last ? '知道了，开始用' : '下一步'}</button>
        </div>
      </div>
    </div>
  );
}
