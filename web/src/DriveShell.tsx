// 资料夹的独立入口（/drive）：没有侧栏和聊天，顶上一条（标志、管理后台入口、名字、退出），下面就是资料夹。
// 员工就用这个链接；主管也在这里审资料和注册。有后台管理权限的（资料管理员等）顶上留「管理后台」。
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { ADMIN_PERMS } from './pages/admin/AdminLayout';
import { BrandLockup } from './components/BrandLogo';
import { Icon } from './components/Icons';
import { Splash } from './components/Splash';
import { Perm } from './lib/types';
import { SideSlotCtx } from './Shell';
import './styles/drive.css';
import { GuideHost, HelpButton } from './components/guide/Guide';
import type { GuidePaths } from './components/guide/Guide';
import type { Group } from './components/guide/steps';

// 独立的资料夹入口没有顶部菜单，不讲「从顶部菜单进来」；审核那章主管才用得上，放着也不碍事
const DRIVE_GROUPS: Group[] = ['drive', 'review'];
const DRIVE_PATHS: GuidePaths = { drive: '/drive', approvals: '/drive' };

export default function DriveShell() {
  const { profile, logout } = useAuth();
  const nav = useNavigate();
  if (!profile) return null;
  const has = (p: string) => profile.permissions.includes(p);
  return (
    <div className="dshell">
      <Splash sub="资料夹" />
      <header className="dshell-top">
        <NavLink to="/drive" end className="dshell-brand" aria-label="资料夹"><BrandLockup size={24} sub="资料夹" /></NavLink>
        <span className="dshell-r">
          <HelpButton />
          {ADMIN_PERMS.some(has) && <NavLink to="/admin" className="dshell-a"><Icon name="settings" size={15} />管理后台</NavLink>}
          <NavLink to="/drive/profile" className="dshell-me" title="个人中心">
            <span className="dshell-ava" aria-hidden="true">{profile.displayName.slice(0, 1)}</span>
            <span className="dshell-me-t"><b>{profile.displayName}</b><small>{profile.roleName}</small></span>
          </NavLink>
          <button type="button" className="dshell-a" onClick={() => { void logout().then(() => nav('/drive/login')); }}><Icon name="logout" size={15} />退出</button>
        </span>
      </header>
      <GuideHost groups={DRIVE_GROUPS} here="drive" paths={DRIVE_PATHS} />
      <main className="dshell-main">
        <SideSlotCtx.Provider value={null}>
          {has(Perm.CorpusUpload) ? <Outlet /> : (
            <div className="dv-empty">你的角色不能用资料夹。需要的话请系统管理员在「角色与功能权限」里给你的角色打开「上传资料」。</div>
          )}
        </SideSlotCtx.Provider>
      </main>
    </div>
  );
}
