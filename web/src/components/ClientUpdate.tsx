// RTQEN 桌面客户端的更新提醒：管理员在后台「备份与远程接入」里填了最新的版本号以后，
// 用着更旧版本的人在客户端里会看到最上面这一行。做在网页里、不做在客户端里：已经发出去的旧客户端不用换也能看到。
// 浏览器里不出（问不到客户端的版本号）；后台没填、客户端已经是最新，也不出。
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { compareVersions, useClientVersion } from '../lib/rtqen';
import { Icon } from './Icons';

/** 点了「三天后再提醒」：记在这台电脑上，是针对哪一版点的、到什么时候为止。出了更新的一版会马上再提醒。 */
const LATER_KEY = 'rtqen.update.later';
const LATER_MS = 3 * 24 * 3600 * 1000;

function readLater(): { v: string; until: number } | null {
  try {
    const j = JSON.parse(localStorage.getItem(LATER_KEY) ?? 'null') as { v?: unknown; until?: unknown } | null;
    return j && typeof j.v === 'string' && typeof j.until === 'number' ? { v: j.v, until: j.until } : null;
  } catch { return null; }
}

export function ClientUpdateNotice() {
  const { profile } = useAuth();
  const mine = useClientVersion();
  // 客户端常常一开好几天：一小时问一次，后台填了新版本不用重开也能看到
  const q = useQuery({
    queryKey: ['client-latest'],
    queryFn: () => get<{ version: string; note: string }>('/api/remote/client'),
    enabled: !!profile && !!mine, staleTime: 10 * 60_000, refetchInterval: 60 * 60_000, retry: false,
  });
  const [later, setLater] = useState(readLater);
  const latest = q.data?.version ?? '';
  const newer = mine && latest ? compareVersions(latest, mine) : null;
  const show = newer !== null && newer > 0 && !(later && later.v === latest && later.until > Date.now());
  // 这一行要单独占位置：告诉样式「现在有这一行」，界面让出它的高度（见 global.css 的 .has-cu）
  useEffect(() => {
    if (!show) return;
    document.documentElement.classList.add('has-cu');
    return () => document.documentElement.classList.remove('has-cu');
  }, [show]);
  if (!show) return null;

  const snooze = () => {
    const next = { v: latest, until: Date.now() + LATER_MS };
    try { localStorage.setItem(LATER_KEY, JSON.stringify(next)); } catch { /* 存不了：这次打开期间不再出 */ }
    setLater(next);
  };
  return (
    <div className="cu" role="status">
      <Icon name="download" size={15} />
      <span className="cu-t">
        <b>RTQEN 客户端有新版本 {latest}</b>
        这台电脑上是 {mine}。{q.data?.note || '请向管理员要新的安装包。'}
      </span>
      <button type="button" className="gbtn" onClick={snooze}>三天后再提醒</button>
    </div>
  );
}
