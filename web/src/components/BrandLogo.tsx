// HTLAB 标志（流线 H）：左右两竖、中间一道波浪连起来的手写感「H」，右上一颗品牌红的点——也像在说「Hi」。
// 侧栏、首页、对话里助手的头像、登录页都用它；网页图标是同一个图形放在黑底方块里（public/favicon.svg）。
// anim=true：首页进场时先一笔画出 H，再红点一闪（样式在 home.css 的 .lg-*）。
const H_PATH = 'M17 14 V50 M17 33 C25 22, 37 44, 46 31 M46 31 V50';

export function LogoMark({ size = 24, anim = false, light = false, className }: { size?: number; anim?: boolean; light?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} style={{ display: 'block', flexShrink: 0, overflow: 'visible' }} aria-hidden="true">
      <path className={anim ? 'lg-w' : undefined} d={H_PATH} fill="none" stroke={light ? '#fff' : 'var(--ink)'} strokeWidth={7.5} strokeLinecap="round" strokeLinejoin="round" />
      <circle className={anim ? 'lg-dot' : undefined} cx={46} cy={16} r={5} fill="var(--brand)" />
    </svg>
  );
}

/** 标志 + 「HTLAB」字 + 小字「智能助手」：侧栏顶上、登录页。 */
export function BrandLockup({ size = 24, sub = '智能助手', big = false }: { size?: number; sub?: string; big?: boolean }) {
  return (
    <span className={'brand-lockup' + (big ? ' big' : '')}>
      <LogoMark size={size} />
      <b>HTLAB</b>
      {sub && <span>{sub}</span>}
    </span>
  );
}
