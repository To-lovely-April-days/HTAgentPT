// 助手思考时小人做什么：由系统正在做的事决定（调用哪个工具、有没有出字），不让模型自己演。
import type { AssistantStep } from '../../lib/types';
import type { Icon, Pose } from './sprite';

export type Act = 'scratch' | 'ponder' | 'read' | 'mag' | 'calc' | 'web' | 'oops' | 'idea' | 'write' | 'ask';

export interface ActDef { frames: [Pose, Pose]; speed: number; icon?: Icon; say: string }

// 对话框里的话：一个成语，后面半句白话说清在干什么。同一个动作停得久，每隔几秒换一句，不老是同一句
export const SAYS: Record<Act, string[]> = {
  scratch: ['深思熟虑 · 先把问题想清楚', '理清头绪 · 看看从哪儿入手', '三思而后答'],
  ponder: ['抽丝剥茧 · 一层层理清楚', '反复推敲 · 把细节想周全', '刨根问底 · 不放过疑点', '去伪存真 · 只留站得住的'],
  read: ['披沙拣金 · 翻查公司资料', '按图索骥 · 照线索找原文', '旁搜远绍 · 多翻几份资料'],
  mag: ['明察秋毫 · 仔细查一查', '一丝不苟 · 逐条核对'],
  calc: ['精打细算 · 算一算', '分毫不差 · 再核一遍数'],
  web: ['博采众长 · 上网搜一搜', '广开言路 · 看看外面怎么说'],
  oops: ['另辟蹊径 · 换个说法再查'],
  idea: ['豁然开朗！'],
  write: ['条分缕析 · 边想边写', '娓娓道来 · 正在成文'],
  ask: ['一锤定音 · 这里请您拍板'],
};

export const ACTS: Record<Act, ActDef> = {
  scratch: { frames: ['scratch1', 'scratch2'], speed: 0.45, icon: 'q', say: SAYS.scratch[0] },
  ponder: { frames: ['think', 'think'], speed: 0.5, icon: 'dots', say: SAYS.ponder[0] },
  read: { frames: ['read1', 'read2'], speed: 0.6, say: SAYS.read[0] },
  mag: { frames: ['mag1', 'mag2'], speed: 0.7, say: SAYS.mag[0] },
  calc: { frames: ['calc1', 'calc2'], speed: 0.28, say: SAYS.calc[0] },
  web: { frames: ['web1', 'web2'], speed: 0.5, icon: 'wave', say: SAYS.web[0] },
  oops: { frames: ['oops1', 'oops2'], speed: 0.4, icon: 'sweat', say: SAYS.oops[0] },
  idea: { frames: ['idea', 'idea'], speed: 0.5, icon: 'bulb', say: SAYS.idea[0] },
  write: { frames: ['write1', 'write2'], speed: 0.35, say: SAYS.write[0] },
  ask: { frames: ['think', 'think'], speed: 0.5, icon: 'q', say: SAYS.ask[0] },
};

/** 同一个动作停着时每隔多久换一句。 */
export const SAY_EVERY_MS = 4000;
const sayOf = (act: Act, now: number) => { const l = SAYS[act]; return l[Math.floor(now / SAY_EVERY_MS) % l.length]; };

const TOOL_ACT: Record<string, Act> = {
  search_documents: 'read', read_document: 'read', search_standards: 'read', search_literature: 'read',
  read_attachments: 'read', list_catalog: 'read', translate_file: 'read',
  propose_lit_task: 'read',
  make_image: 'write',
  search_prices: 'mag', query_projects: 'mag', view_image: 'mag', ocr_image: 'mag', compare_documents: 'mag',
  calculate: 'calc', convert_unit: 'calc', run_python: 'calc', cost_estimate: 'calc',
  web_search: 'web', fetch_url: 'web', chemical_info: 'web', dingtalk_org: 'web', erp_materials: 'web',
  ask_user: 'ask', inquiry_form: 'ask',
  use_skill: 'read',
  browser_open: 'web', browser_read: 'web', browser_act: 'web', browser_look: 'mag',
};

/** 这个工具对应小人的哪个动作（分头查里子代理的小人也用这个）。 */
export const actOfTool = (tool: string): Act => TOOL_ACT[tool] ?? 'read';

/** 查价格、查项目这类「查一下」后面带上具体查什么，读起来更像人话。 */
const MAG_SAY: Record<string, string> = {
  search_prices: '货比三家 · 查价格表', query_projects: '温故知新 · 翻项目台账', view_image: '明察秋毫 · 凑近看这张图',
  ocr_image: '一字一句 · 认上面的字', compare_documents: '两相对照 · 逐处比一比',
};

export const HOLD_MS = 1500;      // 一个动作至少停这么久，工具切得太快时不来回闪
export const IDEA_MS = 1200;      // 第一个字出来时「有了！」停多久
export const PONDER_AFTER = 6000; // 想了这么久还没动静就改成托腮
export const OOPS_MS = 2200;      // 一步没查到，冒汗多久

export interface Live { steps: AssistantStep[]; hasText: boolean; startedAt: number; firstTextAt: number | null; quietSince: number }

// 「0 个项目」「没有相关规范」「没读到内容」「代号不对」这类结果都算没查到
const looksEmpty = (s: AssistantStep) => s.status === 'error' || /^(0\s|没|无|空)|不对/.test(s.result ?? '');

/** 现在该做的动作，以及对话框里的那句话和关键词。 */
export function pickAct(live: Live, now: number): { act: Act; say: string; sub: string } {
  if (live.hasText) {
    const act: Act = live.firstTextAt != null && now - live.firstTextAt < IDEA_MS ? 'idea' : 'write';
    return { act, say: sayOf(act, now), sub: '' };
  }
  // 「思考」那一行一直挂着到答完，不算一个动作：看真正在调的工具
  const steps = live.steps.filter((s) => s.tool !== 'think');
  const running = [...steps].reverse().find((s) => s.status === 'running');
  if (running?.tool === 'delegate') return { act: 'ponder', say: '兵分几路 · 等各路交回来', sub: short(running.detail) };
  if (running) {
    const act = TOOL_ACT[running.tool] ?? 'read';
    const say = act === 'mag' ? MAG_SAY[running.tool] ?? ACTS.mag.say
      : running.tool === 'read_document' ? '追本溯源 · 翻开原文看' : running.tool === 'use_skill' ? '温故知新 · 翻翻经验' : sayOf(act, now);
    return { act, say, sub: short(running.detail) };
  }
  const last = steps[steps.length - 1];
  if (last && looksEmpty(last) && now - live.quietSince < OOPS_MS) return { act: 'oops', say: sayOf('oops', now), sub: '' };
  const act: Act = now - live.quietSince < PONDER_AFTER ? 'scratch' : 'ponder';
  return { act, say: sayOf(act, now), sub: '' };
}

function short(s: string | null | undefined) {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 28 ? t.slice(0, 28) + '…' : t;
}
