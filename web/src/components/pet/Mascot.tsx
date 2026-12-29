// 回答里的小人（小桐）：照公司的吉祥物画的平滑矢量版——黑红头盔、额头 HTLAB 标牌、两边带天线的耳罩、黑色连体服红色镶边、红靴子。
// 只有一个站姿；干活时身体轻轻动（点头、歪头、跳一下、晃一下），右上角冒一个小圆牌说明在干什么（图标用 Icons 里现成的）。
// 首页输入框上的小人、分头查里的小人还是原来的像素版（PixelSprite），这里只管回答里的这一个。
import { memo } from 'react';
import { Icon } from '../Icons';
import type { Act } from './thinking';

const INK = '#1B1B1F';
const DARK = '#2B2B31';
const RED = '#D7263D';
const SKIN = '#FBD5BE';

/** 每个动作：右上角小圆牌里的图标，身体怎么动（bob 上下轻晃 / tilt 歪头 / hop 跳 / shake 左右晃）。 */
const LOOK: Record<Act, { icon: string; move: 'bob' | 'tilt' | 'hop' | 'shake' }> = {
  scratch: { icon: 'help', move: 'tilt' },
  ponder: { icon: 'more', move: 'tilt' },
  read: { icon: 'book', move: 'bob' },
  mag: { icon: 'search', move: 'tilt' },
  calc: { icon: 'calc', move: 'bob' },
  web: { icon: 'globe', move: 'bob' },
  oops: { icon: 'refresh', move: 'shake' },
  idea: { icon: 'bulb', move: 'hop' },
  write: { icon: 'edit', move: 'bob' },
  ask: { icon: 'help', move: 'tilt' },
};

