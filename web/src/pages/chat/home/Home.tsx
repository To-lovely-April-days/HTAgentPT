// 首页：正中 rt ChemE 横排标志（红泡在字母上一个一个跳，一直轻轻地动），两行大字，下面 4 个起手式（常用技能），输入框在底部。
// 依次浮上来：标志 → 大字 → 起手式 → 输入框（约 1.6 秒，只在进首页时播一次；系统开了「减少动态效果」就不播）。
// 有没填完的文档时，大字上方一行小字「接着填」。像素小人照旧坐在输入框上沿（在输入框组件里）。
import type { ReactNode } from 'react';
import type { SessionRowT } from '../../../lib/types';
import type { SkillRow } from '../composerUtil';
import { Icon } from '../../../components/Icons';
import { LogoLockup } from '../../../components/BrandLogo';

/** 起手式前面的小图标：按技能名认个大概。 */
function iconOf(s: SkillRow): string {
  const n = s.name + s.category;
  if (/协议|方案|文档|报告|合同|PPT|周报/.test(n)) return 'file';
  if (/算|计算|估算|热|压力|厚/.test(n)) return 'bolt';
  if (/查|标准|规范|条款|资料/.test(n)) return 'book';
  if (/比|对比|对照/.test(n)) return 'layers';
  return 'bolt';
}

export function Home({ composer, skills, onSkill, drafts, onOpenDoc }: {
  fallbackName?: string; composer: ReactNode; onPick?: (q: string) => void;
  /** 常用：技能管理里放进菜单的技能，首页摆前 4 个 */
  skills: SkillRow[]; onSkill: (s: SkillRow) => void;
  /** 没填完的文档 */
  drafts: SessionRowT[]; onOpenDoc: (id: string) => void;
}) {
  const pickSkill = (s: SkillRow) => {
    onSkill(s);
    document.querySelector<HTMLTextAreaElement>('textarea.composer-input')?.focus();
  };
  const draft = drafts[0];

  return (
    <div className="hm2">
      <div className="hm2-center">
        {draft && (
          <button type="button" className="hm2-note rise r0" onClick={() => onOpenDoc(draft.id)}>
            <i />「{draft.templateName}」还没填完（{draft.done}/{draft.total}）<b>接着填</b><Icon name="right" size={13} />
          </button>
        )}
        <div className="hm2-logo rise r0"><LogoLockup size={44} hop /></div>
        <h1 className="hm2-t1 rise r1">懂化工装置的助手</h1>
        <p className="hm2-t2 rise r2">查资料 · 算参数 · 出文件</p>
        {skills.length > 0 && (
          <div className="hm2-chips" aria-label="常用技能">
            {skills.slice(0, 4).map((s, i) => (
              <button key={s.code} type="button" className={`hm2-chip rise r${3 + i}`} title={s.description} onClick={() => pickSkill(s)}>
                <span className="hm2-chip-i"><Icon name={iconOf(s)} size={15} /></span>
                {s.name}
                {s.ppt && <span className="beta-tag" title="试用版：还在完善，做出来的 PPT 请检查后再用">Beta</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="hm2-bottom rise r7">
        <div className="hm-cbox">{composer}</div>
        <p className="hm2-foot">助手会出错，重要数字请核对原文。</p>
      </div>
    </div>
  );
}
