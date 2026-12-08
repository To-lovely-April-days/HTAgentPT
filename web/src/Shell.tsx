import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { createContext, Fragment, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from './lib/api';
import type { ApprovalSummary } from './lib/types';
import { ADMIN_PERMS, adminNavFor, canEnterAdmin } from './pages/admin/AdminLayout';
import { useAuth } from './lib/auth';
import { ClsBadge } from './components/Common';
import { BrandLockup, LogoMark } from './components/BrandLogo';
import { Icon } from './components/Icons';
import { Perm } from './lib/types';

interface NavItem { to: string; label: string; icon: string; badge?: number; }

/** 侧栏导航按角色与权限给：业务角色以对话为首页，其余入口是对话里卡片深链过去的那几页，
 * 摆出来让人也能直接进；管理后台与总部审核台仍是各自独立的管理界面（表 9-1、表 3-1）。 */
function navFor(roleCode: string, has: (p: string) => boolean): NavItem[] {
  switch (roleCode) {
    case 'admin':
      // 管理员默认能用问答（系统管理员角色自带内部、公开资料问答，在「角色与功能权限」里可以去掉）；开着问答等功能时，
      // 这里跟着出入口。资料夹、价格库后台里已有，不重复摆。
      return [{ to: '/admin', label: '管理后台', icon: 'settings' },
        ...navFor('', has).filter((i) => i.to !== '/files' && i.to !== '/prices')
          .map((i) => (i.to === '/chat' ? { ...i, label: '问答', icon: 'chat' } : i))];
    case 'hq_reviewer':
      return [{ to: '/review', label: '审核台', icon: 'shield' }, { to: '/chat', label: '共享库问答', icon: 'chat' },
        ...(has(Perm.CorpusUpload) ? [{ to: '/files', label: '资料夹', icon: 'folderOpen' }] : [])];
    default: {
      const items: NavItem[] = [];
      if (has(Perm.QaInternal) || has(Perm.QaPublic) || has(Perm.CaseRead)) items.push({ to: '/chat', label: '首页', icon: 'home' });
      if (has(Perm.ProjectSearch)) items.push({ to: '/projects', label: '历史项目', icon: 'folder' });
      if (has(Perm.Generate)) items.push({ to: '/generate', label: '我的文档', icon: 'file' });
      if (has(Perm.CaseRead)) items.push({ to: '/cases', label: '故障案例', icon: 'wrench' });
      if (has(Perm.TicketHandle)) items.push({ to: '/tickets', label: '报修工单', icon: 'ticket' });
      if (has(Perm.CorpusUpload)) items.push({ to: '/files', label: '资料夹', icon: 'folderOpen' });
      if (has(Perm.PriceView) || has(Perm.PriceManage)) items.push({ to: '/prices', label: '价格库', icon: 'ticket' });
      return items;
    }
  }
}

/** 侧栏里留给当前页面的一块地方：对话页把「最近的对话」放进来（经 portal），
 * 对话的状态仍归对话页自己管，外框只出位置。 */
export const SideSlotCtx = createContext<HTMLElement | null>(null);

const COLLAPSE_KEY = 'htlab.side.min';
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export default function Shell() {
  const { profile, logout } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [min, setMin] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, min ? '1' : '0'); } catch { /* 存不了就只在本页生效 */ }
  }, [min]);
  // ⌘K（Windows 上 Ctrl+K）：新建对话
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        nav('/chat', { state: { fresh: Date.now() } });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav]);
  // 部门主管多一个「审批」（谁是主管由组织架构决定，不是角色），带待办数；主管也能进管理后台看本部门
  const canUpload = !!profile?.permissions.includes(Perm.CorpusUpload) && profile?.roleCode !== 'admin';
  const isEmployee = !!profile && !profile.permissions.includes(Perm.CustomerSelf);
  const approvals = useQuery({
    queryKey: ['approvals-summary'], enabled: isEmployee, refetchInterval: 60_000, retry: false,
    queryFn: () => get<ApprovalSummary>('/api/approvals/summary'),
  });
  // 侧栏「对话 N」的条数（和对话页同一个缓存）
  const canQa = !!profile && (profile.permissions.includes(Perm.QaInternal) || profile.permissions.includes(Perm.QaPublic) || profile.permissions.includes(Perm.CaseRead));
  const chatCount = useQuery({ queryKey: ['qa-sessions'], enabled: canQa, queryFn: () => get<{ id: string }[]>('/api/qa-sessions') }).data?.length;
  if (!profile) return null;
  const has = (p: string) => profile.permissions.includes(p);
  const isHead = !!approvals.data?.isHead;
  const items = navFor(profile.roleCode, has);
  if (canUpload && approvals.data?.isApprover)
    items.push({ to: '/approvals', label: '审批', icon: 'shield', badge: approvals.data.files + approvals.data.customers });
  // 管理后台按权限给，不只认「系统管理员」：有管理类权限或是部门主管就有入口（系统管理员、总部审核人有自己的入口）
  if (!['admin', 'hq_reviewer'].includes(profile.roleCode) && canEnterAdmin(has, isHead))
    items.push({ to: '/admin', label: '管理后台', icon: 'settings' });
  const canChat = items.some((i) => i.to === '/chat');
  const adminNav = adminNavFor(has, isHead);
  // 侧栏底部的功能入口（历史项目、我的文档、故障案例……）；「首页」就是新建对话，不再单列
  const tools = items.filter((i) => i.to !== '/chat');
  // 在管理后台里：侧栏直接换成后台的分组菜单
  const inAdmin = location.pathname === '/admin' || location.pathname.startsWith('/admin/');

  // 只开资料夹：没有侧栏和聊天，顶上一条（标志、管理后台入口、名字、退出），下面就是资料夹。
  // 主管在资料夹里审，不另给后台入口；有后台管理权限的（资料管理员等）留「管理后台」。
  if (profile.driveOnly && !inAdmin) {
    if (location.pathname !== '/files' && !location.pathname.startsWith('/profile')) return <Navigate to="/files" replace />;
    return (
      <div className="dshell">
        <header className="dshell-top">
          <NavLink to="/files" className="dshell-brand" aria-label="资料夹"><BrandLockup size={24} sub="资料夹" /></NavLink>
          <span className="dshell-r">
            {ADMIN_PERMS.some(has) && <NavLink to="/admin" className="dshell-a"><Icon name="settings" size={15} />管理后台</NavLink>}
            <NavLink to="/profile" className="dshell-me" title="个人中心">
              <span className="dshell-ava" aria-hidden="true">{profile.displayName.slice(0, 1)}</span>
              <span className="dshell-me-t"><b>{profile.displayName}</b><small>{profile.roleName}</small></span>
            </NavLink>
            <button type="button" className="dshell-a" onClick={() => { void logout().then(() => nav('/login')); }}><Icon name="logout" size={15} />退出</button>
          </span>
        </header>
        <main className="dshell-main">
          <SideSlotCtx.Provider value={null}>
            <Outlet />
          </SideSlotCtx.Provider>
        </main>
      </div>
    );
  }

  return (
    <div className="shell">
      <aside className={'side' + (min ? ' min' : '') + (inAdmin ? ' admin' : '')} aria-label="侧栏">
        <div className="side-top">
          {min ? <LogoMark size={24} /> : <BrandLockup size={24} />}
          <button className="side-icon side-collapse" aria-label={min ? '展开侧栏' : '收起侧栏'} title={min ? '展开侧栏' : '收起侧栏'}
            onClick={() => setMin((v) => !v)}>
            <Icon name="panel" size={18} />
          </button>
        </div>

        {canChat && !inAdmin && !min && (
          <div className="side-head">对话{chatCount ? <span>{chatCount}</span> : null}</div>
        )}
        {canChat && (
          <button className="side-new" title="新建对话"
            onClick={() => nav('/chat', { state: { fresh: Date.now() } })}>
            <Icon name="edit" size={16} />
            {!min && <span className="side-label">新建对话</span>}
            {!min && <kbd className="side-kbd">{isMac ? '⌘' : 'Ctrl'} K</kbd>}
          </button>
        )}

        {inAdmin && (
          <nav className="side-nav" aria-label="后台菜单">
            {adminNav.map((g) => (
              <Fragment key={g.label || 'home'}>
                {!min && g.label && <div className="side-grp side-label">{g.label}</div>}
                {g.items.map((it) => (
                  <NavLink key={it.to} to={it.to} end={it.end} title={it.name}
                    className={({ isActive }) => 'side-link' + (isActive ? ' on' : '')}>
                    <Icon name={it.icon} />
                    {!min && <span className="side-label">{it.name}</span>}
                  </NavLink>
                ))}
              </Fragment>
            ))}
          </nav>
        )}

        <div className="side-slot" ref={setSlot} />

        {!inAdmin && tools.length > 0 && (
          <nav className="side-nav side-foot" aria-label="功能">
            {tools.map((i) => (
              <NavLink key={i.to} to={i.to} title={i.label}
                className={({ isActive }) => 'side-link' + (isActive ? ' on' : '')}>
                <Icon name={i.icon} size={16} />
                {!min && <span className="side-label">{i.label}</span>}
                {!min && !!i.badge && <span className="side-badge">{i.badge}</span>}
              </NavLink>
            ))}
          </nav>
        )}

        <div className="side-me">
          <button className="side-me-btn" aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}>
            <div className="side-ava" aria-hidden="true">{profile.displayName.slice(0, 1)}</div>
            <div className="side-me-txt" style={{ minWidth: 0 }}>
              <div className="side-me-n">{profile.displayName}</div>
              <div className="side-me-r">{profile.roleName}{profile.companyName ? ` · ${profile.companyName}` : ''}</div>
            </div>
          </button>
          {menuOpen && (
            <div className="side-menu" role="menu" onMouseLeave={() => setMenuOpen(false)}>
              <div className="side-cls">
                可访问密级 {profile.classifications.map((c) => <ClsBadge key={c} cls={c} />)}
              </div>
              <button className="item" role="menuitem"
                onClick={() => { setMenuOpen(false); nav('/profile'); }}>个人中心</button>
              <button className="item" role="menuitem"
                onClick={() => { void logout().then(() => nav('/login')); }}>退出登录</button>
            </div>
          )}
        </div>
      </aside>

      <main className="shell-main">
        <SideSlotCtx.Provider value={slot}>
          <Outlet />
        </SideSlotCtx.Provider>
      </main>
    </div>
  );
}
