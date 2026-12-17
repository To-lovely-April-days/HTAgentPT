// 出图核对：每次改完都按规矩查一遍。分两组：
// · 图本身对不对：调节阀有没有控制器、控制器有没有阀、泵有没有来路、仪表装没装在图上有的东西上、位号重没重；
// · 危险工艺的安全控制（硝化、氯化、加氢等列入《重点监管危险化工工艺目录》的）：温度报警联锁、进料控制联锁、
//   紧急切断、紧急冷却 / 淬灭、安全泄放、冷却介质监测。硝化另外看硝化剂流量控制。
// 只说图上有没有画，不替人判断够不够：缺的标「要确认」，由人决定补不补。
import type { D } from '../util';
import { s } from '../util';
import type { Pid } from './pidEdit';
import { eqKind } from './pidEdit';
import { isActuated, isReliefValve, isUtility, parseTag, targetsOf } from './pidLayout';

export type Sel = { k: 'eq'; tag: string } | { k: 'line'; i: number } | { k: 'inst'; i: number } | null;
export interface CheckItem { ok: boolean; title: string; detail: string; sel?: Sel }
export interface CheckResult { process: string; hazard: CheckItem[]; basic: CheckItem[] }

const HAZ: [RegExp, string][] = [
  [/硝化|nitrat/i, '硝化'], [/氯化|chlorinat/i, '氯化'], [/氟化|fluorinat/i, '氟化'], [/加氢|氢化|hydrogenat/i, '加氢'],
  [/重氮|diazo/i, '重氮化'], [/过氧化|peroxid/i, '过氧化'], [/磺化|sulfonat/i, '磺化'], [/氧化|oxidat/i, '氧化'],
  [/聚合|polymeri/i, '聚合'], [/烷基化|alkylat/i, '烷基化'], [/胺基化|氨基化|aminat/i, '胺基化'], [/偶氮|azo/i, '偶氮化'],
];
/** 图上是哪类危险工艺：先看 process，再看标题和设备名。 */
export function hazardOf(p: Pid, title = ''): string {
  const text = [s(p.process), title, s(p.title), ...p.equipment.map((e) => s(e.label))].join(' ');
  return HAZ.find(([re]) => re.test(text))?.[1] ?? '';
}

