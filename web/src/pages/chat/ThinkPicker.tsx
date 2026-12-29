// 输入框里的「思考」：自动 / 快速 / 标准 / 深度。平时是后台定的默认档位（现在默认是深度）不用管；选了别的变淡紫底，一眼看出这次改过。
// 只管这一个对话，开新对话回到默认档位。深度档要模型服务的上下文到 32K，没到之前是灰的。
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icons';

export type Level = 'auto' | 'fast' | 'standard' | 'deep';

export interface LevelsInfo { default: string; userChoice: boolean; deepAvailable: boolean; contextTokens: number }

const LEVEL_LABEL: Record<Level, string> = { auto: '自动', fast: '快速', standard: '标准', deep: '深度' };

const OPTIONS: { code: Level; icon: string; time: string; desc: string }[] = [
  { code: 'auto', icon: 'gauge', time: '看问题定', desc: '简单问题直接答，选型、计算、对比这类先想一想再答。想快一点就用它。' },
  { code: 'fast', icon: 'bolt', time: '约 3–8 秒', desc: '不思考，直接答。查参数、问联系方式、翻译一句话。' },
  { code: 'standard', icon: 'list', time: '约 10–25 秒', desc: '先想一想再答。大部分售前、技术问题。' },
  { code: 'deep', icon: 'layers', time: '约 30–90 秒', desc: '多想一会，多查几轮资料、多算几步。选型、计算、标准对比、写方案。' },
];

/** def：后台定的默认档位（没动过输入框时就是它）。 */
export function ThinkPicker({ value, onChange, deepOk, def }: { value: Level; onChange: (l: Level) => void; deepOk: boolean; def: Level }) {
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

  return (
    <div className="think-pick" ref={box}>
      <button type="button" className={'composer-tool think-btn' + (value !== def || open ? ' on' : '')} aria-haspopup="listbox" aria-expanded={open}
        title="思考档位：答得快一点，还是想得细一点" onClick={() => setOpen(!open)}>
        {/* 设计稿里是「化工大模型3.0pro ⌄」的灰色小块；我们这里选的是想多久，名字照实写 */}
        <span className="think-cap">化工大模型 · </span>{LEVEL_LABEL[value]}<Icon name="down" size={12} className="think-chev" />
      </button>
      {open && (
        <div className="think-pop" role="listbox" aria-label="思考档位">
          {OPTIONS.map((o) => {
            const off = o.code === 'deep' && !deepOk;
            return (
              <button key={o.code} type="button" role="option" aria-selected={value === o.code} disabled={off}
                className={'think-opt' + (value === o.code ? ' sel' : '')} onClick={() => { onChange(o.code); setOpen(false); }}>
                <Icon name={o.icon} size={15} className="think-ic" />
                <span className="think-tx">
                  <span className="think-t">{LEVEL_LABEL[o.code]}<i>{o.time}{o.code === def && ' · 默认'}</i>{value === o.code && <Icon name="check" size={14} stroke={2.4} className="think-ok" />}</span>
                  <span className="think-d">{off ? '要先把模型服务的上下文调到 32K，现在还不能选。' : o.desc}</span>
                </span>
              </button>
            );
          })}
          <div className="think-foot">只管这一个对话；开新对话回到默认的「{LEVEL_LABEL[def]}」。</div>
        </div>
      )}
    </div>
  );
}
