// 第一次登录（默认口令）或者口令被管理员重置过：先改口令，改完才能用。
import { useState } from 'react';
import { ApiError, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { UserProfile } from '../lib/types';
import { ErrorBox } from '../components/Common';
import { AuthFrame } from './AuthFrame';

const lab: React.CSSProperties = { fontSize: 13, color: 'var(--ink-2)', marginBottom: 6, display: 'block' };
const box: React.CSSProperties = { height: 42, fontSize: 15, borderRadius: 10, width: '100%', boxSizing: 'border-box' };

export default function ChangePassword({ drive }: { drive: boolean }) {
  const { profile, setProfile, logout } = useAuth();
  const [old, setOld] = useState('');
  const [pwd, setPwd] = useState('');
  const [pwd2, setPwd2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pwd !== pwd2) { setError('两次输的新口令不一样'); return; }
    setBusy(true);
    try {
      const p = await post<UserProfile>('/api/auth/change-password', { oldPassword: old, newPassword: pwd });
      if (profile) setProfile({ ...profile, ...p, id: profile.id, mustChangePassword: false });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '网络不可达，请检查连接后重试');
    } finally { setBusy(false); }
  };
  return (
    <AuthFrame driveOnly={drive || !!profile?.driveOnly} title="修改口令" note={`${profile?.displayName ?? ''}，第一次登录请先改掉默认口令`}>
      <form onSubmit={(e) => void submit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <b style={{ fontSize: 17, fontWeight: 600 }}>改口令</b>
        <label><span style={lab}>原口令（默认口令）</span><input className="inp" type="password" style={box} value={old} onChange={(e) => setOld(e.target.value)} autoFocus autoComplete="current-password" /></label>
        <label><span style={lab}>新口令</span><input className="inp" type="password" style={box} value={pwd} onChange={(e) => setPwd(e.target.value)} autoComplete="new-password" />
          <span className="hint" style={{ display: 'block', marginTop: 4 }}>至少 8 位，字母和数字都要有，不要带账号名</span></label>
        <label><span style={lab}>再输一次新口令</span><input className="inp" type="password" style={box} value={pwd2} onChange={(e) => setPwd2(e.target.value)} autoComplete="new-password" /></label>
        {error && <ErrorBox message={error} />}
        <button className="pbtn" type="submit" disabled={busy || !old || !pwd || !pwd2} style={{ width: '100%', height: 42, fontSize: 15, borderRadius: 10 }}>
          {busy ? '提交中…' : '改好了，进入'}
        </button>
        <button type="button" className="gbtn" style={{ height: 36, justifyContent: 'center', borderRadius: 9 }}
          onClick={() => void logout().then(() => { window.location.href = drive ? '/drive/login' : '/login'; })}>先退出</button>
      </form>
    </AuthFrame>
  );
}
