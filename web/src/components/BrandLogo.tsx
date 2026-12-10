// 平台标志 rt ChemE：r 黑，t 从黑渐变到红，t 的头上一颗红泡、再往上一颗小空心泡；后面是同样圆头线条手画的 ChemE。
// 侧栏、顶栏、登录页、首页都用它；网页图标是 rt 放在黑底圆角方块里（public/favicon.svg）。
// 红色（#DC0A10）只在标志里用，界面其他地方的主色是靛蓝。
// hop=true（首页）：红泡在字母上一个一个跳，落到哪个字母那个字母轻轻一压；样式在 global.css 末尾的 .rt-hop。
import { useId } from 'react';

const RED = '#DC0A10';
const R = 'M16 40V88M16 57C16 46 24 40 34 40H40';
const T = 'M78 32V74C78 83 83 88 92 88H98M65 40H91';
const CHEME: [number, string][] = [
  [0, 'M75.1 18.9A44 44 0 1 0 75.1 81.1'],
  [106, 'M0 6V94M0 60C0 47 9 40 22 40C35 40 44 47 44 60V94'],
  [168, 'M0 67H54A27 27 0 1 0 46.1 86.1'],
  [239, 'M0 94V40M0 58C0 46 7 40 18 40C29 40 36 46 36 58V94M36 58C36 46 43 40 54 40C65 40 72 46 72 58V94'],
  [330, 'M60 6H0V94H60M0 50H52'],
];

/** svg 里的 id 不能带 React useId 给的特殊字符（url(#…) 认不出来）。 */
function useSvgId() {
  return 'rt' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
}

function Rt({ gid, ink, hop, draw }: { gid: string; ink: string; hop?: boolean; draw?: boolean }) {
  const pl = draw ? 1 : undefined;
  return (
    <>
      <defs>
        <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1="50" y1="0" x2="102" y2="0">
          <stop offset="0" stopColor={ink} /><stop offset="1" stopColor={RED} />
        </linearGradient>
      </defs>
      <path className="rt-pr" pathLength={pl} d={R} fill="none" stroke={ink} strokeWidth={15} strokeLinecap="round" strokeLinejoin="round" />
      <path className="rt-pt" pathLength={pl} d={T} fill="none" stroke={`url(#${gid})`} strokeWidth={15} strokeLinecap="round" strokeLinejoin="round" />
      <circle className={hop ? 'rt-b1 rt-hop' : 'rt-b1'} cx={78} cy={12} r={8} fill={RED} />
      <circle className="rt-b2" cx={89} cy={-3} r={4.4} fill="none" stroke={RED} strokeWidth={1.9} />
    </>
  );
}

/** 只有 rt 图形（侧栏收起时、小地方）。size 是高度。 */
export function LogoMark({ size = 24, light = false, className }: { size?: number; anim?: boolean; light?: boolean; className?: string }) {
  const gid = useSvgId();
  return (
    <svg width={Math.round((size * 98) / 105)} height={size} viewBox="8 -9 98 105" className={'rt-logo' + (className ? ' ' + className : '')}
      style={{ display: 'block', flexShrink: 0, overflow: 'visible' }} aria-hidden="true">
      <Rt gid={gid} ink={light ? '#fff' : 'var(--ink)'} />
    </svg>
  );
}

/** rt | ChemE 横排。size 是高度；hop=true 时红泡在字母上跳（首页）；draw=true 时一笔一笔画出来（进场动画）。 */
export function LogoLockup({ size = 26, light = false, hop = false, draw = false, className }: { size?: number; light?: boolean; hop?: boolean; draw?: boolean; className?: string }) {
  const pl = draw ? 1 : undefined;
  const gid = useSvgId();
  const ink = light ? '#fff' : 'var(--ink)';
  return (
    <svg width={Math.round((size * 323.8) / 105)} height={size} viewBox="8 -9 323.8 105" className={'rt-logo' + (hop ? ' rt-hopping' : '') + (draw ? ' rt-draw' : '') + (className ? ' ' + className : '')}
      style={{ display: 'block', flexShrink: 0, overflow: 'visible' }} role="img" aria-label="rt ChemE">
      <Rt gid={gid} ink={ink} hop={hop} draw={draw} />
      <line className="rt-div" pathLength={pl} x1={124} y1={48} x2={124} y2={96} stroke={ink} strokeWidth={2} strokeLinecap="round" opacity={0.25} />
      <g transform="translate(147.22,49.04) scale(0.46)">
        {CHEME.map(([x, d], i) => (
          <g key={i} transform={`translate(${x},0)`}>
            <path className={`rt-l${i}`} pathLength={pl} style={draw ? { ['--i' as string]: i } : undefined} d={d} fill="none" stroke={ink} strokeWidth={14} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ))}
      </g>
    </svg>
  );
}

/** 顶栏、侧栏、登录页用的：rt ChemE 横排，后面可以跟一个小字（如「资料夹」）。big：登录页，小字放到标志下面。 */
export function BrandLockup({ size = 24, sub, big = false }: { size?: number; sub?: string; big?: boolean }) {
  return (
    <span className={'brand-lockup rt' + (big ? ' big' : '')}>
      <LogoLockup size={size} />
      {sub && <span>{big ? 'HTLAB · ' + sub : sub}</span>}
    </span>
  );
}
