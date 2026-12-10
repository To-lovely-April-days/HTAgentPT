// 回答左边的小桐头像：正在做的时候跟着当前那一步换动作（翻资料、查、算、上网搜、写），做完坐回去。
// 用在有执行计划的回答上（没有计划的回答，干活时小人在回答里的「舞台」上，见 ThinkingStage）。
import type { AssistantStep } from '../../lib/types';
import { PixelSprite } from './PixelSprite';
import { ACTS, actOfTool } from './thinking';
import type { Act } from './thinking';

const QUIET = new Set(['plan', 'think', 'use_skill']);

export function AvatarPet({ steps, live, hasText, width = 28 }: { steps: AssistantStep[]; live: boolean; hasText: boolean; width?: number }) {
  if (!live) return <PixelSprite pose="idle" width={width} />;
  const run = [...steps].reverse().find((s) => s.status === 'running' && !QUIET.has(s.tool));
  const act: Act = run ? actOfTool(run.tool) : hasText ? 'write' : 'scratch';
  const def = ACTS[act];
  const two = def.frames[1] !== def.frames[0];
  return (
    <span className="ts-pet av-pet" key={act} style={{ ['--ts-speed' as string]: `${def.speed}s` }} title={def.say}>
      <PixelSprite pose={def.frames[0]} width={width} className={two ? 'ts-f1' : undefined} />
      {two && <PixelSprite pose={def.frames[1]} width={width} className="ts-f2" />}
    </span>
  );
}
