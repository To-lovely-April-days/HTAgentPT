// 进场动画：打开网页时播一次「滴一滴试剂，反应开始」——
// 灰色的 RTQEN 先出来，一滴试剂落进 Q 里，颜色从落点向外扩散到整个标志，烧瓶和字母里冒出气泡；约 3 秒后淡出。
// 每次登录进来播一次；之后在同一个标签页里刷新、换页都不再播。点一下或按任意键跳过。
// 系统开了「减少动态效果」：不落液滴、不冒泡，彩色标志淡出来停一下就走。
// 样式在 global.css 的 .splash / .sl。
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { LOGO_SRC_LG } from './BrandLogo';

const KEY = 'htlab.splash';

/** 气泡：从哪里冒（占标志宽、高的百分比）、多大（像素）、晚多久（秒）、升多高（像素）、是不是空心。
 * 位置对着图里的东西：R 里的烧瓶、Q 里的液面、E 上的分子、T 和 N 头上的液滴。 */
const BUBBLES: [x: number, y: number, size: number, delay: number, rise: number, hollow?: boolean][] = [
  [7.6, 66, 9, 0, 92], [9.4, 60, 6, .35, 74, true], [8.2, 68, 5, .7, 104], [10.4, 64, 7, 1.0, 82],
  [47, 52, 10, .1, 96], [50.5, 48, 6, .45, 78, true], [52.5, 44, 8, .8, 110], [48.5, 54, 5, 1.05, 70], [45.5, 50, 6, .6, 88, true],
  [37.5, 6, 6, .55, 46, true], [72, 46, 7, .3, 84], [75, 40, 5, .9, 68, true], [97.6, 20, 7, .6, 60],
];

function shouldPlay(): boolean {
  try { return sessionStorage.getItem(KEY) !== '1'; } catch { return false; }
}

function reducedMotion(): boolean {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** 登录成功时叫一下：这次进来要播开场动画（退出再登录、换个账号登录都算）。 */
export function armSplash() {
  try { sessionStorage.removeItem(KEY); } catch { /* 存不了就算了 */ }
}

export function Splash({ sub }: { sub: string }) {
  const [stage, setStage] = useState<'on' | 'out' | 'gone'>(() => (shouldPlay() ? 'on' : 'gone'));
  // 图到了才开演，不然动画放完了标志还没出来；等 1.2 秒还没到也开演，不卡在这里
  const [ready, setReady] = useState(false);
  const [calm] = useState(reducedMotion);
  const img = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (stage !== 'on') return;
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 存不了就每次都播 */ }
    if (img.current?.complete) setReady(true); // 图在缓存里，onLoad 可能已经错过了
    const wait = setTimeout(() => setReady(true), 1200);
    const skip = () => setStage('out');
    window.addEventListener('keydown', skip);
    return () => { clearTimeout(wait); window.removeEventListener('keydown', skip); };
  }, [stage]);

  useEffect(() => {
    if (stage !== 'on' || !ready) return;
    const t = setTimeout(() => setStage('out'), calm ? 1800 : 3000);
    return () => clearTimeout(t);
  }, [stage, ready, calm]);

  useEffect(() => {
    if (stage !== 'out') return;
    const t = setTimeout(() => setStage('gone'), 700);
    return () => clearTimeout(t);
  }, [stage]);

  if (stage === 'gone') return null;
  return (
    <div className={'splash' + (stage === 'out' ? ' out' : '')} onClick={() => setStage('out')} aria-hidden="true">
      <div className={'splash-box' + (ready ? ' go' : '') + (calm ? ' calm' : '')}>
        <div className="sl">
          <img className="sl-ghost" src={LOGO_SRC_LG} alt="" draggable={false} />
          <img className="sl-color" src={LOGO_SRC_LG} alt="" draggable={false}
            ref={img} onLoad={() => setReady(true)} onError={() => setReady(true)} />
          <i className="sl-drop" />
          <i className="sl-ring" />
          {BUBBLES.map(([x, y, s, d, rise, hollow], i) => (
            <i key={i} className={'sl-bub' + (hollow ? ' hollow' : '') + ' c' + (i % 3)}
              style={{ left: x + '%', top: y + '%', width: s, height: s, '--d': d + 's', '--rise': -rise + 'px' } as CSSProperties} />
          ))}
        </div>
        <span className="splash-sub">HTLAB · {sub}</span>
      </div>
      <span className="splash-skip">点一下跳过</span>
    </div>
  );
}
