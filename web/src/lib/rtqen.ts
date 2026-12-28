// 是不是开在 RTQEN 桌面客户端里。客户端的本机入口才有 /__rtqen/ping 这个地址，浏览器里问不到。
// 认出来一次就记住（这一次打开页面期间不会变）；没认出来不记，下次用到再问。
import { useEffect, useState } from 'react';

let known = false;
let asking: Promise<boolean> | null = null;

function ask(): Promise<boolean> {
  if (!asking) {
    asking = fetch('/__rtqen/ping').then((r) => (r.ok ? r.text() : '')).then((t) => t === 'rtqen', () => false)
      .then((yes) => { known = yes; asking = null; return yes; });
  }
  return asking;
}

/** 在 RTQEN 桌面客户端里是 true；浏览器里、还没问到之前是 false。 */
export function useInClient(): boolean {
  const [yes, setYes] = useState(known);
  useEffect(() => {
    if (known) { setYes(true); return; }
    let alive = true;
    void ask().then((v) => { if (alive && v) setYes(true); });
    return () => { alive = false; };
  }, []);
  return yes;
}
