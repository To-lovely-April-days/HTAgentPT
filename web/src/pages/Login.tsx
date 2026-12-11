import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';
import { ErrorBox, InfoBox } from '../components/Common';
import type { SignupState } from '../lib/types';
import { AuthFrame, SignupCard, useSignupOptions } from './AuthFrame';
import { GuideHost } from '../components/guide/Guide';
import { guide } from '../components/guide/guideStore';
import type { Group } from '../components/guide/steps';

// 登录页的「看使用教程」：从顶部菜单进资料夹开始讲（还没登录，不能去真界面试）
const LOGIN_GROUPS: Group[] = ['enter', 'drive'];

/** C1 登录。异常态按原因码给对应的话（prototype-c1c4）：
 * 凭据错 / 账号停用 / 未指派角色 / 终端未绑定；被顶下线的一端回到这里时看到明确原因（决策 4）。 */
/** drive：资料夹的独立入口（/drive/login），标志下写「资料夹」，登录后进 /drive。 */
export default function Login({ drive = false }: { drive?: boolean }) {
  const { login, endedReason } = useAuth();
  const nav = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [superseded, setSuperseded] = useState(false);
  const [signup, setSignup] = useState<SignupState | null>(null);
  const opts = useSignupOptions();
  // 普通函数、不当组件用：当组件的话每次输入都会整个重挂，输入框丢焦点
  const frame = (children: React.ReactNode) => (
    <AuthFrame driveOnly={drive || opts.driveOnly} note={opts.signup ? '内部系统，没有账号可以自己注册' : '内部系统，账号由管理员开通'}>{children}</AuthFrame>
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const resp = await login(username.trim(), password);
      if (resp.supersededOther) setSuperseded(true); // 提示后再进入，让人知道另一处被顶掉了
      else nav(drive ? '/drive' : '/', { replace: true });
    } catch (err) {
      const st = err instanceof ApiError ? (err.detail as { signup?: SignupState } | undefined)?.signup : undefined;
      if (st && (err as ApiError).code.startsWith('SIGNUP_')) setSignup(st);
      else if (err instanceof ApiError) setError({ code: err.code, message: err.message });
      else setError({ code: 'NETWORK', message: '网络不可达，请检查连接后重试' });
    } finally { setBusy(false); }
  }

  if (signup) {
    return frame(
      <>
        <SignupCard s={signup} onBack={() => { setSignup(null); setPassword(''); }}
          onRetry={() => nav(drive ? '/drive/register' : '/register', { state: { username: signup.username, displayName: signup.displayName } })} />
      </>
    );
  }

  if (superseded) {
    return frame(
      <>
        <InfoBox>
          登录成功。你的账号在另一处的会话已被终止——同一账号同一时刻只允许一处在线。
        </InfoBox>
        <button className="pbtn" style={{ width: '100%', height: 36, marginTop: 14 }}
          onClick={() => nav(drive ? '/drive' : '/', { replace: true })}>{drive ? '进入资料夹' : '进入工作台'}</button>
      </>
    );
  }

  return frame(
    <>
      {endedReason && (
        <div style={{ marginBottom: 14 }}>
          <InfoBox>{endedReason.message}</InfoBox>
        </div>
      )}
      <form onSubmit={submit}>
        <div className="sect" style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 6 }}>账号</div>
        <input className="inp" name="username" style={{ height: 42, fontSize: 15, marginBottom: 14, borderRadius: 10 }}
          value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
        <div className="sect" style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 6 }}>口令</div>
        <input className="inp" name="password" type="password" style={{ height: 42, fontSize: 15, marginBottom: 8, borderRadius: 10 }}
          value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        <div className="hint" style={{ marginBottom: 14 }}>
          忘记口令请联系系统管理员重置——本系统不提供自助改密。
        </div>
        {error && <div style={{ marginBottom: 12 }}><ErrorBox message={error.message} /></div>}
        <button className="pbtn" type="submit" disabled={busy || !username || !password}
          style={{ width: '100%', height: 42, fontSize: 15, borderRadius: 10 }}>
          {busy ? '登录中…' : '登录'}
        </button>
        {(drive || opts.driveOnly) && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: 6, fontSize: 13, color: 'var(--ink-2)', marginTop: 14 }}>
            第一次用？<button type="button" className="kb kb-text kb-sm" style={{ height: 'auto', padding: 0, fontSize: 13 }} onClick={() => guide.open()}>看使用教程</button>
            <GuideHost groups={LOGIN_GROUPS} here="enter" paths={{}} canTry={false} />
          </div>
        )}
        {opts.signup && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: 6, fontSize: 13, color: 'var(--ink-2)', marginTop: 16 }}>
            还没有账号？<Link to={drive ? '/drive/register' : '/register'} style={{ color: 'var(--accent)', fontWeight: 600, textDecoration: 'none' }}>注册账号</Link>
          </div>
        )}
      </form>
    </>
  );
}
