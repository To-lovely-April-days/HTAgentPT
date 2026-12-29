import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './styles/fonts.css'
import './styles/global.css'
import './styles/preview.css'
import './styles/home.css'
import './styles/admin-home.css'
import './styles/kit.css'
import './styles/guide.css'
import './styles/front.css'
import { AuthProvider, useAuth } from './lib/auth'
import { Spinner } from './components/Common'
import { ClientUpdateNotice } from './components/ClientUpdate'
import LoginPage from './pages/Login'
import RegisterPage from './pages/Register'
import DriveShell from './DriveShell'
import ChangePasswordPage from './pages/ChangePassword'
import Shell from './Shell'
import ChatPage from './pages/chat/ChatPage'
import QaPage from './pages/qa/QaPage'
import ProjectDetailPage from './pages/projects/ProjectDetailPage'
import GeneratePage from './pages/generate/GeneratePage'
import ContractPage from './pages/generate/ContractPage'
import TicketsPage from './pages/tickets/TicketsPage'
import TranslatePage from './pages/translate/TranslatePage'
import CasesPage from './pages/cases/CasesPage'
import CaseDetailPage from './pages/cases/CaseDetailPage'
import CaseEntryPage from './pages/cases/CaseEntryPage'
import AdminLayout, { AdminHome, ADMIN_PERMS } from './pages/admin/AdminLayout'
import CorpusPage from './pages/admin/CorpusPage'
import DocPreviewPage from './pages/admin/DocPreviewPage'
import KbsPage from './pages/admin/KbsPage'
import MetaPage from './pages/admin/MetaPage'
import QualityPage from './pages/admin/quality/QualityPage'
import EvolvePage, { EvolveItemPage } from './pages/admin/evolve/EvolvePage'
import SkillsPage from './pages/admin/skills/SkillsPage'
import SkillStorePage from './pages/front/SkillStore'
import AcademicPage from './pages/front/Academic'
import HazardDataPage from './pages/admin/HazardDataPage'
import PptTemplatesPage from './pages/admin/PptTemplatesPage'
import TemplatesAdminPage from './pages/admin/TemplatesAdminPage'
import UsersPage from './pages/admin/UsersPage'
import SettingsPage from './pages/admin/SettingsPage'
import StatsPage from './pages/admin/StatsPage'
import PricesPage from './pages/prices/PricesPage'
import AgentsPage from './pages/front/Agents'
import LeadsPage from './pages/front/Leads'
import PcPage from './pages/pc/PcPage'
import ReviewPage from './pages/review/ReviewPage'
import FilesPage from './pages/files/FilesPage'
import ProjectLibPage from './pages/front/ProjectLib'
import ApprovalsPage from './pages/approvals/ApprovalsPage'
import ProfilePage from './pages/profile/ProfilePage'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 30_000 },
  },
})

function Guarded({ children, loginPath = '/login' }: { children: React.ReactNode; loginPath?: string }) {
  const { profile, booting } = useAuth()
  if (booting) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
        <Spinner text="正在进入工作台…" />
      </div>
    )
  }
  if (!profile) return <Navigate to={loginPath} replace />
  // 默认口令、被重置过：先改口令，改完才进得去
  if (profile.mustChangePassword) return <ChangePasswordPage drive={loginPath.startsWith('/drive')} />
  return <>{children}</>
}

/** 各角色的落地页：管理员进后台首页（决策 3），总部审核人进审核台，其余进问答。 */
function HomeRedirect() {
  const { profile } = useAuth()
  // 只开资料夹：员工一进来就是资料夹
  if (profile?.driveOnly) return <Navigate to="/drive" replace />
  const has = (p: string) => !!profile?.permissions.includes(p)
  // 只管后台、不用问答的人（比如只看统计的管理层）直接进后台
  const chatless = !has('qa.internal') && !has('qa.public') && !has('case.read') && ADMIN_PERMS.some(has)
  const to = profile?.roleCode === 'admin' || chatless ? '/admin' : profile?.roleCode === 'hq_reviewer' ? '/review' : '/chat'
  return <Navigate to={to} replace />
}

