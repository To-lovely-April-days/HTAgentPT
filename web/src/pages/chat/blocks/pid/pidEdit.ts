// 画图栏改图用的：打开画图栏的入口，和改 PID 数据的小工具（改位号连带改引用、插设备、编号）。
// 人改和助手改都落在同一份结构化数据上（设备、管线、仪表、联锁、pos），画图栏只是另一种改法。
import { createContext, useContext } from 'react';
import type { D } from '../util';
import { list, s } from '../util';
import type { EqKind } from './pidLayout';
import { kindOf, parseTag, targetsOf } from './pidLayout';

export interface PidEditApi {
  /** 在右边画图栏打开这张图（draft = 卡片的编号）。 */
  open: (draft: string, title: string) => void;
  /** 画图栏里正开着的那张。 */
  active: string | null;
}
export const PidEditCtx = createContext<PidEditApi | null>(null);
export const usePidEdit = () => useContext(PidEditCtx);

export interface Pid {
  title?: string; project?: string; drawing_no?: string; process?: string;
  equipment: D[]; lines: D[]; instruments: D[]; interlocks: D[]; notes: string[];
  pos: Record<string, { x: number; y: number }>;
  edits: string[];
  [k: string]: unknown;
}

/** 模型给的数据形状不保证完整：整理成画图栏能放心改的样子。 */
export function normalize(d: D): Pid {
  const pos: Pid['pos'] = {};
  if (d.pos && typeof d.pos === 'object')
    for (const [k, v] of Object.entries(d.pos as D)) {
      const p = v as D;
      if (p && typeof p.x === 'number' && typeof p.y === 'number') pos[k] = { x: p.x, y: p.y };
    }
  return {
    ...d,
    equipment: list(d.equipment).map((e) => ({ ...e, tag: s(e.tag) || s(e.id) })).filter((e) => s(e.tag)),
    lines: list(d.lines).map((l) => ({ ...l, valves: list(l.valves) })),
    instruments: list(d.instruments).filter((x) => s(x.tag)),
    interlocks: list(d.interlocks),
    notes: Array.isArray(d.notes) ? (d.notes as unknown[]).map(s).filter(Boolean) : [],
    pos,
    edits: Array.isArray(d.edits) ? (d.edits as unknown[]).map(s).filter(Boolean) : [],
  };
}

const PREFIX: Record<EqKind, string> = {
  reactor: 'R', microreactor: 'R', tubular: 'R', vessel: 'V', separator: 'S', column: 'T', tank: 'V', exchanger: 'E',
  pump: 'P', compressor: 'C', filter: 'F', mixer: 'M', valve: 'V',
};
export const KIND_LABEL: Record<EqKind, string> = {
  reactor: '反应釜', microreactor: '微通道反应器', tubular: '延时管', vessel: '储罐', separator: '分相器', column: '塔', tank: '储罐',
  exchanger: '换热器', pump: '泵', compressor: '压缩机', filter: '过滤器', mixer: '静态混合器', valve: '阀',
};

/** 新设备的位号：同字母里接着编（R-101、R-102…）。 */
export function nextEqTag(p: Pid, kind: EqKind): string {
  const pre = PREFIX[kind];
  const used = p.equipment.map((e) => s(e.tag)).filter((t) => t.toUpperCase().startsWith(pre + '-')).map((t) => Number(/(\d+)/.exec(t)?.[1] ?? 0));
  return `${pre}-${used.length ? Math.max(...used) + 1 : 101}`;
}
/** 新仪表位号：编号接着最大的往下排。 */
export function nextInstTag(p: Pid, fn: string): string {
  const nums = p.instruments.map((x) => Number(/(\d+)/.exec(parseTag(s(x.tag)).num)?.[1] ?? 0));
  return `${fn}-${nums.length ? Math.max(100, ...nums) + 1 : 101}`;
}
/** 新管线号：照着已有的写法，流水号接着最大的。 */
export function nextLineId(p: Pid, like = ''): string {
  const nums = p.lines.map((l) => Number(/-(\d{3,4})(?=-|$)/.exec(s(l.id))?.[1] ?? 0));
  const n = (nums.length ? Math.max(1000, ...nums) : 1000) + 1;
  const m = /^([A-Za-z]+)-\d{3,4}(-.*)?$/.exec(like);
  return m ? `${m[1]}-${n}${m[2] ?? ''}` : `P-${n}`;
}

