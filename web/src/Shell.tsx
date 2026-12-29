import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { createContext, Fragment, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from './lib/api';
import type { ApprovalSummary, LitTaskRow } from './lib/types';
import { adminNavFor, canEnterAdmin } from './pages/admin/AdminLayout';
import { useAuth } from './lib/auth';
import { ClsBadge } from './components/Common';
import { BrandLockup, BrandLogo } from './components/BrandLogo';
import { Icon } from './components/Icons';
import { Splash } from './components/Splash';
import { Perm } from './lib/types';
import { GuideHost, HelpButton } from './components/guide/Guide';
import type { GuidePaths } from './components/guide/Guide';
import type { Group } from './components/guide/steps';
import { MenuTourHost, TOUR_TEXT } from './components/guide/MenuTour';
import { guide } from './components/guide/guideStore';
import { TaskList } from './components/TaskList';
import type { TourStep } from './components/guide/MenuTour';

const GUIDE_PATHS: GuidePaths = { drive: '/files', approvals: '/approvals' };

interface NavItem { to: string; label: string; icon: string; badge?: number; }

/** 前台侧栏照设计稿的三项（学术发现、技能库、智能体），谁都有；资料夹按权限另加。 */
const FRONT_NAV: NavItem[] = [
  { to: '/discover', label: '学术发现', icon: 'search' },
  { to: '/skill-store', label: '技能库', icon: 'book' },
  { to: '/agents', label: '智能体', icon: 'bolt' },
];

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
  // 自己的头像（从钉钉同步来的）取不到时，退回默认头像
  const [avaBad, setAvaBad] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [min, setMin] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, min ? '1' : '0'); } catch { /* 存不了就只在本页生效 */ }
  }, [min]);
  // ⌘K（Windows 上 Ctrl+K）：新建对话；⌘B：收起 / 展开侧栏
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'k') {
        e.preventDefault();
        nav('/chat', { state: { fresh: Date.now() } });
      } else if (k === 'b') {
        e.preventDefault();
        setMin((v) => !v);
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
  // 后台菜单后面的待办数、顶栏的模型状态（和各页同一个缓存；只在后台里取，按权限取）
  const inAdminPath = location.pathname === '/admin' || location.pathname.startsWith('/admin/');
  const perm = (p: string) => inAdminPath && !!profile?.permissions.includes(p);
  const reviewCount = useQuery({ queryKey: ['docs-review-count'], enabled: perm(Perm.CorpusManage), refetchInterval: 60_000, queryFn: () => get<{ pending: number }>('/api/documents/review/count') });
  const qOpen = useQuery({ queryKey: ['quality-summary', 7], enabled: perm(Perm.CorpusManage), queryFn: () => get<{ open: number }>('/api/quality/summary?days=7') });
  const signups = useQuery({ queryKey: ['signups', false], enabled: perm(Perm.UserManage), refetchInterval: 60_000, queryFn: () => get<unknown[]>('/api/signups') });
  const tickets = useQuery({ queryKey: ['tickets'], enabled: perm(Perm.TicketHandle), queryFn: () => get<{ status: string }[]>('/api/tickets') });
  const evolve = useQuery({ queryKey: ['evolve-overview', 30], enabled: perm(Perm.CorpusManage), refetchInterval: 60_000, queryFn: () => get<{ loop: { pending: number } }>('/api/evolve/overview?days=30') });
  const model = useQuery({ queryKey: ['ops-model'], enabled: perm(Perm.SystemConfig), refetchInterval: 60_000, queryFn: () => get<{ mode: string; online: boolean; name: string }>('/api/ops/model-status') });
  if (!profile) return null;
  const has = (p: string) => profile.permissions.includes(p);
  const menuBadge: Record<string, number> = {
    '/admin/corpus': reviewCount.data?.pending ?? 0,
    '/admin/quality': qOpen.data?.open ?? 0,
    '/admin/evolve': evolve.data?.loop.pending ?? 0,
    '/admin/users': signups.data?.length ?? 0,
    '/tickets': (tickets.data ?? []).filter((t) => t.status !== 'Resolved' && t.status !== 'Closed').length,
  };
  const m = model.data;
  const isHead = !!approvals.data?.isHead;
  const items = navFor(profile.roleCode, has);
  if (canUpload && approvals.data?.isApprover)
    items.push({ to: '/approvals', label: '审批', icon: 'shield', badge: approvals.data.files + approvals.data.customers });
  // 管理后台按权限给，不只认「系统管理员」：有管理类权限或是部门主管就有入口（系统管理员、总部审核人有自己的入口）
  if (!['admin', 'hq_reviewer'].includes(profile.roleCode) && canEnterAdmin(has, isHead))
    items.push({ to: '/admin', label: '管理后台', icon: 'settings' });
  const canChat = items.some((i) => i.to === '/chat');
  // 商机线索：内部员工才有（客户账号没有）
  const canLeads = has(Perm.QaInternal);
  const adminNav = adminNavFor(has, isHead);
  // 在管理后台里：左栏换成后台的分组菜单，顶栏写「管理后台」
  const inAdmin = location.pathname === '/admin' || location.pathname.startsWith('/admin/');
  // 左栏只在对话页（放对话列表）和后台（放菜单）出现；别的页面只有顶栏
  const onChat = location.pathname === '/chat';
  const hasSide = inAdmin || (onChat && canChat);
  // 顶栏的入口：前台各功能按固定顺序排，名字取短的；「管理后台」放右边
  const topNav = items.filter((i) => i.to !== '/admin')
    .map((i) => ({ ...i, label: TOP_LABEL[i.to] ?? i.label }))
    .sort((a, b) => order(a.to) - order(b.to));
  const canAdmin = items.some((i) => i.to === '/admin');

  // 使用教程只讲资料夹：能上传才有；主管、审核人多一章「审核」。已经在资料夹里就跳过「从顶部菜单进来」那一步
  const guideGroups: Group[] = canUpload
    ? ['enter', 'drive', ...(isHead || approvals.data?.isApprover ? ['review'] as Group[] : [])]
    : [];
  const p = location.pathname;
  const guideHere: Group = p.startsWith('/files') ? 'drive' : p.startsWith('/approvals') ? 'review' : 'enter';

  // 菜单指引：顶栏从左到右每一项一步，再加管理后台和 ? 教程；第一次进首页（审批那项定下来之后）自动开
  const tourSteps: TourStep[] = inAdmin ? [] : [
    { sel: '.fs-new', title: '新建任务', text: TOUR_TEXT['/chat'] },
    { sel: '.fs-nav a[href="/files"]', title: '资料夹', text: TOUR_TEXT['/files'] },
    { sel: '.fs-me-btn', title: '更多入口', text: '我的文档、故障案例、报修工单、价格库、审批、管理后台，还有使用教程，都在点开自己名字后的菜单里。' },
  ];
  const tourReady = !inAdmin && location.pathname === (topNav[0]?.to ?? '/chat') && !(isEmployee && approvals.isLoading);

  // 只开资料夹：员工打开主界面也转到资料夹的独立入口（/drive）；后台照常进
  if (profile.driveOnly && !inAdmin) return <Navigate to="/drive" replace />;

  // 前台（客户设计稿「首页-为你推荐」）：没有顶栏，左边 220 宽的浅蓝侧栏，从上到下——
  // RTQEN 标志、找任务、收起；新建任务；学术发现 / 技能库 / 智能体 / 项目库 / 资料夹 / 创建新项目；一条细线；任务；语言；自己。
  // 稿里没有的老入口（我的文档、故障案例、报修工单、价格库、审批、管理后台）收在左下角自己名字的菜单里。
  if (!inAdmin) {
    const inMenu = items.filter((i) => i.to !== '/chat' && i.to !== '/files').sort((a, b) => order(a.to) - order(b.to));
    const canFiles = items.some((i) => i.to === '/files');
    const menuBadges = inMenu.reduce((n, i) => n + (i.badge ?? 0), 0);
    const go = (to: string, state?: object) => { setMenuOpen(false); nav(to, state ? { state } : undefined); };
    return (
      <div className={'shell front' + (min ? ' fs-min' : '')}>
        <Splash sub="企业智能协作平台" />
        <GuideHost groups={guideGroups} here={guideHere} paths={GUIDE_PATHS} tour={tourSteps.length > 0} />
        <MenuTourHost uid={profile.id} steps={tourSteps} ready={tourReady} />
        <aside className="fs" aria-label="导航">
          <div className="fs-top">
            {!min && <NavLink to="/chat" className="fs-logo" aria-label="首页"><BrandLogo size={18} /></NavLink>}
            {!min && canChat && (
              <button type="button" className="fs-ic" title="找任务" aria-label="找任务"
                onClick={() => nav('/chat', { state: { search: Date.now() } })}><Icon name="search" size={18} stroke={1.7} /></button>
            )}
            <button type="button" className="fs-ic" aria-label={min ? '展开左栏' : '收起左栏'} title={(min ? '展开左栏' : '收起左栏') + (isMac ? ' ⌘B' : ' Ctrl+B')}
              onClick={() => setMin((v) => !v)}><Icon name="panel" size={18} stroke={1.7} /></button>
          </div>
          {canChat && (
            <button type="button" className="fs-new" title={'新建任务 ' + (isMac ? '⌘K' : 'Ctrl+K')}
              onClick={() => nav('/chat', { state: { fresh: Date.now() } })}>
              <Icon name="edit" size={19} stroke={1.6} />{!min && <span>新建任务</span>}
            </button>
          )}
          <nav className="fs-nav" aria-label="功能">
            {FRONT_NAV.map((i) => (
              <NavLink key={i.to} to={i.to} title={i.label} className={({ isActive }) => 'fs-item' + (isActive ? ' on' : '')}>
                <Icon name={i.icon} size={20} stroke={1.5} />{!min && <span>{i.label}</span>}
              </NavLink>
            ))}
            {canChat && (
              <NavLink to="/project-lib" title="项目库" className={({ isActive }) => 'fs-item' + (isActive ? ' on' : '')}>
                <Icon name="folderClosed" size={20} stroke={1.5} />{!min && <span>项目库</span>}
              </NavLink>
            )}
            {canLeads && (
              <NavLink to="/leads" title="商机线索" className={({ isActive }) => 'fs-item' + (isActive ? ' on' : '')}>
                <Icon name="target" size={20} stroke={1.5} />{!min && <span>商机线索</span>}
              </NavLink>
            )}
            {canFiles && (
              <NavLink to="/files" title="资料夹" className={({ isActive }) => 'fs-item' + (isActive ? ' on' : '')}>
                <Icon name="folderClosed" size={20} stroke={1.5} />{!min && <span>资料夹</span>}
              </NavLink>
            )}
            {canChat && (
              <button type="button" className="fs-item" title="创建新项目" onClick={() => nav('/chat', { state: { newProject: Date.now() } })}>
                <Icon name="circlePlus" size={20} stroke={1.3} />{!min && <span>创建新项目</span>}
              </button>
            )}
          </nav>
          <div className="fs-line" />
          {/* 任务：对话页把自己的列表放进来（经 portal，点了就地打开）；别的页面这里直接列，点了回对话页打开 */}
          <div className="fs-tasks">
            {onChat && canChat ? <div className="side-slot" ref={setSlot} />
              : canChat && !min ? <TaskList onOpen={(id) => nav('/chat', { state: { open: id } })} onOpenProject={(id) => nav('/chat', { state: { project: id } })} /> : null}
          </div>
          <div className="fs-foot">
            {!min && canChat && <LitNotice />}
            <span className="fs-lang-w">
              <button type="button" className="fs-lang" title="界面语言" aria-haspopup="menu" aria-expanded={langOpen} onClick={() => setLangOpen((v) => !v)}>
                <Icon name="globe" size={24} stroke={1.3} />{!min && <span>简体中文CN</span>}
              </button>
              {langOpen && (
                <div className="side-menu fs-menu fs-lang-menu" role="menu" onMouseLeave={() => setLangOpen(false)}>
                  <button className="item on" role="menuitemradio" aria-checked="true" onClick={() => setLangOpen(false)}>简体中文<Icon name="check" size={14} /></button>
                  <button className="item" role="menuitemradio" aria-checked="false" disabled title="英文界面还在做">English<em>还在做</em></button>
                </div>
              )}
            </span>
            <span className="app-me fs-me">
              <button type="button" className="fs-me-btn" aria-haspopup="menu" aria-expanded={menuOpen} title={profile.displayName}
                onClick={() => setMenuOpen((v) => !v)}>
                {profile.avatar && !avaBad
                  ? <img className="fs-ava real" src={profile.avatar} alt="" width={34} height={34} onError={() => setAvaBad(true)} />
                  : <img className="fs-ava" src="/front/avatar.png" alt="" width={34} height={37} />}
                {!min && <span className="fs-me-n">{profile.displayName}</span>}
                {!min && !!menuBadges && <em className="fs-dot" aria-label={`${menuBadges} 件待办`} />}
                {!min && <Icon name="arrowRight" size={16} stroke={1.8} className="fs-me-go" />}
              </button>
              {menuOpen && (
                <div className="side-menu fs-menu" role="menu" onMouseLeave={() => setMenuOpen(false)}>
                  <div className="side-cls">
                    {profile.roleName}{profile.companyName ? ` · ${profile.companyName}` : ''}<br />
                    可访问密级 {profile.classifications.map((c) => <ClsBadge key={c} cls={c} />)}
                  </div>
                  {inMenu.map((i) => (
                    <button key={i.to} className={'item' + (i.to === '/admin' ? ' fs-admin' : '')} role="menuitem" onClick={() => go(i.to)}>
                      <Icon name={i.icon} size={15} />{TOP_LABEL[i.to] ?? i.label}{!!i.badge && <em className="fs-n">{i.badge}</em>}
                    </button>
                  ))}
                  {inMenu.length > 0 && <div className="fs-sep" />}
                  <button className="item" role="menuitem" onClick={() => go('/profile')}><Icon name="user" size={15} />个人中心</button>
                  {guideGroups.length > 0 && <button className="item" role="menuitem" onClick={() => { setMenuOpen(false); guide.open(); }}><Icon name="help" size={15} />使用教程</button>}
                  <button className="item" role="menuitem" onClick={() => { void logout().then(() => nav('/login')); }}><Icon name="logout" size={15} />退出登录</button>
                </div>
              )}
            </span>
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

  return (
    <div className={'shell' + (inAdmin ? ' admin' : '') + (hasSide ? '' : ' noside')}>
      <Splash sub="企业智能协作平台" />
      <GuideHost groups={guideGroups} here={guideHere} paths={GUIDE_PATHS} tour={tourSteps.length > 0} />
      <MenuTourHost uid={profile.id} steps={tourSteps} ready={tourReady} />
      {/* 顶栏（和设计稿一样）：左边标志，中间各功能入口（选中的图标变成靛蓝实心圆、字加粗），右边 ? 教程、管理后台和自己 */}
      <header className="app-top">
        <NavLink to={inAdmin ? '/admin' : (topNav[0]?.to ?? '/chat')} end className="app-brand" aria-label={inAdmin ? '后台首页' : '首页'}>
          <BrandLockup size={20} sub={inAdmin ? '管理后台' : undefined} />
        </NavLink>
        {!inAdmin && (
          <nav className="app-nav" aria-label="功能">
            {topNav.map((i) => (
              <NavLink key={i.to} to={i.to} title={i.label} className={({ isActive }) => 'app-nv' + (isActive ? ' on' : '')}>
                <span className="app-nv-i"><Icon name={i.icon} size={14} /></span>
                <span className="app-nv-t">{i.label}</span>
                {!!i.badge && <em className="app-nv-b">{i.badge}</em>}
              </NavLink>
            ))}
          </nav>
        )}
        <span className="app-top-r">
          {!inAdmin && canChat && <LitNotice />}
          {inAdmin && m && (
            <span className={'app-status' + (m.online ? '' : ' bad')} title={m.name}>
              <i />{m.mode === 'stub' ? '演示应答' : m.online ? '对话模型在线' : '对话模型不在线'}
            </span>
          )}
          {guideGroups.length > 0 && <HelpButton noFirst={tourSteps.length > 0} />}
          {inAdmin
            ? (canChat || profile.driveOnly) && (
              <NavLink to={canChat ? '/chat' : '/drive'} className="app-top-a"><Icon name="back" size={15} /><span>{canChat ? '回到对话' : '回到资料夹'}</span></NavLink>
            )
            : canAdmin && <NavLink to="/admin" className="app-top-a"><Icon name="settings" size={15} /><span>管理后台</span></NavLink>}
          <span className="app-me">
            <button type="button" className="app-me-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <span className="side-ava" aria-hidden="true">{profile.displayName.slice(0, 1)}</span>
              <span className="app-me-t"><b>{profile.displayName}</b><small>{profile.roleName}{profile.companyName ? ` · ${profile.companyName}` : ''}</small></span>
            </button>
            {menuOpen && (
              <div className="side-menu app-menu" role="menu" onMouseLeave={() => setMenuOpen(false)}>
                <div className="side-cls">
                  可访问密级 {profile.classifications.map((c) => <ClsBadge key={c} cls={c} />)}
                </div>
                <button className="item" role="menuitem"
                  onClick={() => { setMenuOpen(false); nav('/profile'); }}>个人中心</button>
                <button className="item" role="menuitem"
                  onClick={() => { void logout().then(() => nav('/login')); }}>退出登录</button>
              </div>
            )}
          </span>
        </span>
      </header>

      {hasSide && (
        <aside className={'side' + (min ? ' min' : '') + (inAdmin ? ' admin' : '')} aria-label={inAdmin ? '后台菜单' : '对话'}>
          <div className="side-top">
            {!inAdmin && (
              <button className="side-new" title={'新建对话 ' + (isMac ? '⌘K' : 'Ctrl+K')}
                onClick={() => nav('/chat', { state: { fresh: Date.now() } })}>
                <Icon name="edit" size={16} />
                {!min && <span className="side-label">新建对话</span>}
                {!min && <kbd className="side-kbd">{isMac ? '⌘' : 'Ctrl'} K</kbd>}
              </button>
            )}
            <button className="side-icon side-collapse" aria-label={min ? '展开左栏' : '收起左栏'} title={(min ? '展开左栏' : '收起左栏') + (isMac ? ' ⌘B' : ' Ctrl+B')}
              onClick={() => setMin((v) => !v)}>
              <Icon name="panel" size={18} />
            </button>
          </div>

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
                      {!min && (menuBadge[it.to] ?? 0) > 0 && <em className="side-n m">{menuBadge[it.to]}</em>}
                    </NavLink>
                  ))}
                </Fragment>
              ))}
            </nav>
          )}

          {/* 对话页把「找对话、技能、项目、最近的对话」放进来（经 portal） */}
          <div className="side-slot" ref={setSlot} />
        </aside>
      )}

      <main className="shell-main">
        <SideSlotCtx.Provider value={slot}>
          <Outlet />
        </SideSlotCtx.Provider>
      </main>
    </div>
  );
}

