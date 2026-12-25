// 人的头像圆标：有从钉钉同步来的头像就显示图，没有（或图取不到）显示姓名的第一个字。
// 大小、底色由外面的样式定（.us-who i 这类）。图片地址是服务器给的 /api/avatars/编号，浏览器会长期缓存。
import { useState } from 'react';
import type { CSSProperties } from 'react';

export function AvatarMark({ src, name, style }: { src?: string | null; name: string; style?: CSSProperties }) {
  const [bad, setBad] = useState(false);
  return src && !bad
    ? <i aria-hidden="true" className="has-ava" style={style}><img src={src} alt="" loading="lazy" onError={() => setBad(true)} /></i>
    : <i aria-hidden="true" style={style}>{name.slice(0, 1)}</i>;
}