/** 改设备位号：管线两头、仪表、位置都跟着改。 */
export function renameEq(p: Pid, from: string, to: string): Pid {
  if (!to || from === to) return p;
  const pos = { ...p.pos };
  if (pos[from]) { pos[to] = pos[from]; delete pos[from]; }
  return {
    ...p, pos,
    equipment: p.equipment.map((e) => (s(e.tag) === from ? { ...e, tag: to } : e)),
    lines: p.lines.map((l) => ({ ...l, from: s(l.from) === from ? to : l.from, to: s(l.to) === from ? to : l.to })),
    instruments: p.instruments.map((x) => (s(x.on) === from ? { ...x, on: to } : x)),
  };
}
/** 改管线号：装在线上的仪表跟着改。 */
export function renameLine(p: Pid, i: number, to: string): Pid {
  const from = s(p.lines[i]?.id);
  return {
    ...p,
    lines: p.lines.map((l, k) => (k === i ? { ...l, id: to } : l)),
    instruments: from ? p.instruments.map((x) => (s(x.on) === from ? { ...x, on: to } : x)) : p.instruments,
  };
}
/** 改仪表位号：联锁里引用的跟着改。 */
export function renameInst(p: Pid, i: number, to: string): Pid {
  const from = s(p.instruments[i]?.tag).toUpperCase();
  const swap = (v: unknown) => targetsOf(Array.isArray(v) ? (v as unknown[]).map(s).join(',') : v).map((t) => (t === from ? to : t));
  return {
    ...p,
    instruments: p.instruments.map((x, k) => (k === i ? { ...x, tag: to } : x)),
    interlocks: p.interlocks.map((il) => ({ ...il, causes: swap(il.causes) })),
  };
}
export function removeEq(p: Pid, tag: string): Pid {
  const pos = { ...p.pos };
  delete pos[tag];
  return {
    ...p, pos,
    equipment: p.equipment.filter((e) => s(e.tag) !== tag),
    lines: p.lines.filter((l) => s(l.from) !== tag && s(l.to) !== tag),
    instruments: p.instruments.filter((x) => s(x.on) !== tag),
  };
}
export function removeLine(p: Pid, i: number): Pid {
  const id = s(p.lines[i]?.id);
  return { ...p, lines: p.lines.filter((_, k) => k !== i), instruments: id ? p.instruments.filter((x) => s(x.on) !== id) : p.instruments };
}

/** 新设备插进一条管线：原来 A→B 变成 A→新、新→B，阀门留在前一段。 */
export function splitLine(p: Pid, i: number, tag: string): Pid {
  const l = p.lines[i];
  if (!l) return p;
  const second: D = { ...l, id: nextLineId(p, s(l.id)), from: tag, valves: [] };
  const first: D = { ...l, to: tag };
  if (!s(l.from)) first.label = l.label; else delete first.label;
  if (s(l.to)) delete second.label;
  return { ...p, lines: [...p.lines.slice(0, i), first, second, ...p.lines.slice(i + 1)] };
}

/** 助手还在画的半张图：只留两头设备都已经画出来的管线、装在已有东西上的仪表，免得先冒出一堆接续标记；联锁等画完再出。 */
export function livePid(d: D): D {
  const eqs = list(d.equipment);
  const tags = new Set(eqs.map((e) => s(e.tag)));
  const has = (t: unknown) => !s(t) || tags.has(s(t));
  const lines = list(d.lines).filter((l) => has(l.from) && has(l.to));
  const ids = new Set(lines.map((l) => s(l.id)));
  const instruments = list(d.instruments).filter((i) => tags.has(s(i.on)) || ids.has(s(i.on)));
  return { ...d, equipment: eqs, lines, instruments, interlocks: [] };
}

export const eqKind = (e: D) => kindOf(s(e.type) || s(e.label) || s(e.tag));
/** 「改动记录」里一句话说改了什么。 */
export const say = {
  move: (t: string) => `移动了 ${t}`,
  field: (who: string, what: string, v: string) => (v ? `把 ${who} 的${what}改成「${v}」` : `清空了 ${who} 的${what}`),
  add: (t: string, name: string) => `加了 ${t}${name ? ' ' + name : ''}`,
  del: (t: string) => `删了 ${t}`,
};
