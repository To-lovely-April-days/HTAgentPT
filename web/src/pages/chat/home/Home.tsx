// 首页（客户设计稿「首页-为你推荐」，1:1）：问候语和一行说明，1004 宽的大输入框，下面四个常用问题，再下面「为你推荐」——
// 按本人选的方向推近三年的论文（四列卡片，点了看原文），底下「发现更多科研内容」再翻一页。
// 第一次进来先弹「你最近在做什么？」选方向（设计稿「推荐弹窗」），跳过也行，按「查机理」那几项推。
// 有没填完的文档时，常用问题下面多一行小字「接着填」。发出第一句话后进入对话，输入框落到底部。
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { SessionRowT } from '../../../lib/types';
import type { SkillRow } from '../composerUtil';
import { Icon } from '../../../components/Icons';
import { Recommend } from './Recommend';

/** 输入框下面的几个常用问题（设计稿「首页」「输入」）：点了把整段问题放进输入框，改一改再发。 */
const STARTERS: { label: string; w: number; text: string }[] = [
  { label: 'DMTO参数优化', w: 193, text: '/DMTO工艺优化 请基于以下工艺参数边界，对甲醇单耗、烯烃总收率、乙烯/丙烯均衡度三个目标进行多目标优化。给出具体反应操作参数和适用场景:\n1.进料条件\n甲醇进料量:200 t/h(浓度 99.5~99.97 wt%)\nC4预积碳流量:3.94~4.03 t/h\n浓缩水回炼流量:0.8~1.75 t/h\n2.核心反应参数\n反应压力:0.069~0.083 MPa' },
  { label: '乙烯氧化制乙醛', w: 185, text: '乙烯氧化制乙醛：请介绍主流工艺路线、典型反应条件和催化剂，反应器怎么选，放大时要注意哪些安全问题。' },
  { label: '甲苯歧化制苯和二甲苯', w: 186, text: '甲苯歧化制苯和二甲苯：请介绍工艺原理、典型操作条件和催化剂，影响转化率和选择性的主要因素，以及反应器选型要点。' },
  { label: '反应动力学与反应器估算', w: 172, text: '反应动力学与反应器估算：我会给出反应方程式、速率数据和产量要求，请帮我估算反应器体积、停留时间和换热负荷，并说明用了哪些假设。' },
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
            <button key={x.label} type="button" className={'hm3-chip' + (picked === x.label ? ' on' : '')} style={{ minWidth: x.w }}
              onClick={() => { setPicked(x.label); onFill(x.text); }}>{x.label}</button>
          ))}
        </div>
      )}
      {draft && (
        <button type="button" className="hm2-note rise r2" onClick={() => onOpenDoc(draft.id)}>
          <i />「{draft.templateName}」还没填完 <span className="m">{draft.done} / {draft.total}</span><b>接着填</b><Icon name="right" size={12} />
        </button>
      )}
      <Recommend />
    </div>
  );
}
