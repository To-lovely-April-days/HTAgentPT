// 进场动画：打开网页时 rt ChemE 一笔一笔画出来、红泡弹出来，下面一行小字，约 2.6 秒后淡出。
// 同一个浏览器窗口只播一次（刷新、换页都不再播）；点一下或按任意键跳过；系统开了「减少动态效果」就不播。
import { useEffect, useState } from 'react';
import { LogoLockup } from './BrandLogo';

const KEY = 'htlab.splash';

function shouldPlay(): boolean {
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    return sessionStorage.getItem(KEY) !== '1';
  } catch { return false; }
}

export function Splash({ sub }: { sub: string }) {
  const [stage, setStage] = useState<'on' | 'out' | 'gone'>(() => (shouldPlay() ? 'on' : 'gone'));

  useEffect(() => {
    if (stage !== 'on') return;
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 存不了就每次都播 */ }
    const t = setTimeout(() => setStage('out'), 2600);
    const skip = () => setStage('out');
    window.addEventListener('keydown', skip);
    return () => { clearTimeout(t); window.removeEventListener('keydown', skip); };
  }, [stage]);

  useEffect(() => {
    if (stage !== 'out') return;
    const t = setTimeout(() => setStage('gone'), 700);
    return () => clearTimeout(t);
  }, [stage]);

  if (stage === 'gone') return null;
  return (
    <div className={'splash' + (stage === 'out' ? ' out' : '')} onClick={() => setStage('out')} aria-hidden="true">
      <div className="splash-box">
        <LogoLockup size={72} draw />
        <span className="splash-sub">HTLAB · {sub}</span>
      </div>
      <span className="splash-skip">点一下跳过</span>
    </div>
  );
}
