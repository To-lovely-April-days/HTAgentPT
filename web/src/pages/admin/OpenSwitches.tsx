// 系统设置顶上两个开关：只开资料夹、允许员工自己注册。点一下就存。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, put } from '../../lib/api';
import { ErrorBox } from '../../components/Common';

const ITEMS: [string, string, string][] = [
  ['app.drive_only', '只开资料夹',
    '打开后，员工登录只看到资料夹（对话、项目、案例、价格查询这些先不开放，接口也拦住）；系统管理员照常用，有后台权限的人保留「管理后台」入口；客户门户不受影响。以后要开放，关掉就行。'],
  ['auth.self_signup', '允许员工自己注册',
    '登录页显示「注册账号」。注册时选职位（在「用户与权限 → 职位」里维护），管理岗由系统管理员审批，其余由部门主管审批，通过后才能登录。'],
];

export default function OpenSwitches() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get<Record<string, string>>('/api/config') });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flip = async (key: string, on: boolean) => {
    setBusy(key); setError(null);
    try { await put('/api/config', { values: { [key]: on ? 'on' : 'off' } }); await qc.invalidateQueries({ queryKey: ['config'] }); }
    catch (e) { setError(e instanceof ApiError ? e.message : '没改成'); } finally { setBusy(null); }
  };
  return (
    <div className="os">
      {ITEMS.map(([key, title, desc]) => {
        const on = cfg.data?.[key] === 'on';
        return (
          <div key={key} className="ps-opt">
            <button type="button" role="switch" aria-checked={on} aria-label={title} className={'ps-sw' + (on ? ' on' : '')} disabled={!cfg.data || busy === key} onClick={() => void flip(key, !on)}><i /></button>
            <div><b>{title}</b><span>{desc}</span></div>
          </div>
        );
      })}
      {error && <ErrorBox message={error} />}
    </div>
  );
}
