// 用户与权限：三个页签。
// · 组织架构：部门树和主管——决定「谁审谁」；
// · 账号：开通、改角色、调部门、重置口令（全系统唯一的改密通道）、停用与导出记录（离职回收）；
// · 角色与功能权限：每个角色能用哪些功能、能看哪些密级。
import { useState } from 'react';
import type React from 'react';
import OrgTreeTab from './OrgTreeTab';
import AccountsTab from './AccountsTab';
import RolesTab from './RolesTab';
import PositionsTab from './PositionsTab';
import SignupsTab from './SignupsTab';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import type { SignupRow } from '../../lib/types';

type Tab = 'org' | 'positions' | 'accounts' | 'signups' | 'roles';

export default function UsersPage() {
  const [tab, setTab] = useState<Tab>('accounts');
  const pending = useQuery({ queryKey: ['signups', false], queryFn: () => get<SignupRow[]>('/api/signups'), refetchInterval: 60_000 }).data?.length ?? 0;
  const tabStyle = (on: boolean): React.CSSProperties => ({
    height: 48, display: 'inline-flex', alignItems: 'center', fontSize: 14, cursor: 'pointer', background: 'none', border: 'none',
    fontFamily: 'var(--font)', padding: 0, borderBottom: on ? '2px solid var(--accent)' : '2px solid transparent',
    color: on ? 'var(--accent-ink)' : 'var(--ink-2)', fontWeight: on ? 600 : 400,
  });
  const tabs: [Tab, string][] = [['accounts', '账号'], ['org', '组织架构'], ['positions', '职位'], ['roles', '角色与功能权限'], ['signups', '注册申请']];
  return (
    <>
      <div role="tablist" style={{ flexShrink: 0, display: 'flex', gap: 28, padding: '0 40px', background: 'var(--panel)', borderBottom: '1px solid var(--line)' }}>
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} style={tabStyle(tab === k)} onClick={() => setTab(k)}>
            {label}{k === 'signups' && pending > 0 && <span className="ps-badge">{pending}</span>}
          </button>
        ))}
      </div>
      {tab === 'org' && <OrgTreeTab />}
      {tab === 'accounts' && <AccountsTab />}
      {tab === 'roles' && <RolesTab />}
      {tab === 'positions' && <PositionsTab />}
      {tab === 'signups' && <SignupsTab />}
    </>
  );
}