/** RTQEN 桌面客户端的菜单里点「本地同步…」：客户端往页面里发一个 rtqen-open-sync 事件，这里把人带到资料夹的「本地同步」那一页。
 * window.__rtqenSyncInPage 是告诉客户端「这个版本的网页里有这一页」；没有这个记号（公司服务器还没更新）客户端照旧弹它自己的小窗口。 */
function RtqenBridge() {
  const nav = useNavigate()
  const { profile } = useAuth()
  React.useEffect(() => {
    if (!profile) return
    const w = window as unknown as { __rtqenSyncInPage?: boolean }
    w.__rtqenSyncInPage = true
    const open = () => {
      try { sessionStorage.setItem('rtqen.openSync', '1') } catch { /* 存不了：资料夹那一页已经开着的话，下面的事件也够了 */ }
      nav(profile.driveOnly ? '/drive' : '/files')
      window.dispatchEvent(new Event('rtqen-sync-show'))
    }
    window.addEventListener('rtqen-open-sync', open)
    return () => { w.__rtqenSyncInPage = false; window.removeEventListener('rtqen-open-sync', open) }
  }, [nav, profile])
  return null
}

function App() {
  return (
    <>
    <RtqenBridge />
    <ClientUpdateNotice />
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      {/* 资料夹的独立入口：员工用这个链接，登录、注册、资料夹都在 /drive 下 */}
      <Route path="/drive/login" element={<LoginPage drive />} />
      <Route path="/drive/register" element={<RegisterPage drive />} />
      {/* 电脑助手的小窗口：没有左边栏，整页就是它（桌面端把窗口收成右下角一小块） */}
      <Route path="/pc" element={<Guarded><PcPage /></Guarded>} />
      <Route path="/drive" element={<Guarded loginPath="/drive/login"><DriveShell /></Guarded>}>
        <Route index element={<FilesPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<Navigate to="/drive" replace />} />
      </Route>
      <Route
        path="/"
        element={
          <Guarded>
            <Shell />
          </Guarded>
        }
      >
        <Route index element={<HomeRedirect />} />
        <Route path="chat" element={<ChatPage />} />
        <Route path="qa" element={<QaPage />} />
        <Route path="projects/:projectNo" element={<ProjectDetailPage />} />
        <Route path="generate" element={<GeneratePage />} />
        <Route path="contract" element={<ContractPage />} />
        <Route path="translate" element={<TranslatePage />} />
        <Route path="cases" element={<CasesPage />} />
        <Route path="cases/new" element={<CaseEntryPage />} />
        <Route path="cases/:caseId" element={<CaseDetailPage />} />
        <Route path="cases/:caseId/edit" element={<CaseEntryPage />} />
        <Route path="tickets" element={<TicketsPage />} />
        <Route path="review" element={<ReviewPage />} />
        <Route path="files" element={<FilesPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="prices" element={<PricesPage />} />
        <Route path="discover" element={<AcademicPage />} />
        <Route path="skill-store" element={<SkillStorePage />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="leads" element={<LeadsPage />} />
        <Route path="project-lib" element={<ProjectLibPage />} />
        <Route path="admin" element={<AdminLayout />}>
          <Route index element={<AdminHome />} />
          <Route path="corpus" element={<CorpusPage />} />
          <Route path="corpus/:docId/preview" element={<DocPreviewPage />} />
          <Route path="kbs" element={<KbsPage />} />
          <Route path="prices" element={<PricesPage />} />
          <Route path="meta" element={<MetaPage />} />
          <Route path="quality" element={<QualityPage />} />
          <Route path="evolve" element={<EvolvePage />} />
          <Route path="evolve/:id" element={<EvolveItemPage />} />
          <Route path="templates" element={<TemplatesAdminPage />} />
          <Route path="skills" element={<SkillsPage />} />
          <Route path="hazard-data" element={<HazardDataPage />} />
          <Route path="ppt-templates" element={<PptTemplatesPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="audit" element={<StatsPage />} />
        </Route>
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<HomeRedirect />} />
      </Route>
    </Routes>
    </>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
)
