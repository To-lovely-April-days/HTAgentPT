// 首页（设计稿「首页 · 干净版」甲）：只有 rt ChemE 标志和输入框，作为一组放在比正中略高一点的位置。
// 标题、「查资料 · 算参数 · 出文件」、常用技能、底下的提醒都去掉了——技能在输入框的「技能」按钮和「+」里，打 / 也能叫出来。
// 有没填完的文档时，输入框下面多一行小字「接着填」。发出第一句话后进入对话，输入框落到底部。
// 依次浮上来：标志 → 输入框 → 那行小字（只在进首页时播一次；系统开了「减少动态效果」就不播）。像素小人照旧坐在输入框上沿。
import type { ReactNode } from 'react';
import type { SessionRowT } from '../../../lib/types';
import type { SkillRow } from '../composerUtil';
import { Icon } from '../../../components/Icons';
import { LogoLockup } from '../../../components/BrandLogo';

export function Home({ composer, drafts, onOpenDoc }: {
  fallbackName?: string; composer: ReactNode; onPick?: (q: string) => void;
  /** 常用技能：首页不再摆，留着参数免得调用方跟着改 */
  skills: SkillRow[]; onSkill: (s: SkillRow) => void;
  /** 没填完的文档 */
  drafts: SessionRowT[]; onOpenDoc: (id: string) => void;
}) {
  const draft = drafts[0];
  return (
    <div className="hm2 hm2-clean">
      <div className="hm2-center">
        <div className="hm2-logo rise r0"><LogoLockup size={44} hop /></div>
        <div className="hm2-box rise r1"><div className="hm-cbox">{composer}</div></div>
        {draft && (
          <button type="button" className="hm2-note rise r2" onClick={() => onOpenDoc(draft.id)}>
            <i />「{draft.templateName}」还没填完 <span className="m">{draft.done} / {draft.total}</span><b>接着填</b><Icon name="right" size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