/** act 不给就是站着不动；给了就按这个动作动起来，并在右上角冒小圆牌。 */
export const Mascot = memo(function Mascot({ width = 32, act, title, className }: {
  width?: number; act?: Act; title?: string; className?: string;
}) {
  const height = Math.round(width * 1.25);
  const look = act ? LOOK[act] : null;
  const badge = Math.max(13, Math.round(width * 0.42));
  return (
    <span className={'mc' + (look ? ' live mc-' + look.move : '') + (className ? ' ' + className : '')} style={{ width, height }}
      role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} title={title}>
      <svg className="mc-fig" width={width} height={height} viewBox="0 0 120 150">
        {/* 身体 */}
        <g>
          <rect x="44" y="122" width="13" height="14" rx="3" fill={INK} />
          <rect x="63" y="122" width="13" height="14" rx="3" fill={INK} />
          {/* 靴子：红靴筒 + 黑鞋头 */}
          <rect x="37" y="127" width="21" height="16" rx="4.5" fill={RED} />
          <rect x="62" y="127" width="21" height="16" rx="4.5" fill={RED} />
          <path d="M38 134 L57 134" stroke={INK} strokeWidth="2" />
          <path d="M63 134 L82 134" stroke={INK} strokeWidth="2" />
          <path d="M32 145 Q32 140.5 37 140.5 L57 140.5 Q59 140.5 59 143 L59 145 Q59 147 57 147 L34 147 Q32 147 32 145Z" fill={INK} />
          <path d="M88 145 Q88 140.5 83 140.5 L63 140.5 Q61 140.5 61 143 L61 145 Q61 147 63 147 L86 147 Q88 147 88 145Z" fill={INK} />
          {/* 胳膊、手套 */}
          <path d="M42 95 Q33 101 28 112" fill="none" stroke={INK} strokeWidth="12" strokeLinecap="round" />
          <path d="M78 95 Q87 101 92 112" fill="none" stroke={INK} strokeWidth="12" strokeLinecap="round" />
          <path d="M37 92 Q28 99 24 109" fill="none" stroke={RED} strokeWidth="2.4" strokeLinecap="round" />
          <path d="M83 92 Q92 99 96 109" fill="none" stroke={RED} strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="27" cy="116" r="6.6" fill="#4A4A52" stroke={INK} strokeWidth="1.4" />
          <circle cx="93" cy="116" r="6.6" fill="#4A4A52" stroke={INK} strokeWidth="1.4" />
          {/* 躯干、腰线、拉链、领子、胸牌 */}
          <path d="M39 91 Q60 82 81 91 L82 121 Q60 132 38 121 Z" fill={INK} />
          <path d="M39 113 Q60 121 81 113" fill="none" stroke={RED} strokeWidth="2.6" strokeLinecap="round" />
          <path d="M60 90 L60 116" stroke={RED} strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="60" cy="94" r="2.6" fill={RED} />
          <path d="M47 85 Q60 93 73 85 L73 90 Q60 97 47 90 Z" fill={DARK} />
          <rect x="66" y="98" width="11" height="6" rx="3" fill="#0E0E11" stroke={RED} strokeWidth="1" />
        </g>
        {/* 头：歪头时只转这一组 */}
        <g className="mc-head">
          {/* 天线、耳罩 */}
          <path d="M16 52 L14 31" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          <path d="M104 52 L106 31" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          <rect x="10" y="47" width="13" height="28" rx="5.5" fill={INK} />
          <rect x="97" y="47" width="13" height="28" rx="5.5" fill={INK} />
          <rect x="14.6" y="53" width="2.8" height="16" rx="1.4" fill={RED} />
          <rect x="102.6" y="53" width="2.8" height="16" rx="1.4" fill={RED} />
          {/* 头盔 */}
          <path d="M20 50 C20 25 38 11 60 11 C82 11 100 25 100 50 C100 71 89 86 60 86 C31 86 20 71 20 50Z" fill={INK} />
          <path d="M38 18.5 L46.5 15 L44 30.5 L32 34.5 Z" fill={RED} />
          <path d="M82 18.5 L73.5 15 L76 30.5 L88 34.5 Z" fill={RED} />
          <rect x="49" y="14" width="22" height="12" rx="3" fill={DARK} />
          <path d="M29 31 Q35 20 46 15.5" fill="none" stroke="#fff" strokeOpacity=".14" strokeWidth="2" strokeLinecap="round" />
          {/* 额头的 HTLAB 标牌 */}
          <ellipse cx="60" cy="38" rx="25" ry="9.6" fill="#0E0E11" stroke={RED} strokeWidth="2.6" />
          <text x="60" y="42.2" textAnchor="middle" fill="#fff" fontFamily="Inter, Arial, sans-serif" fontSize="11.5" fontWeight="800"
            fontStyle="italic" textLength="37" lengthAdjust="spacingAndGlyphs">HTLAB</text>
          {/* 脸 */}
          <path d="M31 57 Q31 50 38 50 L82 50 Q89 50 89 57 L89 66 Q89 82 60 82 Q31 82 31 66 Z" fill={SKIN} />
          <path d="M31 57 Q31 50 38 50 L82 50 Q89 50 89 57 Q60 52.5 31 57 Z" fill="#EDBFA4" fillOpacity=".75" />
          <path d="M26 61 L33.5 63 L37 78.5 Q31.5 81 27.5 73 Z" fill="#24242A" />
          <path d="M94 61 L86.5 63 L83 78.5 Q88.5 81 92.5 73 Z" fill="#24242A" />
          <path d="M37 56 L50.5 59" stroke="#2A1C17" strokeWidth="3.6" strokeLinecap="round" />
          <path d="M83 56 L69.5 59" stroke="#2A1C17" strokeWidth="3.6" strokeLinecap="round" />
          <g className="mc-eyes">
            <circle cx="45.5" cy="66.5" r="6.4" fill="#2A1A15" />
            <circle cx="74.5" cy="66.5" r="6.4" fill="#2A1A15" />
            <circle cx="43.6" cy="64.2" r="2" fill="#fff" />
            <circle cx="72.6" cy="64.2" r="2" fill="#fff" />
            <circle cx="47.6" cy="68.8" r=".9" fill="#fff" fillOpacity=".8" />
            <circle cx="76.6" cy="68.8" r=".9" fill="#fff" fillOpacity=".8" />
          </g>
          <ellipse cx="38.5" cy="74.5" rx="4" ry="2.5" fill="#F6A69B" fillOpacity=".75" />
          <ellipse cx="81.5" cy="74.5" rx="4" ry="2.5" fill="#F6A69B" fillOpacity=".75" />
          <ellipse cx="60" cy="70.8" rx="1.7" ry="1.3" fill="#F08B7E" />
          <path d="M57 76.4 Q60 78 63 76.4" fill="none" stroke="#7A4A3C" strokeWidth="1.4" strokeLinecap="round" />
        </g>
      </svg>
      {look && (
        <span className="mc-badge" key={act} style={{ width: badge, height: badge }} aria-hidden="true">
          <Icon name={look.icon} size={Math.round(badge * 0.62)} stroke={2.2} />
        </span>
      )}
    </span>
  );
});
