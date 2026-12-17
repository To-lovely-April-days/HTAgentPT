// 首页（客户设计稿「首页-为你推荐」）：问候语和一行说明，大输入框，下面一排常用问题。「为你推荐」要有论文数据，先不做。
// 以前（设计稿「首页 · 干净版」甲）：只有 rt ChemE 标志和输入框，作为一组放在比正中略高一点的位置。
// 标题、「查资料 · 算参数 · 出文件」、常用技能、底下的提醒都去掉了——技能在输入框的「技能」按钮和「+」里，打 / 也能叫出来。
// 有没填完的文档时，输入框下面多一行小字「接着填」。发出第一句话后进入对话，输入框落到底部。
// 依次浮上来：标志 → 输入框 → 那行小字（只在进首页时播一次；系统开了「减少动态效果」就不播）。像素小人照旧坐在输入框上沿。
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { SessionRowT } from '../../../lib/types';
import type { SkillRow } from '../composerUtil';
import { Icon } from '../../../components/Icons';

/** 输入框下面的几个常用问题（设计稿「首页」「输入」）：点了把整段问题放进输入框，改一改再发。 */
const STARTERS: { label: string; text: string }[] = [
  { label: 'DMTO参数优化', text: '/DMTO工艺优化 请基于以下工艺参数边界，对甲醇单耗、烯烃总收率、乙烯/丙烯均衡度三个目标进行多目标优化。给出具体反应操作参数和适用场景:\n1.进料条件\n甲醇进料量:200 t/h(浓度 99.5~99.97 wt%)\nC4预积碳流量:3.94~4.03 t/h\n浓缩水回炼流量:0.8~1.75 t/h\n2.核心反应参数\n反应压力:0.069~0.083 MPa' },
  { label: '乙烯氧化制乙醛', text: '乙烯氧化制乙醛：请介绍主流工艺路线、典型反应条件和催化剂，反应器怎么选，放大时要注意哪些安全问题。' },
  { label: '甲苯歧化制苯和二甲苯', text: '甲苯歧化制苯和二甲苯：请介绍工艺原理、典型操作条件和催化剂，影响转化率和选择性的主要因素，以及反应器选型要点。' },
  { label: '反应动力学与反应器估算', text: '反应动力学与反应器估算：我会给出反应方程式、速率数据和产量要求，请帮我估算反应器体积、停留时间和换热负荷，并说明用了哪些假设。' },
];

export function Home({ composer, drafts, onOpenDoc, onFill }: {
  fallbackName?: string; composer: ReactNode; onPick?: (q: string) => void;
  /** 常用技能：首页不再摆，留着参数免得调用方跟着改 */
  skills: SkillRow[]; onSkill: (s: SkillRow) => void;
  /** 没填完的文档 */
  drafts: SessionRowT[]; onOpenDoc: (id: string) => void;
  /** 把一段话放进输入框 */
  onFill?: (text: string) => void;
}) {
  const draft = drafts[0];
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="hm3">
      <h1 className="hm3-t rise r0">你好，欢迎使用智能化工大模型</h1>
      <p className="hm3-s rise r0">深耕化工场景，数据驱动智能，构筑安全可信的工业 AI 大脑</p>
      <div className="hm3-box rise r1"><div className="hm-cbox">{composer}</div></div>
      {onFill && (
        <div className="hm3-chips rise r2">
          {STARTERS.map((x) => (
            <button key={x.label} type="button" className={'hm3-chip' + (picked === x.label ? ' on' : '')}
              onClick={() => { setPicked(x.label); onFill(x.text); }}>{x.label}</button>
          ))}
        </div>
      )}
      {draft && (
        <button type="button" className="hm2-note rise r2" onClick={() => onOpenDoc(draft.id)}>
          <i />「{draft.templateName}」还没填完 <span className="m">{draft.done} / {draft.total}</span><b>接着填</b><Icon name="right" size={12} />
        </button>
      )}
    </div>
  );
}
