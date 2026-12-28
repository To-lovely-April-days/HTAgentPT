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

let version: string | null = null;
let askingVersion: Promise<string | null> | null = null;

/** 这个客户端的版本号（客户端「关于」里显示的那个，如 2026.12.28）。不在客户端里、还没问到之前是 null。 */
export function useClientVersion(): string | null {
  const inClient = useInClient();
  const [v, setV] = useState(version);
  useEffect(() => {
    if (version) { setV(version); return; }
    if (!inClient) return;
    let alive = true;
    askingVersion ??= fetch('/__rtqen/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
      .then((j: { version?: unknown } | null) => (j && typeof j.version === 'string' ? j.version : null), () => null)
      .then((got) => { version = got; askingVersion = null; return got; });
    void askingVersion.then((got) => { if (alive && got) setV(got); });
    return () => { alive = false; };
  }, [inClient]);
  return v;
}

/** 版本号比大小：用点隔开的几段数字（2026.12.28），一段一段比；a 新是正数，一样是 0。有一个看不懂（比如开发时的 dev）就是 null。 */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
  const x = parse(a.trim());
  const y = parse(b.trim());
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
