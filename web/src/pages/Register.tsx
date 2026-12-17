// 员工自己注册：填姓名、账号、口令，选职位（按部门分组，标出管理岗）。选好职位马上说交给谁审批；
// 提交后等审批，通过才能登录。被驳回的从登录页「改了重新提交」进来，账号名接着用。
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, get, post } from '../lib/api';
import type { PositionPick, SignupState } from '../lib/types';
import { ErrorBox, Spinner } from '../components/Common';
import { AuthFrame, SignupCard, useSignupOptions } from './AuthFrame';

const lab: React.CSSProperties = { fontSize: 13, color: 'var(--ink-2)', marginBottom: 6, display: 'block' };
const box: React.CSSProperties = { height: 40, fontSize: 14, borderRadius: 10, width: '100%', boxSizing: 'border-box' };

/** drive：资料夹的独立入口（/drive/register），回登录回到 /drive/login。 */
export default function Register({ drive = false }: { drive?: boolean }) {
  const nav = useNavigate();
  const prefill = (useLocation().state ?? {}) as { username?: string; displayName?: string };
  const opts = useSignupOptions();
  const [positions, setPositions] = useState<PositionPick[] | null>(null);
  const [name, setName] = useState(prefill.displayName ?? '');
  const [no, setNo] = useState('');
  const [username, setUsername] = useState(prefill.username ?? '');
  const [pwd, setPwd] = useState('');
  const [pwd2, setPwd2] = useState('');
  const [pos, setPos] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SignupState | null>(null);

  useEffect(() => { get<PositionPick[]>('/api/auth/positions').then(setPositions, () => setPositions([])); }, []);
  // 按部门分组（服务端已经按部门、职位排好序）
  const groups = useMemo(() => {
    const m = new Map<string, PositionPick[]>();
    for (const p of positions ?? []) m.set(p.departmentName, [...(m.get(p.departmentName) ?? []), p]);
    return [...m.entries()];
  }, [positions]);
  const picked = positions?.find((p) => p.id === pos);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pwd !== pwd2) { setError('两次输的口令不一样'); return; }
    if (!picked) { setError('选一下职位'); return; }
    setBusy(true);
    try {
      setDone(await post<SignupState>('/api/auth/signup', { displayName: name.trim(), username: username.trim(), password: pwd, employeeNo: no.trim() || null, positionId: pos }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '网络不可达，请检查连接后重试');
    } finally { setBusy(false); }
  };

  const frame = (children: React.ReactNode) => (
    <AuthFrame driveOnly={drive || opts.driveOnly} note="提交后等审批，通过就能登录" wide title="注册账号">{children}</AuthFrame>
  );

  const loginPath = drive ? '/drive/login' : '/login';
  if (done) return frame(<SignupCard s={done} onBack={() => nav(loginPath)} />);
  if (positions === null) return frame(<Spinner text="载入…" />);
  if (positions.length === 0) {
    return frame(
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <b style={{ fontSize: 16, fontWeight: 600 }}>现在不开放自己注册</b>
        <span style={{ fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.7 }}>请找系统管理员开账号。</span>
        <Link to={loginPath} className="gbtn" style={{ height: 38, justifyContent: 'center', borderRadius: 9 }}>回到登录</Link>
      </div>,
    );
  }

  return frame(
    <form onSubmit={(e) => void submit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <b style={{ fontSize: 17, fontWeight: 600 }}>注册账号</b>
        <Link to={loginPath} style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>已有账号，去登录</Link>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <label><span style={lab}>姓名</span><input className="inp" style={box} value={name} maxLength={20} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="name" /></label>
        <label><span style={lab}>工号（选填）</span><input className="inp" style={box} value={no} maxLength={32} placeholder="如 HT0231" onChange={(e) => setNo(e.target.value)} /></label>
      </div>
      <label>
        <span style={lab}>账号</span>
        <input className="inp" style={box} value={username} maxLength={32} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        <span className="hint" style={{ display: 'block', marginTop: 4 }}>登录用，3–32 位字母、数字或 _ . -，注册后不能改</span>
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <label><span style={lab}>口令</span><input className="inp" type="password" style={box} value={pwd} onChange={(e) => setPwd(e.target.value)} autoComplete="new-password" /></label>
        <label><span style={lab}>再输一次</span><input className="inp" type="password" style={box} value={pwd2} onChange={(e) => setPwd2(e.target.value)} autoComplete="new-password" /></label>
      </div>
      <label>
        <span style={lab}>职位</span>
        <select className="inp" style={box} value={pos} onChange={(e) => setPos(e.target.value)}>
          <option value="">选你的职位</option>
          {groups.map(([dept, list]) => (
            <optgroup key={dept} label={dept}>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isManager ? '（管理岗）' : ''}</option>)}
            </optgroup>
          ))}
        </select>
        <span className="hint" style={{ display: 'block', marginTop: 4 }}>
          {picked
            ? <>提交后交给 <b style={{ color: 'var(--ink)', fontWeight: 600 }}>{picked.approverName}</b> 审批，通过后就能登录</>
            : '标「管理岗」的由系统管理员审批，其余由所在部门的主管审批'}
        </span>
      </label>
      {error && <ErrorBox message={error} />}
      <button className="pbtn" type="submit" disabled={busy || !name.trim() || !username.trim() || !pwd || !pwd2 || !pos}
        style={{ width: '100%', height: 42, fontSize: 15, borderRadius: 10 }}>
        {busy ? '提交中…' : '提交注册'}
      </button>
    </form>,
  );
}
