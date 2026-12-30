// 输入框里的「思考」：自动，加上现在这个模型有的几档。档位跟着模型走（2026-12-30 用户定「做成和模型匹配的档位」）：
// Muse Glimmer 自带 low / medium / high / xhigh 四档，这里就是快速 / 标准 / 深度 / 极深四档，一一对应，名字后面标着模型的档名；
// Qwen 这类是三档。有哪几档、每档用模型的哪个强度，都是服务器按现在的模型报上来的（/api/chat/levels 的 options），这里不写死。
// 平时是后台定的默认档位不用管；选了别的，按钮变深一点，一眼看出这次改过。只管这一个对话，开新对话回到默认档位。
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';

export type Level = 'auto' | 'fast' | 'standard' | 'deep' | 'max';

/** 一档：code 档位代号，label 名字，effort 用模型的哪个思考强度，rounds 最多查几轮，available 现在能不能选（深度以上要 32K 上下文）。 */
export interface LevelOption { code: Level; label: string; effort: string; rounds: number; available: boolean }

export interface LevelsInfo {
  default: string; userChoice: boolean; deepAvailable: boolean; contextTokens: number;
  /** 档位是不是跟着模型自带的几档走（是的话名字后面标模型的档名）。老版本的服务器不带这两项。 */
  modelLevels?: boolean; options?: LevelOption[];
}

/** 服务器没报有哪几档时（老版本）用的三档。 */
export function fallbackOptions(deepOk: boolean): LevelOption[] {
  return [
    { code: 'fast', label: '快速', effort: 'off', rounds: 3, available: true },
    { code: 'standard', label: '标准', effort: 'medium', rounds: 6, available: true },
    { code: 'deep', label: '深度', effort: 'xhigh', rounds: 10, available: deepOk },
  ];
}

// 每个思考强度：亮几格（一共四格）、大概等多久、适合什么。时间是 2026-12-30 在服务器上量的（一轮：想加答），查的轮数多了会更久
const EFFORT: Record<string, { bars: number; time: string; desc: string }> = {
  off: { bars: 1, time: '约 3–8 秒', desc: '不思考，直接答。查参数、问电话、翻译一句话。' },
  low: { bars: 1, time: '约 5–15 秒', desc: '稍微想一下就答。查参数、问电话、翻译一句话。' },
  medium: { bars: 2, time: '约 10–30 秒', desc: '先想清楚再答。大部分售前、技术问题。' },
  high: { bars: 3, time: '约 0.5–2 分钟', desc: '多想几步，多查几轮。选型、计算、标准对比。' },
  xhigh: { bars: 4, time: '约 1–3 分钟', desc: '想得最细，查得最多。写方案、复杂校核。' },
};
const BAR_ICONS = ['signalLow', 'signalMedium', 'signalHigh', 'signal'];

/** 四格强度：底下一层淡的四格，上面叠亮着的几格。 */
function Bars({ n, size = 16 }: { n: number; size?: number }) {
  return (
    <span className="think-bars" style={{ width: size, height: size }} aria-hidden="true">
      <Icon name="signal" size={size} stroke={2.6} className="think-bars-bg" />
      <Icon name={BAR_ICONS[Math.max(1, Math.min(4, n)) - 1]} size={size} stroke={2.6} className="think-bars-on" />
    </span>
  );
}

/** def：后台定的默认档位（没动过输入框时就是它）。options：现在的模型有哪几档，从低到高。modelLevels：名字后面标不标模型的档名。 */
export function ThinkPicker({ value, onChange, def, options, modelLevels }: {
  value: Level; onChange: (l: Level) => void; def: Level; options: LevelOption[]; modelLevels: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  const label = (code: Level) => (code === 'auto' ? '自动' : options.find((o) => o.code === code)?.label ?? '自动');
  const current = options.find((o) => o.code === value);
  const pick = (code: Level) => { onChange(code); setOpen(false); };

  return (
    <div className="think-pick" ref={box}>
      <button type="button" className={'composer-tool think-btn' + (value !== def || open ? ' on' : '')} aria-haspopup="listbox" aria-expanded={open}
        title="思考档位：答得快一点，还是想得细一点" onClick={() => setOpen(!open)}>
        {current ? <Bars n={EFFORT[current.effort]?.bars ?? 2} size={15} /> : <Icon name="gauge" size={15} className="think-btn-ic" />}
        {/* 设计稿里是「化工大模型3.0pro ⌄」的灰色小块；我们这里选的是想多久，名字照实写 */}
        <span className="think-cap">化工大模型 · </span>{label(value)}<Icon name="down" size={12} className="think-chev" />
      </button>
      {open && (
        <div className="think-pop" role="listbox" aria-label="思考档位">
          <div className="think-hd">
            <b>思考档位</b>
            <span>{modelLevels ? `和模型自带的${['', '一', '两', '三', '四', '五'][options.length] ?? options.length}档对应` : '想得越多，等得越久'}</span>
          </div>
          <button type="button" role="option" aria-selected={value === 'auto'} className={'think-opt' + (value === 'auto' ? ' sel' : '')} onClick={() => pick('auto')}>
            <span className="think-ic"><Icon name="gauge" size={16} /></span>
            <span className="think-tx">
              <span className="think-t"><b>自动</b>{def === 'auto' && <em>默认</em>}<i>看问题定</i></span>
              <span className="think-d">简单的用{label('fast')}，选型、计算、对比用{label('standard')}。</span>
            </span>
            <span className="think-ok">{value === 'auto' && <Icon name="check" size={14} stroke={2.4} />}</span>
          </button>
          <div className="think-sep" />
          {options.map((o) => {
            const e = EFFORT[o.effort] ?? EFFORT.medium;
            const sel = value === o.code;
            return (
              <button key={o.code} type="button" role="option" aria-selected={sel} disabled={!o.available}
                className={'think-opt' + (sel ? ' sel' : '')} onClick={() => pick(o.code)}>
                <span className="think-ic"><Bars n={e.bars} /></span>
                <span className="think-tx">
                  <span className="think-t"><b>{o.label}</b>{modelLevels && <code>{o.effort}</code>}{o.code === def && <em>默认</em>}<i>{e.time}</i></span>
                  <span className="think-d">{o.available ? e.desc : '要先把模型服务的上下文调到 32K，现在还不能选。'}</span>
                </span>
                <span className="think-ok">{sel && <Icon name="check" size={14} stroke={2.4} />}</span>
              </button>
            );
          })}
          <div className="think-foot">只管这一个对话；开新对话回到默认的「{label(def)}」。</div>
        </div>
      )}
    </div>
  );
}