/** 顶栏上的短名字。 */
const TOP_LABEL: Record<string, string> = {
  '/chat': '对话', '/files': '资料夹', '/cases': '案例', '/prices': '价格',
  '/generate': '文档', '/tickets': '工单', '/approvals': '审批', '/review': '审核台',
};
const TOP_ORDER = ['/review', '/chat', '/files', '/cases', '/prices', '/generate', '/tickets', '/approvals'];
const order = (to: string) => { const i = TOP_ORDER.indexOf(to); return i < 0 ? 99 : i; };

/** 顶栏的文献任务提醒：有在跑的写「文献任务在跑」；做完了（最近 1 小时、还没点开看过）写「文献任务做完了」，点了打开那条对话。 */
function LitNotice() {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['lit-tasks', 'active'], refetchInterval: 20_000, retry: false, queryFn: () => get<LitTaskRow[]>('/api/lit-tasks?active=true') });
  const [seen, setSeen] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('htlab.lit.seen') ?? '[]') as string[]; } catch { return []; }
  });
  const rows = q.data ?? [];
  const running = rows.filter((t) => t.status === 'Queued' || t.status === 'Running' || t.status === 'Stopping');
  const done = rows.filter((t) => t.status === 'Done' && !seen.includes(t.id));
  if (running.length === 0 && done.length === 0) return null;
  const open = (t: LitTaskRow) => {
    if (t.status === 'Done') {
      const next = [...seen, t.id].slice(-50);
      setSeen(next);
      try { localStorage.setItem('htlab.lit.seen', JSON.stringify(next)); } catch { /* 存不了就只在本页生效 */ }
    }
    nav('/chat', { state: { open: t.sessionId } });
  };
  return done.length > 0
    ? <button type="button" className="app-lit done" title={done[0].title} onClick={() => open(done[0])}><i />文献任务做完了{done.length > 1 ? ` · ${done.length} 个` : ''}</button>
    : <button type="button" className="app-lit" title={running[0].title} onClick={() => open(running[0])}><span className="comet sm" aria-hidden="true" />文献任务在跑{running.length > 1 ? ` · ${running.length} 个` : ''}</button>;
}
