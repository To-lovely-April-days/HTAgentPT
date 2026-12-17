// 登录、注册共用的外框和「注册在等审批 / 被驳回」那张卡。
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import type { SignupOptions, SignupState } from '../lib/types';
import { LogoLockup } from '../components/BrandLogo';
import { Icon } from '../components/Icons';

/** 登录页要的开关：能不能自己注册、是不是只开资料夹（拿不到就当都关着）。 */
export function useSignupOptions(): SignupOptions {
  const [o, setO] = useState<SignupOptions>({ signup: false, driveOnly: false });
  useEffect(() => { get<SignupOptions>('/api/auth/options').then(setO, () => undefined); }, []);
  return o;
}

/** 登录、注册、首次改口令共用的外框（设计稿「登录弹窗」）：
 * 后面是压暗的工作台样子，正中一张浅紫渐变的弹窗，左上角是这一页的标题（带下划线的页签），下面一行小字说明。 */
export function AuthFrame({ children, driveOnly, note, wide, title = '账号密码登录' }: { children: React.ReactNode; driveOnly: boolean; note: string; wide?: boolean; title?: string }) {
  return (
    <div className="lg-page">
      <div className="lg-back" aria-hidden>
        <div className="lg-back-side">
          <LogoLockup size={22} />
          <span className="lg-back-new">{driveOnly ? '资料夹' : '新建任务'}</span>
        </div>
        <div className="lg-back-main"><span className="lg-back-box" /></div>
      </div>
      <div className="lg-dim" />
      <div className="lg-modal" style={wide ? { width: 480 } : undefined} role="dialog" aria-label={title}>
        <div className="lg-tabs"><span className="lg-tab on">{title}</span></div>
        <div className="lg-note">{note}</div>
        {children}
      </div>
    </div>
  );
}

/** 注册提交后、或者还没审批时去登录：在等谁；被驳回：原因，改了重新提交。 */
export function SignupCard({ s, onBack, onRetry }: { s: SignupState; onBack: () => void; onRetry?: () => void }) {
  const rejected = s.status === 'Rejected';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <span style={{ width: 44, height: 44, borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: rejected ? '#fdecee' : '#fef3c7', color: rejected ? 'var(--brand)' : '#b45309' }}>
        <Icon name={rejected ? 'x' : 'clock'} size={22} stroke={2.2} />
      </span>
      <b style={{ fontSize: 17, fontWeight: 600 }}>{rejected ? '注册没通过' : '注册已提交，等审批'}</b>
      {rejected ? (
        <span style={{ fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.75 }}>
          原因：<span style={{ color: 'var(--ink)' }}>{s.note || '没写原因'}</span><br />改一下再提交就行，账号名可以接着用。
        </span>
      ) : (
        <span style={{ fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.75 }}>
          职位：{s.positionName}{s.departmentName ? `（${s.departmentName}）` : ''}<br />
          审批人：<b style={{ color: 'var(--ink)', fontWeight: 600 }}>{s.approverName}</b><br />
          通过后用 {s.username} 和刚才的口令登录就行。这时候去登录，也会看到这一页。
        </span>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        {rejected && onRetry && <button type="button" className="pbtn" style={{ height: 38, padding: '0 14px', borderRadius: 9 }} onClick={onRetry}>改了重新提交</button>}
        <button type="button" className="gbtn" style={{ height: 38, padding: '0 14px', borderRadius: 9 }} onClick={onBack}>回到登录</button>
      </div>
    </div>
  );
}