export function checkPid(p: Pid, title = ''): CheckResult {
  const eqTags = new Set(p.equipment.map((e) => s(e.tag)));
  const lineIds = new Set(p.lines.map((l) => s(l.id)).filter(Boolean));
  const insts = p.instruments.map((x, i) => ({ x, i, ...parseTag(s(x.tag)) }));
  const valves = p.lines.flatMap((l, li) => (l.valves as D[]).map((v) => ({ v, li, tag: s(v.tag).toUpperCase() })));
  const signalled = new Set(insts.flatMap((x) => targetsOf(x.x.signal_to)));
  for (const il of p.interlocks) for (const t of targetsOf(Array.isArray(il.effects) ? (il.effects as unknown[]).map(s).join(',') : il.effects)) signalled.add(t);
  const basic: CheckItem[] = [];
  const add = (list: CheckItem[], ok: boolean, title: string, detail: string, sel?: Sel) => list.push({ ok, title, detail, sel });

  // 调节阀 ↔ 控制器
  const orphanValves = valves.filter((v) => isActuated(v.v) && v.tag && !signalled.has(v.tag));
  add(basic, orphanValves.length === 0, '调节阀、切断阀都有信号来源',
    orphanValves.length ? `${orphanValves.map((v) => v.tag).join('、')} 没有仪表或联锁接过来` : `${valves.filter((v) => isActuated(v.v)).length} 台都接上了`,
    orphanValves[0] ? { k: 'line', i: orphanValves[0].li } : undefined);
  const valveTags = new Set(valves.map((v) => v.tag).filter(Boolean));
  const ctrlNoValve = insts.filter((x) => /C/.test(x.fn.slice(1)) && !targetsOf(x.x.signal_to).some((t) => valveTags.has(t)));
  add(basic, ctrlNoValve.length === 0, '控制回路有执行的阀',
    ctrlNoValve.length ? `${ctrlNoValve.map((x) => s(x.x.tag)).join('、')} 的信号没去到图上的阀` : '控制器都接到阀上', ctrlNoValve[0] ? { k: 'inst', i: ctrlNoValve[0].i } : undefined);
  // 泵有来路
  const dryPumps = p.equipment.filter((e) => eqKind(e) === 'pump' && !p.lines.some((l) => s(l.to) === s(e.tag)));
  add(basic, dryPumps.length === 0, '泵入口有来路', dryPumps.length ? `${dryPumps.map((e) => s(e.tag)).join('、')} 没有接进口管线` : '都接上了',
    dryPumps[0] ? { k: 'eq', tag: s(dryPumps[0].tag) } : undefined);
  // 仪表装在哪
  const lost = insts.filter((x) => s(x.x.on) && !eqTags.has(s(x.x.on)) && !lineIds.has(s(x.x.on)));
  add(basic, lost.length === 0, '仪表都装在图上的设备或管线上', lost.length ? `${lost.map((x) => `${s(x.x.tag)}（${s(x.x.on)}）`).join('、')} 找不到装的位置` : `${insts.length} 块仪表`,
    lost[0] ? { k: 'inst', i: lost[0].i } : undefined);
  // 位号不重复
  const tags = [...p.equipment.map((e) => s(e.tag)), ...p.instruments.map((x) => s(x.tag)), ...valves.map((v) => v.tag)].filter(Boolean).map((t) => t.toUpperCase());
  const dup = [...new Set(tags.filter((t, i) => tags.indexOf(t) !== i))];
  add(basic, dup.length === 0, '位号不重复', dup.length ? `${dup.join('、')} 用了不止一次` : '没有重号');
  // 没接管线的设备
  const alone = p.equipment.filter((e) => !p.lines.some((l) => s(l.from) === s(e.tag) || s(l.to) === s(e.tag)));
  add(basic, alone.length === 0, '设备都接上了管线', alone.length ? `${alone.map((e) => s(e.tag)).join('、')} 没有管线` : '都接上了', alone[0] ? { k: 'eq', tag: s(alone[0].tag) } : undefined);

  const process = hazardOf(p, title);
  const hazard: CheckItem[] = [];
  if (process) {
    const reactors = p.equipment.filter((e) => ['reactor', 'microreactor', 'tubular'].includes(eqKind(e)));
    const rTags = new Set(reactors.map((e) => s(e.tag)));
    const intoR = p.lines.map((l, i) => ({ l, i })).filter(({ l }) => rTags.has(s(l.to)) && !isUtility(l));
    const intoRIds = new Set(intoR.map(({ l }) => s(l.id)).filter(Boolean));
    const onR = (x: { x: D }) => rTags.has(s(x.x.on));
    const list = (xs: { x: D }[]) => xs.map((x) => s(x.x.tag)).join('、');
    const firstR = reactors[0] ? { k: 'eq' as const, tag: s(reactors[0].tag) } : undefined;

    const tAlarm = insts.filter((x) => onR(x) && x.fn.startsWith('T') && /[AZ]/.test(x.fn.slice(1)));
    const tInter = tAlarm.filter((x) => /Z/.test(x.fn) || targetsOf(x.x.signal_to).some((t) => /^(XV|SDV|ESDV)/.test(t)) || p.interlocks.some((il) => targetsOf(Array.isArray(il.causes) ? (il.causes as unknown[]).map(s).join(',') : il.causes).includes(s(x.x.tag).toUpperCase())));
    add(hazard, tAlarm.length > 0 && tInter.length > 0, '反应温度报警和联锁', tAlarm.length ? (tInter.length ? `${list(tAlarm)}，联锁 ${list(tInter)}` : `${list(tAlarm)} 只有报警，没接联锁`) : '反应器上没有温度报警', firstR);

    const feedCtl = insts.filter((x) => x.fn.startsWith('F') && /C/.test(x.fn) && (intoRIds.has(s(x.x.on)) || targetsOf(x.x.signal_to).some((t) => valves.some((v) => v.tag === t && intoR.some((r) => r.i === v.li)))));
    add(hazard, feedCtl.length > 0, process === '硝化' ? '进料流量控制（含硝化剂 / 混酸）' : '进料流量控制', feedCtl.length ? list(feedCtl) : '进反应器的管线上没有流量控制', intoR[0] ? { k: 'line', i: intoR[0].i } : firstR);

    const cut = valves.filter((v) => /^(XV|SDV|ESDV)/.test(v.tag) && intoR.some((r) => r.i === v.li));
    add(hazard, cut.length > 0, '进料紧急切断', cut.length ? cut.map((v) => v.tag).join('、') : '进料管线上没有切断阀（XV / SDV）', intoR[0] ? { k: 'line', i: intoR[0].i } : firstR);

    const quench = p.lines.map((l, i) => ({ l, i })).filter(({ l }) => /淬灭|猝灭|quench|紧急冷却|急冷/i.test(`${s(l.label)} ${s(l.id)}`));
    const quenchEq = p.equipment.filter((e) => /淬灭|猝灭|quench|急冷/i.test(`${s(e.label)} ${s(e.type)}`));
    add(hazard, quench.length + quenchEq.length > 0, '紧急冷却 / 淬灭',
      quench.length + quenchEq.length ? [...quenchEq.map((e) => s(e.tag)), ...quench.map(({ l }) => s(l.id) || s(l.label))].join('、') : '没看到淬灭或紧急冷却', firstR);

    const relief = valves.filter((v) => isReliefValve(v.v) && rTags.has(s(p.lines[v.li]?.from)));
    add(hazard, relief.length > 0, '安全泄放', relief.length ? relief.map((v) => `${v.tag || '泄放'} → ${s(p.lines[v.li]?.to) || s(p.lines[v.li]?.label) || '泄放'}`).join('、') : '反应器上没有安全阀或爆破片', firstR);

    const pAlarm = insts.filter((x) => onR(x) && x.fn.startsWith('P') && /[AZ]/.test(x.fn.slice(1)));
    add(hazard, pAlarm.length > 0, '反应压力报警', pAlarm.length ? list(pAlarm) : '反应器上没有压力报警', firstR);

    const util = p.lines.map((l, i) => ({ l, i })).filter(({ l }) => isUtility(l) && (rTags.has(s(l.to)) || rTags.has(s(l.from))));
    const utilIds = new Set(util.map(({ l }) => s(l.id)).filter(Boolean));
    const coolMon = insts.filter((x) => utilIds.has(s(x.x.on)) && /^[FT]/.test(x.fn));
    add(hazard, coolMon.length > 0, process === '硝化' ? '冷却介质流量报警' : '冷却 / 加热介质监测',
      util.length ? (coolMon.length ? list(coolMon) : `${util.map(({ l }) => s(l.id)).join('、')} 上没有流量或温度仪表`) : '反应器没有画冷却介质管线', util[0] ? { k: 'line', i: util[0].i } : firstR);

    const level = p.equipment.filter((e) => eqKind(e) === 'separator' && !insts.some((x) => s(x.x.on) === s(e.tag) && x.fn.startsWith('L')));
    if (p.equipment.some((e) => eqKind(e) === 'separator'))
      add(hazard, level.length === 0, '分相器界面控制', level.length ? `${level.map((e) => s(e.tag)).join('、')} 没有液位 / 界面计` : '都有界面计', level[0] ? { k: 'eq', tag: s(level[0].tag) } : undefined);
  }
  return { process, hazard, basic };
}
