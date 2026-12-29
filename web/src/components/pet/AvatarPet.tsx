// 回答左边的小桐头像：正在做的时候跟着当前那一步动起来，右上角的小圆牌说明在干什么（翻资料、查、算、上网搜、写），做完站好。
// 用在有执行计划的回答上（没有计划的回答，干活时小人在回答里的「舞台」上，见 ThinkingStage）。
import type { AssistantStep } from '../../lib/types';
import { Mascot } from './Mascot';
import { ACTS, actOfTool } from './thinking';
import type { Act } from './thinking';

const QUIET = new Set(['plan', 'think', 'use_skill']);

export function AvatarPet({ steps, live, hasText, width = 28 }: { steps: AssistantStep[]; live: boolean; hasText: boolean; width?: number }) {
  if (!live) return <Mascot width={width} />;
  const run = [...steps].reverse().find((s) => s.status === 'running' && !QUIET.has(s.tool));
  const act: Act = run ? actOfTool(run.tool) : hasText ? 'write' : 'scratch';
  return <Mascot width={width} act={act} title={ACTS[act].say} />;
}
