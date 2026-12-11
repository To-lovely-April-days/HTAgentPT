// 回答下面的提示条：中断了、计划没做完、写到上限停了……用组件库 ⓪ 的 Notice：白底细边，只有图标带颜色；
// 动作按钮 primary 时是实心靛蓝，否则白底细边。
import { Btn, Notice as KitNotice } from '../../components/Kit';

export function Notice({ tone, icon, title, detail, action, actionIcon, primary, disabled, onAction }: {
  tone?: 'warn' | 'info'; icon: string; title: string; detail?: string | null;
  action?: string | null; actionIcon?: string; primary?: boolean; disabled?: boolean; onAction?: () => void;
}) {
  return (
    <div className="chat-notice" role="status">
      <KitNotice tone={tone ?? 'mute'} icon={icon} title={title} detail={detail ?? undefined}
        action={action && onAction ? <Btn kind={primary ? 'pri' : 'ghost'} icon={actionIcon} disabled={disabled} onClick={onAction}>{action}</Btn> : undefined} />
    </div>
  );
}
