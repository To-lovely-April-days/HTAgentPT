// 平台标志 RTQEN：一张横排的图，原图 1552×292。
// public/front/logo-rtqen.png（468×88）给侧栏、顶栏、资料夹顶栏；logo-rtqen-lg.png（935×176）给开场动画。
// 网页图标是标志里的字母 R 连同里面的烧瓶（public/favicon.png、apple-touch-icon.png）。
// 换标志时这四张图一起换，尺寸比例变了要改下面的 RATIO 和 global.css 里 .sl 的 aspect-ratio。

const RATIO = 1552 / 292;
export const LOGO_SRC = '/front/logo-rtqen.png';
export const LOGO_SRC_LG = '/front/logo-rtqen-lg.png';

/** 标志图。size 是高度。 */
export function BrandLogo({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <img src={LOGO_SRC} alt="RTQEN" width={Math.round(size * RATIO)} height={size} draggable={false}
      className={'brand-img' + (className ? ' ' + className : '')} />
  );
}

/** 顶栏用的：标志后面可以跟一个小字（如「资料夹」「管理后台」）。 */
export function BrandLockup({ size = 20, sub }: { size?: number; sub?: string }) {
  return (
    <span className="brand-lockup rt">
      <BrandLogo size={size} />
      {sub && <span>{sub}</span>}
    </span>
  );
}
