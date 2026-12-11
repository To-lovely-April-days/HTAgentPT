// 对话组件库 ⓪（设计稿「对话组件库 ⓪ 总则」）：回答里所有的卡都用同一个外壳 ResultCard，
// 再拼几样小零件——标签 Tag、按钮 Btn、名字—值 KvList、提示条 Notice、状态 Status、切换 Seg、空 / 载入。
// 新加一种卡只写身体；头（图标、标题、副标题、右边的标签和小按钮）、脚（说明和按钮）、收起、正在做、出错都由外壳管。
// 样式在 styles/kit.css；颜色只用设计令牌，靛蓝只给选中、主按钮和进度，红只给出错。
import { useState } from 'react';
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Icon } from './Icons';

/** 卡片外壳：头 / 身体 / 脚。live = 正在做（头里彗星尾、头下扫光条）；error = 出错（只有图标和标题变红）。 */
export function ResultCard({
  icon, title, sub, right, foot, children, live, error, flush, collapsible, defaultOpen = true, className, style, label,
}: {
  /** 图标名（Icons.tsx 里的 Lucide 名字），或直接给一个图形（文件图标、网站图标） */
  icon?: string | ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /** 头右边：标签、次要的小按钮 */
  right?: ReactNode;
  /** 脚：一句说明（FootNote）+ 按钮；实心靛蓝按钮一张卡最多一个 */
  foot?: ReactNode;
  children?: ReactNode;
  live?: boolean;
  error?: boolean;
  /** 身体不留内边距（表格、整块的图、一行行的列表） */
  flush?: boolean;
  /** 点头能收起 / 展开 */
  collapsible?: boolean;
  defaultOpen?: boolean;
  className?: string;
  style?: CSSProperties;
  label?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;
  const lead = live
    ? <span className="comet rc-ic" style={{ width: 13, height: 13 }} aria-hidden="true" />
    : typeof icon === 'string' ? <Icon name={icon} size={15} className="rc-ic" /> : icon ?? null;
  return (
    <section className={'rc' + (error ? ' rc-err' : '') + (live ? ' rc-live' : '') + (className ? ' ' + className : '')} style={style} aria-label={label}>
      <div className="rc-hd">
        {lead}
        {collapsible
          ? <button type="button" className="rc-t rc-tog" aria-expanded={open} onClick={() => setOpen(!open)}>{title}</button>
          : <b className="rc-t">{title}</b>}
        {sub != null && sub !== '' && <span className="rc-sub">{sub}</span>}
        <span className="rc-right">
          {right}
          {collapsible && (
            <button type="button" className="kb kb-text kb-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? '收起' : '展开'}<Icon name={open ? 'chevUp' : 'down'} size={12} />
            </button>
          )}
        </span>
      </div>
      {live && <div className="rc-bar" aria-hidden="true"><i /></div>}
      {shown && children != null && children !== false && <div className={'rc-body' + (flush ? ' flush' : '')}>{children}</div>}
      {shown && foot != null && foot !== false && <div className="rc-foot">{foot}</div>}
    </section>
  );
}

/** 脚里的一句灰色说明，占满左边，按钮靠右。 */
export function FootNote({ children }: { children?: ReactNode }) {
  return <span className="rc-note">{children}</span>;
}

/** 卡身体里一行能点的条目（台账、案例、模板、工单）：左边编号 / 名字，右边标签和按钮。 */
export function CardRow({ lead, children, right, onClick, open, disabled, title }: {
  lead?: ReactNode; children: ReactNode; right?: ReactNode; onClick?: () => void; open?: boolean; disabled?: boolean; title?: string;
}) {
  return (
    <div className={'rc-row' + (open ? ' open' : '')}>
      <button type="button" className="rc-row-main" onClick={onClick} disabled={disabled || !onClick} aria-expanded={open} title={title}>
        {open != null && <Icon name="right" size={12} className="rc-row-tri" />}
        {lead != null && <span className="rc-row-lead">{lead}</span>}
        <span className="rc-row-t">{children}</span>
      </button>
      {right != null && <span className="rc-row-r">{right}</span>}
    </div>
  );
}

export type Tone = 'mute' | 'acc' | 'ok' | 'warn' | 'err';

/** 标签：灰的说数量、分类；淡紫说「推荐、选中」；绿 / 琥珀 / 红只说状态。 */
export function Tag({ kind = 'mute', children, title, mono }: { kind?: Tone; children: ReactNode; title?: string; mono?: boolean }) {
  return <span className={'tg tg-' + kind + (mono ? ' m' : '')} title={title}>{children}</span>;
}

/** 按钮：pri 实心靛蓝（一张卡最多一个）、ghost 白底细边、text 文字链接、danger 危险。size：md 34 高 / sm 28 高。 */
export function Btn({ kind = 'ghost', size = 'sm', icon, iconRight, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: 'pri' | 'ghost' | 'text' | 'danger'; size?: 'sm' | 'md'; icon?: string | ReactNode; iconRight?: string;
}) {
  return (
    <button type="button" {...rest} className={`kb kb-${kind} kb-${size}` + (className ? ' ' + className : '')}>
      {typeof icon === 'string' ? <Icon name={icon} size={size === 'sm' ? 13 : 15} /> : icon}
      {children}
      {iconRight && <Icon name={iconRight} size={12} />}
    </button>
  );
}

/** 名字—值：凡是「关键数字」都排成这样，数字等宽右对齐，单位小一号；没有值写「—」。 */
export interface KvItem { name: ReactNode; value: ReactNode; unit?: ReactNode; note?: ReactNode; tone?: 'warn' | 'err' | 'ok' }
export function KvList({ items, className }: { items: KvItem[]; className?: string }) {
  return (
    <div className={'kvl' + (className ? ' ' + className : '')}>
      {items.map((it, i) => (
        <div key={i} className="kvl-r">
          <span className="kvl-k">{it.name}{it.note != null && it.note !== '' && <small>{it.note}</small>}</span>
          <span className={'kvl-v' + (it.tone ? ' kvl-' + it.tone : '')}>
            {it.value == null || it.value === '' ? '—' : it.value}
            {it.unit != null && it.unit !== '' && <span className="kvl-u">{it.unit}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 提示条：白底细边，只有图标带颜色；一行标题 + 一行说明，右边一个动作。 */
export function Notice({ tone = 'mute', icon, title, detail, action }: {
  tone?: 'mute' | 'info' | 'ok' | 'warn' | 'err'; icon?: string; title?: ReactNode; detail?: ReactNode; action?: ReactNode;
}) {
  const ic = icon ?? (tone === 'ok' ? 'check' : tone === 'warn' || tone === 'err' ? 'warn' : 'info');
  return (
    <div className={'ntc ntc-' + tone} role={tone === 'err' ? 'alert' : undefined}>
      <Icon name={ic} size={16} className="ntc-ic" />
      <div className="ntc-t">{title != null && title !== '' && <b>{title}</b>}{detail != null && detail !== '' && <span>{detail}</span>}</div>
      {action != null && <span className="ntc-a">{action}</span>}
    </div>
  );
}

/** 状态：一个小点（正在做是彗星尾）+ 一句话。不把整行涂色。 */
export function Status({ kind, children }: { kind: 'run' | 'ok' | 'wait' | 'err' | 'queue'; children: ReactNode }) {
  return (
    <span className={'sts sts-' + kind}>
      {kind === 'run' ? <span className="comet" style={{ width: 12, height: 12 }} aria-hidden="true" /> : <i aria-hidden="true" />}
      {children}
    </span>
  );
}

/** 切换：一组互斥的小按钮，选中的白底加粗。 */
export function Seg<T extends string>({ items, value, onChange, label }: {
  items: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label?: string;
}) {
  return (
    <span className="sg" role="tablist" aria-label={label}>
      {items.map((it) => (
        <button key={it.value} type="button" role="tab" aria-selected={it.value === value} className={it.value === value ? 'on' : ''}
          onClick={() => onChange(it.value)}>{it.label}</button>
      ))}
    </span>
  );
}

/** 空：虚线框里一句话。 */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="kit-empty">{children}</div>;
}

/** 载入：彗星尾 + 一句话。 */
export function Loading({ children }: { children?: ReactNode }) {
  return <div className="kit-loading"><span className="comet" style={{ width: 13, height: 13 }} aria-hidden="true" />{children ?? '载入…'}</div>;
}
