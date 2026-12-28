// 生成教程画面时用的入口：只接上教程讲到的那几页（主界面外框 + 对话首页 + 资料夹），其余的页面不加载。
// 路由守卫、请求的默认设置照 src/main.tsx。
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../src/styles/fonts.css';
import '../../src/styles/global.css';
import '../../src/styles/preview.css';
import '../../src/styles/home.css';
import '../../src/styles/admin-home.css';
import '../../src/styles/kit.css';
import '../../src/styles/guide.css';
import '../../src/styles/front.css';
import { AuthProvider, useAuth } from '../../src/lib/auth';
import Shell from '../../src/Shell';
import ChatPage from '../../src/pages/chat/ChatPage';
import FilesPage from '../../src/pages/files/FilesPage';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 30_000 } } });

function Guarded({ children }: { children: React.ReactNode }) {
  const { profile, booting } = useAuth();
  if (booting || !profile) return null;
  return <>{children}</>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<Guarded><Shell /></Guarded>}>
            <Route index element={<Navigate to="/chat" replace />} />
            <Route path="chat" element={<ChatPage />} />
            <Route path="files" element={<FilesPage />} />
            <Route path="*" element={<Navigate to="/chat" replace />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  </QueryClientProvider>,
);
