// 管道仪表图（PID）的排版：模型只给设备、管线、阀门、仪表，这里算出每样东西画在哪。
// 规矩（按设计院的画法）：
// · 设备按流程先后从左往右分列；同一步的几台（几路原料罐）在一列里上下排；泵放在给它供料的罐的右下方。
// · 一排太宽就折成几排，整张接近 A3 横版（宽:高 ≈ 1.41），打印出来字看得清。
// · 管线只走横竖，从设备管口接出，自动绕开设备、文字和别的管口；尽量少拐弯、少和别的管线交叉，平行的管线之间留空。
// · 冷却水、蒸汽这类公用工程从设备下方进、上方出；安全阀、爆破片装在设备顶上；没接到别处的一头画接续标记，放在管口旁边。
// · 仪表按位号字母定画法（带 C 的进 DCS，只有 I、T 的就地），模型给了「装在哪」就按它给的；联锁画菱形，虚线接到测点和切断阀。
// · 人在画图栏里拖过的设备按拖到的位置放（data.pos），其余照规矩排，管线每次重新走。
// 图小（几台到二三十台设备），用确定的规则排、网格上找路，不引排版库：内网离线部署，少一个依赖。
import type { D } from '../util';
import { list, s } from '../util';

export type EqKind = 'reactor' | 'microreactor' | 'tubular' | 'vessel' | 'separator' | 'column' | 'tank' | 'exchanger' | 'pump' | 'compressor' | 'filter' | 'mixer' | 'valve';
export type Dir = 'l' | 'r' | 'u' | 'd';
export interface Pt { x: number; y: number }
export interface Rect { x1: number; y1: number; x2: number; y2: number }

export interface Eq {
  id: string; label: string; kind: EqKind; sub: string; spec: string;
  x: number; y: number; w: number; h: number; ry: number;   // 中心、本体宽高、封头高
  top: number; bottom: number; left: number; right: number;  // 本体外缘（含封头）
  crown: number; foot: number;                               // 最高点（电机）、最低点（支腿）
}
export interface Nozzle { x: number; y: number; dir: Dir; len: number; name?: string; utility?: string; eq?: string; line?: number }
export interface ValvePlace { type: string; tag: string; x: number; y: number; vertical: boolean; flow: Dir; actuated: boolean; line: number }
export interface Relief { tag: string; x: number; y: number; line: number; rupture: boolean }
export interface Arrow { x: number; y: number; d: Dir }
export interface Text { x: number; y: number; text: string; anchor: 'start' | 'middle' | 'end'; rotate?: boolean; size?: number; gray?: boolean; bold?: boolean }
export interface OffPage { x: number; y: number; text: string; tip: 'l' | 'r'; line: number }
export interface Bubble { tag: string; fn: string; num: string; loc: 'field' | 'panel' | 'dcs'; x: number; y: number; inst: number }
export interface Diamond { tag: string; x: number; y: number }
export interface Wire { d: string; signal: boolean }
export interface Run { id: string; path: Pt[]; line: number; utility: boolean }

export interface PidLayout {
  width: number; height: number;
  eqs: Eq[]; runs: Run[]; nozzles: Nozzle[]; valves: ValvePlace[]; reliefs: Relief[]; arrows: Arrow[];
  texts: Text[]; offpages: OffPage[]; bubbles: Bubble[]; diamonds: Diamond[]; wires: Wire[];
  area: Rect;   // 图框里画图的区域（标题栏、说明另算）
}

// ── 设备 ────────────────────────────────────────────
export function kindOf(t: string): EqKind {
  const x = t.toLowerCase();
  if (/^(reactor|microreactor|tubular|vessel|separator|column|tank|exchanger|pump|compressor|filter|mixer|valve)$/.test(x)) return x as EqKind;
  if (/micro|微通道|微反|板式反应|连续流反应/.test(x)) return 'microreactor';
  if (/tubular|coil|delay|管式|延时|停留|盘管反应|管道反应/.test(x)) return 'tubular';
  if (/react|釜|反应/.test(x)) return 'reactor';
  if (/column|tower|塔/.test(x)) return 'column';
  if (/separator|decant|settl|分相|分层|分液|分离器|沉降/.test(x)) return 'separator';
  if (/exchang|heater|cooler|condens|reboil|换热|加热|冷却器|冷凝|再沸/.test(x)) return 'exchanger';
  if (/compress|压缩|风机|fan|blower/.test(x)) return 'compressor';
  if (/pump|泵/.test(x)) return 'pump';
  if (/mix|quench|混合|淬灭|猝灭/.test(x)) return 'mixer';
  if (/tank|储罐|储槽|贮/.test(x)) return 'tank';
  if (/filter|过滤/.test(x)) return 'filter';
  if (/^valve|阀$/.test(x)) return 'valve';
  return 'vessel';
}
/** 设备类型的中文名（画图栏的类型下拉、图形库用）。 */
export const KIND_NAMES: [EqKind, string][] = [
  ['vessel', '立式容器'], ['tank', '储罐'], ['reactor', '搅拌釜'], ['microreactor', '微通道反应器'], ['tubular', '管式 / 延时管'],
  ['mixer', '静态混合器'], ['separator', '分相器'], ['column', '塔'], ['exchanger', '换热器'], ['filter', '过滤器'],
  ['pump', '泵'], ['compressor', '压缩机 / 风机'],
];
/** 换热器的壳程介质：按类型写在管口旁。 */
function shellSide(t: string): [string, string] {
  const x = t.toLowerCase();
  if (/heater|加热|预热|reboil|再沸/.test(x)) return ['热媒进', '热媒出'];
  if (/cooler|condens|冷却|冷凝/.test(x)) return ['冷却水进', '冷却水出'];
  return ['壳程进', '壳程出'];
}

const DIM: Record<EqKind, [number, number, number]> = {   // 本体宽、高、封头高
  reactor: [150, 240, 30], microreactor: [210, 76, 0], tubular: [190, 64, 0], vessel: [120, 208, 20], separator: [220, 90, 0],
  column: [96, 396, 16], tank: [170, 170, 0], exchanger: [244, 64, 0],
  pump: [44, 44, 0], compressor: [64, 64, 0], filter: [84, 162, 0], mixer: [110, 34, 0], valve: [40, 26, 0],
};
export const vertical = (k: EqKind) => k === 'reactor' || k === 'vessel' || k === 'column' || k === 'filter' || k === 'tank';
/** 能直接插进一条管线里的设备（从图形库拖到管线上就接进去）。 */
export const inline = (k: EqKind) => k === 'mixer' || k === 'exchanger' || k === 'microreactor' || k === 'tubular' || k === 'filter' || k === 'pump' || k === 'compressor';

const G = 10;   // 走线网格
const snap = (v: number) => Math.round(v / G) * G;
/** 离心泵（draw.io 图形镜像后）：缩放 s，泵壳圆心在 x + cx，出口短管中心在 x + 10、管口顶在 y - top。 */
export const PUMP = { s: 22 / 30, cx: 10 - 20 * (22 / 30), top: 40 * (22 / 30) };
/** 搅拌釜的夹套（draw.io「Jacketed Mixing Vessel」）：从本体上缘往下 65/130 处开始，往外伸出本体宽的 1/8，往下伸出本体高的 9.5/130。 */
export const jacket = (e: Eq) => ({ y: e.top + (e.bottom - e.top) * 65 / 130, w: e.w / 8, below: (e.bottom - e.top) * 9.5 / 130 });
const LABEL = 90;   // 设备下方位号、名称、规格三行占的高（上面空出一条走线的道：底部出口先往下、再拐弯）

/** 设备下方文字的起点：底部有管口的设备，文字往下让出一条走线的道。 */
export const labelTop = (e: Eq) => e.foot + (e.kind === 'pump' || e.kind === 'compressor' || e.kind === 'valve' ? 0 : 28);

export function makeEq(id: string, label: string, type: string, spec: string, x: number, y: number): Eq {
  const kind = kindOf(type || label || id);
  const [w, h, ry] = DIM[kind];
  const top = y - h / 2 - ry, bottom = y + h / 2 + ry;
  const crown = kind === 'reactor' ? top - (bottom - top) * 35 / 130 : kind === 'exchanger' ? top - 42 : top - 16;
  const foot = kind === 'vessel' || kind === 'separator' ? bottom + 28 : kind === 'reactor' ? bottom + (bottom - top) * 9.5 / 130 + 4
    : kind === 'exchanger' ? bottom + 46 : kind === 'pump' ? y + h / 2 + 12 : bottom + 16;
  return { id, label, kind, sub: type, spec, x, y, w, h, ry, top, bottom, left: x - w / 2, right: x + w / 2, crown, foot };
}

// ── 小工具 ──────────────────────────────────────────
const hit = (a: Rect, b: Rect) => a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
/** 窄体字的宽度估算：中文 1 个字宽，字母数字约 0.56。 */
export const textW = (t: string, size = 11) => [...t].reduce((w, c) => w + (/[　-鿿＀-￯]/.test(c) ? size : size * 0.56), 0);

const RELIEF = /safety|relief|rupture|psv|prv|安全|泄放|爆破/i;
const ACTUATED = /control|调节|on.?off|switch|切断|开关|actuat|电动|气动|紧急/i;
export const isReliefValve = (v: D) => RELIEF.test(s(v.type)) || /^(PSV|PRV|RD|BD)/i.test(s(v.tag));
export const isActuated = (v: D) => ACTUATED.test(s(v.type)) || /^(TV|FV|LV|PV|XV|SDV|ESDV|TCV|FCV|LCV|PCV|HV|FFV)/i.test(s(v.tag));
const UTIL = /^(CWS|CWR|CW|RWS|RWR|RW|CHWS|CHWR|BRS|BRR|LS|MS|HS|SC|LC|IA|PA|N|NG|HWS|HWR|HW|BW|DW|SW|CS|CR|HO|HOS|HOR|LO)$/;
const UTIL_TEXT = /冷却水|循环水|冷冻|冷媒|蒸汽|导热油|氮气|仪表风|热水|载冷|冷却介质|热媒/;
/** 公用工程管线：按介质代号（管线号第一段）或说明认。 */
export const isUtility = (l: D) => l.utility === true || UTIL.test((/^([A-Za-z]+)[-\s]/.exec(s(l.id))?.[1] ?? '').toUpperCase()) || UTIL_TEXT.test(s(l.label));
/** 信号去向可以写几个：「XV-101、XV-102」。 */
export const targetsOf = (v: unknown) => s(v).split(/[,，、;；/\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);

/** 仪表位号拆成字母和编号；按字母定装在哪（模型给了 location 就用它的）。 */
export function parseTag(tag: string): { fn: string; num: string } {
  const m = /^([A-Za-z]+)[-_\s]?(.*)$/.exec(tag.trim());
  return m ? { fn: m[1].toUpperCase(), num: m[2] || '' } : { fn: tag, num: '' };
}
export function locOf(fn: string, given: string): Bubble['loc'] {
  const g = given.toLowerCase();
  if (/dcs|控制系统/.test(g)) return 'dcs';
  if (/panel|盘|控制室/.test(g)) return 'panel';
  if (/field|local|就地|现场/.test(g)) return 'field';
  const rest = fn.slice(1);
  return /[CAYZ]/.test(rest) ? 'dcs' : 'field';
}

// ── 网格找路 ────────────────────────────────────────
const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];   // r l d u
const DIRS: Dir[] = ['r', 'l', 'd', 'u'];
const di = (d: Dir) => DIRS.indexOf(d);
const opp = (d: Dir): Dir => (d === 'l' ? 'r' : d === 'r' ? 'l' : d === 'u' ? 'd' : 'u');

class Router {
  nx: number; ny: number;
  block: Uint8Array; occH: Uint8Array; occV: Uint8Array; corner: Uint8Array; near: Uint8Array;
  constructor(w: number, h: number) {
    this.nx = Math.ceil(w / G) + 1; this.ny = Math.ceil(h / G) + 1;
    const n = this.nx * this.ny;
    this.block = new Uint8Array(n); this.occH = new Uint8Array(n); this.occV = new Uint8Array(n); this.corner = new Uint8Array(n); this.near = new Uint8Array(n);
  }
  idx(x: number, y: number) { return Math.round(y / G) * this.nx + Math.round(x / G); }
  /** 把一块地方标成不能走（设备、文字、接续标记）；外面一圈标成「靠近」，走线尽量离开一点。 */
  rect(r: Rect, pad = 1) {
    const i1 = Math.max(0, Math.floor(r.x1 / G)), i2 = Math.min(this.nx - 1, Math.ceil(r.x2 / G));
    const j1 = Math.max(0, Math.floor(r.y1 / G)), j2 = Math.min(this.ny - 1, Math.ceil(r.y2 / G));
    for (let j = Math.max(0, j1 - pad); j <= Math.min(this.ny - 1, j2 + pad); j++)
      for (let i = Math.max(0, i1 - pad); i <= Math.min(this.nx - 1, i2 + pad); i++) {
        const k = j * this.nx + i;
        if (i >= i1 && i <= i2 && j >= j1 && j <= j2) this.block[k] = 1; else this.near[k] = 1;
      }
  }
  point(x: number, y: number, v = 1) { const k = this.idx(x, y); if (k >= 0 && k < this.block.length) this.block[k] = v; }
  /** 走好的一条管线记进网格：顺着走的格子别的线不能再顺着走，拐角处不能再穿。 */
  mark(path: Pt[]) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const horiz = a.y === b.y;
      const n = Math.round(Math.abs(horiz ? b.x - a.x : b.y - a.y) / G);
      for (let k = 0; k <= n; k++) {
        const x = horiz ? a.x + Math.sign(b.x - a.x) * k * G : a.x, y = horiz ? a.y : a.y + Math.sign(b.y - a.y) * k * G;
        const c = this.idx(x, y);
        if (c < 0 || c >= this.block.length) continue;
        if (horiz) this.occH[c] = 1; else this.occV[c] = 1;
      }
    }
    for (let i = 0; i < path.length; i++) { const c = this.idx(path[i].x, path[i].y); if (c >= 0 && c < this.corner.length) this.corner[c] = 1; }
  }
  /** 从 a 出发（先朝 ad 方向走），到 b（最后一步朝 bd 方向进去）。找不到返回 null。 */
  route(a: Pt, ad: Dir, b: Pt, bd: Dir): Pt[] | null {
    const { nx, ny } = this;
    const si = Math.round(a.x / G), sj = Math.round(a.y / G), ti = Math.round(b.x / G), tj = Math.round(b.y / G);
    if (si < 0 || sj < 0 || si >= nx || sj >= ny || ti < 0 || tj < 0 || ti >= nx || tj >= ny) return null;
    const N = nx * ny * 4;
    const g = new Float32Array(N).fill(Infinity);
    const from = new Int32Array(N).fill(-1);
    const heap: number[] = [], hf: number[] = [];
    const push = (st: number, f: number) => {
      heap.push(st); hf.push(f);
      let i = heap.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (hf[p] <= hf[i]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; [hf[p], hf[i]] = [hf[i], hf[p]]; i = p; }
    };
    const pop = () => {
      const top = heap[0];
      const lh = heap.pop()!, lf = hf.pop()!;
      if (heap.length) {
        heap[0] = lh; hf[0] = lf;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && hf[l] < hf[m]) m = l;
          if (r < heap.length && hf[r] < hf[m]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]]; [hf[m], hf[i]] = [hf[i], hf[m]]; i = m;
        }
      }
      return top;
    };
    const h = (i: number, j: number) => Math.abs(i - ti) + Math.abs(j - tj);
    const s0 = (sj * nx + si) * 4 + di(ad);
    g[s0] = 0; push(s0, h(si, sj));
    const goalDir = di(bd);
    let found = -1, guard = 0;
    while (heap.length && guard++ < 400000) {
      const st = pop();
      const d = st & 3, c = st >> 2, i = c % nx, j = (c / nx) | 0;
      if (i === ti && j === tj && d === goalDir) { found = st; break; }
      const gc = g[st];
      for (let nd = 0; nd < 4; nd++) {
        if ((d ^ 1) === nd) continue;   // 不掉头（r/l、d/u 两两成对）
        const ni = i + DX[nd], nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const nc = nj * nx + ni;
        const goal = ni === ti && nj === tj;
        if (this.block[nc] && !goal) continue;
        const horiz = nd < 2;
        if (horiz ? this.occH[nc] : this.occV[nc]) continue;
        let cost = 1;
        if (nd !== d) { if (this.corner[c] || this.occH[c] || this.occV[c]) continue; cost += 7; }
        if (horiz ? this.occV[nc] : this.occH[nc]) { if (this.corner[nc]) continue; cost += 9; }
        if (horiz) { if (this.occH[nc - nx] || this.occH[nc + nx]) cost += 3; }
        else if (this.occV[nc - 1] || this.occV[nc + 1]) cost += 3;
        if (this.near[nc]) cost += 1.5;
        const ns = nc * 4 + nd, ng = gc + cost;
        if (ng < g[ns]) { g[ns] = ng; from[ns] = st; push(ns, ng + h(ni, nj)); }
      }
    }
    if (found < 0) return null;
    const cells: Pt[] = [];
    for (let st = found; st >= 0; st = from[st]) { const c = st >> 2; cells.push({ x: (c % nx) * G, y: ((c / nx) | 0) * G }); }
    return cells.reverse();
  }
}

// ── 排版 ────────────────────────────────────────────
interface EqIn { id: string; label: string; type: string; spec: string }
interface LineIn { id: string; from: string; to: string; size: string; label: string; valves: D[]; utility: boolean; relief: boolean; li: number }

/** 设备下方第三行的规格：材质 · 操作温度 / 压力。 */
function specOf(e: D): string {
  const op = [s(e.op_t) || s(e.T), s(e.op_p) || s(e.P)].filter(Boolean).join(' / ');
  return [s(e.material), op].filter(Boolean).join(' · ');
}

export function layoutPid(d: D): PidLayout {
  const lines: LineIn[] = list(d.lines).map((l, li) => {
    const valves = list(l.valves);
    return { id: s(l.id), from: s(l.from), to: s(l.to), size: s(l.size), label: s(l.label) || s(l.to_label), valves, utility: isUtility(l), relief: !!s(l.from) && valves.some(isReliefValve), li };
  });
  const eqIn: EqIn[] = list(d.equipment).map((e) => ({ id: s(e.tag) || s(e.id), label: s(e.label), type: s(e.type), spec: specOf(e) })).filter((e) => e.id);
  for (const l of lines) for (const v of [l.from, l.to]) if (v && !eqIn.some((e) => e.id === v)) eqIn.push({ id: v, label: '', type: '', spec: '' });
  const kindById = new Map(eqIn.map((e) => [e.id, kindOf(e.type || e.label || e.id)]));

  // 1. 先后顺序：按工艺管线分层（回流边不算）；泵跟着给它供料的罐，算同一步
  const ids = eqIn.map((e) => e.id);
  const proc = lines.filter((l) => l.from && l.to && l.from !== l.to && !l.utility);
  const parentOf = new Map<string, string>();
  for (const id of ids) {
    if (kindById.get(id) !== 'pump') continue;
    const ins = proc.filter((l) => l.to === id);
    const p = ins[0]?.from;
    if (ins.length === 1 && p && kindById.get(p) !== 'pump' && kindById.get(p) !== 'compressor') parentOf.set(id, p);
  }
  const out = new Map(ids.map((i) => [i, [] as string[]]));
  for (const l of proc) out.get(l.from)?.push(l.to);
  const back = new Set<string>(), state = new Map<string, number>();
  const dfs = (v: string) => {
    state.set(v, 1);
    for (const w of out.get(v) ?? []) { if (state.get(w) === 1) back.add(`${v}>${w}`); else if (!state.get(w)) dfs(w); }
    state.set(v, 2);
  };
  const indeg = new Map(ids.map((i) => [i, 0]));
  for (const l of proc) indeg.set(l.to, (indeg.get(l.to) ?? 0) + 1);
  for (const i of ids) if (!indeg.get(i)) dfs(i);
  for (const i of ids) if (!state.get(i)) dfs(i);
  const layer = new Map(ids.map((i) => [i, 0]));
  for (let k = 0; k < ids.length; k++)
    for (const l of proc)
      if (!back.has(`${l.from}>${l.to}`) && layer.has(l.from) && layer.has(l.to)) {
        const w = parentOf.get(l.to) === l.from ? 0 : 1;
        layer.set(l.to, Math.max(layer.get(l.to)!, layer.get(l.from)! + w));
      }

  // 2. 分列：同一层的上下排；每台占的块 = 设备 + 下方文字 + 挂着的泵
  const probe = new Map(eqIn.map((e) => [e.id, makeEq(e.id, e.label, e.type, e.spec, 0, 0)]));
  const kids = new Map<string, string[]>();
  for (const [p, par] of parentOf) kids.set(par, [...(kids.get(par) ?? []), p]);
  interface Block { id: string; l: number; r: number; above: number; below: number }
  const blockOf = (id: string): Block => {
    const e = probe.get(id)!;
    const half = Math.max(e.w / 2, 64);
    let r = half, below = labelTop(e) + LABEL - 28;
    (kids.get(id) ?? []).forEach((_, k) => {
      const px = e.w / 2 + 56 + k * 90;
      r = Math.max(r, px + 64);
      below = Math.max(below, e.foot + 120 + 34 + LABEL);
    });
    return { id, l: half, r, above: -e.crown + 10, below };
  };
  const maxLayer = Math.max(0, ...ids.filter((i) => !parentOf.has(i)).map((i) => layer.get(i)!));
  const cols: Block[][] = [];
  for (let c = 0; c <= maxLayer; c++) {
    const members = ids.filter((i) => !parentOf.has(i) && layer.get(i) === c).map(blockOf);
    if (members.length) cols.push(members);
  }
  const colW = cols.map((m) => Math.max(...m.map((b) => b.l)) + Math.max(...m.map((b) => b.r)));
  const colH = cols.map((m) => m.reduce((h, b) => h + b.above + b.below, 0) + (m.length - 1) * 50);
  const between = (a: Block[], b: Block[]) => {
    const A = new Set(a.flatMap((x) => [x.id, ...(kids.get(x.id) ?? [])])), B = new Set(b.map((x) => x.id));
    return Math.max(0, ...lines.filter((l) => A.has(l.from) && B.has(l.to)).map((l) => l.valves.length));
  };
  const gapAfter = cols.map((m, i) => (i < cols.length - 1 ? 150 + Math.min(4, between(m, cols[i + 1])) * 56 : 0));
  const hasFeed = lines.some((l) => !l.from && l.to && !l.utility);
  const HEAD = 130;   // 每排上方留给仪表的高
  const LEFT = 60 + (hasFeed ? 230 : 60), BAND_GAP = 90;

  // 3. 折行：试 1–4 排，挑最接近 A3 横版比例的
  const split = (B: number): number[][] => {
    const total = colW.reduce((a, b, i) => a + b + gapAfter[i], 0);
    const target = total / B;
    const bands: number[][] = [[]];
    let acc = 0;
    cols.forEach((_, i) => {
      const w = colW[i] + gapAfter[i];
      if (acc > 0 && acc + w / 2 > target && bands.length < B) { bands.push([]); acc = 0; }
      bands[bands.length - 1].push(i); acc += w;
    });
    return bands;
  };
  let best: number[][] = [cols.map((_, i) => i)], bestScore = Infinity;
  for (let B = 1; B <= Math.min(4, cols.length); B++) {
    const bands = split(B);
    const W = LEFT + Math.max(...bands.map((b) => b.reduce((a, i, k) => a + colW[i] + (k < b.length - 1 ? gapAfter[i] : 0), 0))) + 300;
    const H = 60 + bands.reduce((a, b) => a + HEAD + Math.max(...b.map((i) => colH[i])), 0) + (bands.length - 1) * BAND_GAP + 260;
    const score = Math.abs(Math.log(W / H / 1.414)) + (B - 1) * 0.08;
    if (score < bestScore) { bestScore = score; best = bands; }
  }

  // 4. 摆位置
  const center = new Map<string, Pt>();
  let bandTop = 60;
  for (const band of best) {
    let x = LEFT;
    const axis = bandTop + HEAD + Math.max(...band.map((i) => cols[i][0].above));
    let bandBottom = axis;
    band.forEach((ci, k) => {
      const m = cols[ci];
      const cx = x + Math.max(...m.map((b) => b.l));
      let y = axis;
      m.forEach((b, j) => {
        if (j > 0) y += b.above;
        center.set(b.id, { x: snap(cx), y: snap(y) });
        const e = probe.get(b.id)!;
        (kids.get(b.id) ?? []).forEach((p, q) => center.set(p, { x: snap(cx + e.w / 2 + 56 + q * 90), y: snap(y + e.foot + 120) }));
        y += b.below + 50;
        bandBottom = Math.max(bandBottom, y - 50);
      });
      x += colW[ci] + (k < band.length - 1 ? gapAfter[ci] : 0);
    });
    bandTop = bandBottom + BAND_GAP;
  }
  // 人拖过的：按拖到的位置；挂着的泵没单独拖过就跟着走
  const pos = (d.pos && typeof d.pos === 'object' ? d.pos : {}) as Record<string, unknown>;
  const posOf = (id: string): Pt | null => {
    const p = pos[id] as D | undefined;
    return p && typeof p.x === 'number' && typeof p.y === 'number' ? { x: snap(p.x), y: snap(p.y) } : null;
  };
  const moved = new Map<string, Pt>();
  for (const id of ids) {
    const p = posOf(id);
    if (p) { const c = center.get(id)!; moved.set(id, { x: p.x - c.x, y: p.y - c.y }); center.set(id, p); }
  }
  for (const [p, par] of parentOf) {
    const dv = moved.get(par);
    if (dv && !moved.has(p)) { const c = center.get(p)!; center.set(p, { x: c.x + dv.x, y: c.y + dv.y }); }
  }

  const eqs = eqIn.map((e) => { const c = center.get(e.id)!; return makeEq(e.id, e.label, e.type, e.spec, c.x, c.y); });
  const byId = new Map(eqs.map((e) => [e.id, e]));

  const nozzles: Nozzle[] = [];
  const runs: Run[] = [];
  const valves: ValvePlace[] = [];
  const reliefs: Relief[] = [];
  const arrows: Arrow[] = [];
  const texts: Text[] = [];
  const offpages: OffPage[] = [];
  const bubbles: Bubble[] = [];
  const diamonds: Diamond[] = [];
  const wires: Wire[] = [];
  const occupied: Rect[] = [];
  const segs: { a: Pt; b: Pt }[] = [];   // 所有管线段：放文字、仪表时也要躲开
  const onPipe = (r: Rect) => segs.some(({ a, b }) => hit(r, { x1: Math.min(a.x, b.x) - 1, y1: Math.min(a.y, b.y) - 1, x2: Math.max(a.x, b.x) + 1, y2: Math.max(a.y, b.y) + 1 }));
  const free = (r: Rect) => !occupied.some((o) => hit(o, r));
  const clear = (r: Rect) => free(r) && !onPipe(r);

  // 设备本体、支腿、电机，和下方的位号名称
  const bodyRects = (e: Eq): Rect[] => {
    const r: Rect[] = [{ x1: e.left - 4, y1: e.top - 2, x2: e.right + 4, y2: e.bottom + 2 }];
    if (e.kind === 'reactor') {
      const j = jacket(e);
      r.push({ x1: e.x - 18, y1: e.crown, x2: e.x + 18, y2: e.top }, { x1: e.left - j.w - 2, y1: j.y, x2: e.right + j.w + 2, y2: e.bottom + j.below });
    }
    if (e.kind === 'vessel' || e.kind === 'separator') {
      const inset = e.kind === 'separator' ? 40 : 12;
      r.push({ x1: e.left + inset - 12, y1: e.bottom, x2: e.left + inset + 12, y2: e.foot }, { x1: e.right - inset - 12, y1: e.bottom, x2: e.right - inset + 12, y2: e.foot });
    }
    if (e.kind === 'pump') r.push({ x1: e.x - 26, y1: e.y, x2: e.x + 26, y2: e.foot });
    if (e.kind === 'exchanger') r.push({ x1: e.left + 30, y1: e.bottom, x2: e.right - 30, y2: e.foot });
    return r;
  };
  const labelRect = (e: Eq): Rect => {
    const w = Math.max(textW(e.id, 16), textW(e.label, 13), textW(e.spec, 11), 60) / 2 + 6;
    const t = labelTop(e);
    return { x1: e.x - w, y1: t + 8, x2: e.x + w, y2: t + (e.spec ? 62 : 50) };
  };
  for (const e of eqs) {
    occupied.push(...bodyRects(e), labelRect(e));
    const t = labelTop(e);
    texts.push({ x: e.x, y: t + 26, text: e.id, anchor: 'middle', size: 16, bold: true });
    if (e.label) texts.push({ x: e.x, y: t + 46, text: e.label, anchor: 'middle', size: 13 });
    if (e.spec) texts.push({ x: e.x, y: t + 60, text: e.spec, anchor: 'middle', size: 11, gray: true });
  }

  // 管口：各方向按顺序排开，位置对齐到走线网格，短管接到本体
  const used = new Map<string, number>();
  const count = (eq: Eq, side: string) => { const k = used.get(eq.id + side) ?? 0; used.set(eq.id + side, k + 1); return k; };
  const nozzleNo = new Map<string, number>();
  const named = (eq: Eq) => eq.kind !== 'pump' && eq.kind !== 'valve' && eq.kind !== 'compressor';
  const nameNozzle = (eq: Eq) => { const k = (nozzleNo.get(eq.id) ?? 0) + 1; nozzleNo.set(eq.id, k); return `N${k}`; };
  /** 本体表面在某处的位置（管口短管接到这里）。 */
  const surface = (eq: Eq, dir: Dir, at: number): number => {
    const jk = eq.kind === 'reactor' && at >= jacket(eq).y - 2 ? jacket(eq).w : 0;   // 夹套那一段从夹套外壁接出
    if (dir === 'l') return eq.kind === 'pump' ? eq.x + PUMP.cx - 22 : eq.left - jk;
    if (dir === 'r') return eq.kind === 'pump' ? eq.x + PUMP.cx + 22 : eq.right + jk;
    if (dir === 'u') {
      if (eq.kind === 'pump') return Math.abs(at - eq.x - 10) <= 20 * PUMP.s / 2 ? eq.y - PUMP.top : eq.y - Math.sqrt(Math.max(0, 22 * 22 - (at - eq.x - PUMP.cx) ** 2));
      if (eq.kind === 'tank') return eq.top + eq.h * 20 / 90 * Math.min(1, Math.abs(at - eq.x) / (eq.w / 2));
      return eq.ry > 0 ? headY(eq, at) : eq.top;
    }
    return eq.ry > 0 ? eq.y + (eq.y - headY(eq, at)) : eq.bottom;
  };
  const nozzle = (eq: Eq, dir: Dir, at: number, line: number, name = true): Nozzle => {
    const along = dir === 'l' || dir === 'r' ? snap(at) : snap(at);
    const face = surface(eq, dir, along);
    const out = dir === 'l' ? Math.floor((face - 16) / G) * G : dir === 'r' ? Math.ceil((face + 16) / G) * G
      : dir === 'u' ? Math.floor((face - 16) / G) * G : Math.ceil((face + 16) / G) * G;
    const nz: Nozzle = dir === 'l' || dir === 'r'
      ? { x: out, y: along, dir, len: Math.abs(out - face), eq: eq.id, line }
      : { x: along, y: out, dir, len: Math.abs(out - face), eq: eq.id, line };
    if (name && named(eq)) nz.name = nameNozzle(eq);
    nozzles.push(nz);
    return nz;
  };
  const OFFS = [0, -20, 20, -40, 40, -60, 60];
  const inlet = (eq: Eq, li: number): Nozzle => {
    const k = count(eq, 'in');
    if (vertical(eq.kind)) return nozzle(eq, 'l', Math.min(eq.top + eq.ry + 40 + k * 40, eq.bottom - eq.ry - 20), li);
    if (eq.kind === 'pump') return nozzle(eq, 'l', eq.y, li);
    return nozzle(eq, 'l', eq.y + OFFS[k % OFFS.length], li);
  };
  const outlet = (eq: Eq, li: number): Nozzle => {
    const k = count(eq, 'out');
    if (vertical(eq.kind)) {
      if (k === 0) return nozzle(eq, 'd', eq.x, li);
      return nozzle(eq, 'r', Math.min(eq.y + 30 + (k - 1) * 40, eq.bottom - eq.ry - 10), li);
    }
    if (eq.kind === 'pump') return nozzle(eq, 'u', eq.x + 10, li);
    if (eq.kind === 'separator') {
      if (k === 0) return nozzle(eq, 'r', eq.y - eq.h / 4, li);              // 轻相：右上
      return nozzle(eq, 'd', eq.x + (k === 1 ? eq.w * 0.22 : -eq.w * 0.05), li);   // 重相：底部
    }
    return nozzle(eq, 'r', eq.y + OFFS[k % OFFS.length], li);
  };
  const utilIn = (eq: Eq, li: number): Nozzle => {
    const k = count(eq, 'uin');
    if (eq.kind === 'reactor') return nozzle(eq, 'r', eq.bottom - eq.ry - 24 - k * 24, li);   // 进夹套
    if (vertical(eq.kind)) return nozzle(eq, 'r', eq.bottom - eq.ry - 24 - k * 30, li);
    return nozzle(eq, 'd', eq.x - eq.w * 0.3 + k * 30, li);
  };
  const utilOut = (eq: Eq, li: number): Nozzle => {
    const k = count(eq, 'uout');
    if (eq.kind === 'reactor') return nozzle(eq, 'r', jacket(eq).y + 24 + k * 24, li);   // 出夹套
    if (vertical(eq.kind)) return nozzle(eq, 'r', eq.top + eq.ry + 24 + k * 30, li);
    return nozzle(eq, 'u', eq.x + eq.w * 0.3 - k * 30, li);
  };
  const topNozzle = (eq: Eq, li: number): Nozzle => {
    const k = count(eq, 'top');
    const dx = vertical(eq.kind) ? eq.w * 0.27 + k * 30 : eq.w * 0.15 + k * 30;
    return nozzle(eq, 'u', eq.x + dx, li);
  };

  // 每条线两头：管口 / 接续标记
  interface End { pt: Pt; dir: Dir; pre?: Pt[] }
  const plan: { l: LineIn; a: End; b: End; reliefTag?: D }[] = [];
  const OFF_W = 140;
  const placeOff = (nz: Nozzle, incoming: boolean, text: string, li: number, nValves = 0): End => {
    // 接续标记放在管口外侧，找一块空地，离开的距离够放这条线上的阀；进来的箭头朝设备，出去的箭头朝外
    const cand: [number, number][] = [];
    const room = 50 + nValves * 64;
    for (let k = 0; k < 8; k++) {
      const far = room + k * 40;
      if (nz.dir === 'l') cand.push([nz.x - far - OFF_W, nz.y], [nz.x - far - OFF_W, nz.y - 40 * (k + 1)], [nz.x - far - OFF_W, nz.y + 40 * (k + 1)]);
      if (nz.dir === 'r') cand.push([nz.x + far, nz.y], [nz.x + far, nz.y - 40 * (k + 1)], [nz.x + far, nz.y + 40 * (k + 1)]);
      if (nz.dir === 'u') cand.push([nz.x + far - 10, nz.y - 60 - k * 20], [nz.x - OFF_W - far + 10, nz.y - 60 - k * 20]);
      if (nz.dir === 'd') cand.push([nz.x - OFF_W - far + 10, nz.y + 70 + k * 20], [nz.x + far - 10, nz.y + 70 + k * 20]);
    }
    let at = cand[0];
    for (const c of cand) {
      const r = { x1: c[0] - 20, y1: c[1] - 34, x2: c[0] + OFF_W + 20, y2: c[1] + 34 };
      if (c[0] > 40 && c[1] > 50 && free(r)) { at = c; break; }
    }
    const [ox, oy] = [snap(at[0]), snap(at[1])];
    const tip: 'l' | 'r' = incoming ? (ox + OFF_W / 2 < nz.x ? 'r' : 'l') : (ox + OFF_W / 2 < nz.x ? 'l' : 'r');
    offpages.push({ x: ox, y: oy, text, tip, line: li });
    occupied.push({ x1: ox - 4, y1: oy - 18, x2: ox + OFF_W + 4, y2: oy + 18 });
    // 线接在标记靠设备的那一头
    const nearRight = ox + OFF_W / 2 < nz.x;
    return { pt: { x: nearRight ? ox + OFF_W : ox, y: oy }, dir: nearRight ? 'r' : 'l' };
  };

  for (const l of lines) {
    const a = l.from ? byId.get(l.from) : undefined;
    const b = l.to ? byId.get(l.to) : undefined;
    if (!a && !b) continue;
    if (a && l.relief) {
      // 安全阀、爆破片：设备顶上接管口，阀在立管顶上，出口横着去
      const nz = topNozzle(a, l.li);
      const rv = l.valves.find(isReliefValve)!;
      const rx = nz.x, ry = nz.y - 50;
      reliefs.push({ tag: s(rv.tag), x: rx, y: ry, line: l.li, rupture: /rupture|爆破/i.test(s(rv.type)) || /^(RD|BD)/i.test(s(rv.tag)) });
      occupied.push({ x1: rx - 12, y1: ry - 30, x2: rx + 18, y2: ry + 16 });
      runs.push({ id: '', path: [{ x: nz.x, y: nz.y }, { x: rx, y: ry + 14 }], line: l.li, utility: false });
      if (s(rv.tag)) {
        // 位号放左边；左边挨着电机（搅拌釜）就放到右上，出口管上面
        const tw = textW(s(rv.tag));
        const left: Rect = { x1: rx - 16 - tw, y1: ry - 22, x2: rx - 12, y2: ry - 6 };
        const right: Rect = { x1: rx + 19, y1: ry - 28, x2: rx + 24 + tw, y2: ry - 12 };
        const useLeft = free(left) || !free(right);
        texts.push(useLeft ? { x: rx - 14, y: ry - 10, text: s(rv.tag), anchor: 'end' } : { x: rx + 21, y: ry - 14, text: s(rv.tag), anchor: 'start' });
        occupied.push(useLeft ? left : right);
      }
      const start: End = { pt: { x: rx + 20, y: ry }, dir: 'r', pre: [{ x: rx + 14, y: ry }] };
      const end: End = b ? (() => { const t = topNozzle(b, l.li); return { pt: { x: t.x, y: t.y }, dir: 'd' as Dir }; })()
        : (() => { const o = placeOff({ x: rx + 20, y: ry, dir: 'r', len: 0 }, false, l.label || '去火炬 / 泄放总管', l.li); return { pt: o.pt, dir: opp(o.dir) }; })();
      plan.push({ l, a: start, b: end, reliefTag: rv });
      continue;
    }
    let A: End, B: End;
    if (a) { const nz = l.utility ? utilOut(a, l.li) : outlet(a, l.li); A = { pt: { x: nz.x, y: nz.y }, dir: nz.dir }; }
    else A = { pt: { x: 0, y: 0 }, dir: 'r' };
    if (b) { const nz = l.utility ? utilIn(b, l.li) : inlet(b, l.li); B = { pt: { x: nz.x, y: nz.y }, dir: opp(nz.dir) }; }
    else B = { pt: { x: 0, y: 0 }, dir: 'r' };
    if (!a && b) {
      const nz = nozzles[nozzles.length - 1];
      A = placeOff(nz, true, l.label || (l.utility ? '公用工程来' : '来自上游'), l.li, l.valves.length);
    }
    if (a && !b) {
      const nz = nozzles[nozzles.length - 1];
      const e = placeOff(nz, false, l.label || (l.utility ? '公用工程回' : '去下游'), l.li, l.valves.length);
      B = { pt: e.pt, dir: opp(e.dir) };
    }
    plan.push({ l, a: A, b: B });
  }
  // 没有任何管线接进来的设备：画出进料口（灰字），换热器画壳程两个口
  for (const e of eqs) {
    if (e.kind === 'exchanger' && !lines.some((l) => l.utility && (l.from === e.id || l.to === e.id))) {
      const [i, o] = shellSide(e.sub || e.label);
      const yt = snap(e.top - 30), yb = snap(e.bottom + 30);
      nozzles.push({ x: e.x - 70, y: yt, dir: 'u', len: e.top - yt, utility: i, eq: e.id }, { x: e.x + 70, y: yb, dir: 'd', len: yb - e.bottom, utility: o, eq: e.id });
    }
    if (!used.get(e.id + 'in') && e.kind !== 'pump' && !lines.some((l) => l.to === e.id)) {
      const nz = inlet(e, -1); nz.utility = '进料'; delete nz.name;
    }
  }

  // 立式容器的液位计先占好位置（容器右侧，上下两个取压口），管线绕开它
  const levelAt = new Map<number, { x: number; y: number; t1: number; t2: number }>();
  list(d.instruments).forEach((ins, ii) => {
    const eq = byId.get(s(ins.on));
    if (!eq || !vertical(eq.kind) || !parseTag(s(ins.tag)).fn.startsWith('L')) return;
    const k = [...levelAt.values()].filter((p) => p.x > eq.right && p.x < eq.right + 260 && p.y > eq.top && p.y < eq.bottom).length;
    const t2 = eq.bottom - eq.ry - 14 - k * 10, t1 = eq.kind === 'column' ? t2 - 110 : eq.top + eq.ry + 30 + k * 10;
    const x = snap(eq.right + 60 + k * 56), y = snap(eq.kind === 'column' ? (t1 + t2) / 2 : eq.y);
    levelAt.set(ii, { x, y, t1, t2 });
    occupied.push({ x1: eq.right, y1: t1 - 4, x2: x + 26, y2: t2 + 4 });
  });

  // 5. 走线：网格上找路，工艺线先走、公用工程后走，短的先走
  const right = Math.max(...eqs.map((e) => e.right), ...offpages.map((o) => o.x + OFF_W), 600);
  const bottom = Math.max(...eqs.map((e) => e.foot + LABEL), ...offpages.map((o) => o.y + 40), 400);
  const router = new Router(right + 300, bottom + 200);
  const occAtRoute = occupied.length;
  for (const r of occupied) router.rect(r, 1);
  for (const nz of nozzles) router.point(nz.x, nz.y);
  for (const r of runs) router.mark(r.path);
  const dist = (p: { a: End; b: End }) => Math.abs(p.a.pt.x - p.b.pt.x) + Math.abs(p.a.pt.y - p.b.pt.y);
  const order = [...plan].sort((p, q) => Number(p.l.utility) - Number(q.l.utility) || Number(!!p.reliefTag) - Number(!!q.reliefTag) || dist(p) - dist(q));
  const routed = new Map<number, Pt[]>();
  for (const p of order) {
    router.point(p.a.pt.x, p.a.pt.y, 0); router.point(p.b.pt.x, p.b.pt.y, 0);
    // 出口先直着走两格再允许拐，进口前也直着进两格：管口外不贴着本体拐弯
    const a2 = { x: p.a.pt.x + DX[di(p.a.dir)] * 2 * G, y: p.a.pt.y + DY[di(p.a.dir)] * 2 * G };
    const b2 = { x: p.b.pt.x - DX[di(p.b.dir)] * 2 * G, y: p.b.pt.y - DY[di(p.b.dir)] * 2 * G };
    router.point(a2.x, a2.y, 0); router.point(b2.x, b2.y, 0);
    const mid = router.route(a2, p.a.dir, b2, p.b.dir);
    const path = simplify([...(p.a.pre ?? []), p.a.pt, ...(mid ?? lPath(a2, b2, p.a.dir)), p.b.pt]);
    router.mark(path);
    router.point(p.a.pt.x, p.a.pt.y); router.point(p.b.pt.x, p.b.pt.y);
    routed.set(p.l.li, path);
  }
  for (const p of plan) {
    const path = routed.get(p.l.li)!;
    runs.push({ id: p.l.id, path, line: p.l.li, utility: p.l.utility });
    for (let i = 1; i < path.length; i++) segs.push({ a: path[i - 1], b: path[i] });
  }
  for (const r of runs) if (!r.id) for (let i = 1; i < r.path.length; i++) segs.push({ a: r.path[i - 1], b: r.path[i] });

  // 6. 每条线上的阀门、流向箭头、管线号
  for (const p of plan) finish(p.l, routed.get(p.l.li)!, p.reliefTag ? p.l.valves.filter((v) => v !== p.reliefTag) : p.l.valves);

  /** 一条管线上和别的管线交叉的位置（阀门、文字躲开）。 */
  function crossings(g: { a: Pt; b: Pt }): number[] {
    const isV = g.a.x === g.b.x;
    const out: number[] = [];
    for (const o of segs) {
      if ((o.a.x === o.b.x) === isV) continue;
      if (isV) {
        const y = o.a.y, x1 = Math.min(o.a.x, o.b.x), x2 = Math.max(o.a.x, o.b.x);
        if (g.a.x > x1 && g.a.x < x2 && y > Math.min(g.a.y, g.b.y) && y < Math.max(g.a.y, g.b.y)) out.push(y);
      } else {
        const x = o.a.x, y1 = Math.min(o.a.y, o.b.y), y2 = Math.max(o.a.y, o.b.y);
        if (g.a.y > y1 && g.a.y < y2 && x > Math.min(g.a.x, g.b.x) && x < Math.max(g.a.x, g.b.x)) out.push(x);
      }
    }
    return out;
  }

  function finish(l: LineIn, path: Pt[], vs: D[]) {
    const sg = path.slice(1).map((p, i) => ({ a: path[i], b: p }));
    const horiz = sg.filter((g) => g.a.y === g.b.y).sort((g1, g2) => Math.abs(g2.b.x - g2.a.x) - Math.abs(g1.b.x - g1.a.x));
    const vert = sg.filter((g) => g.a.x === g.b.x).sort((g1, g2) => Math.abs(g2.b.y - g2.a.y) - Math.abs(g1.b.y - g1.a.y));
    const marks: number[] = [];
    // 阀门：先挑够长、放上去不压着别的东西的横线，再看竖线；平均分开，离拐角、交叉点留出余量
    const len = (g: { a: Pt; b: Pt }) => Math.abs(g.b.x - g.a.x) + Math.abs(g.b.y - g.a.y);
    const roomy = (g: { a: Pt; b: Pt }) => {
      if (len(g) < 60 + vs.length * 50) return false;
      const isV = g.a.x === g.b.x, lo = Math.min(isV ? g.a.y : g.a.x, isV ? g.b.y : g.b.x) + 30, hi = lo + len(g) - 60;
      return vs.every((_, i) => {
        const t = lo + ((hi - lo) * (i + 1)) / (vs.length + 1);
        const x = isV ? g.a.x : t, y = isV ? t : g.a.y;
        return free(isV ? { x1: x - 40, y1: y - 12, x2: x + 60, y2: y + 12 } : { x1: x - 24, y1: y - 36, x2: x + 24, y2: y + 26 });
      });
    };
    const seg = horiz.find(roomy) ?? vert.find(roomy) ?? [...horiz, ...vert].sort((g1, g2) => len(g2) - len(g1))[0];
    if (seg && vs.length) {
      const isV = seg.a.x === seg.b.x;
      const [p0, p1] = isV ? [seg.a.y, seg.b.y] : [seg.a.x, seg.b.x];
      const lo = Math.min(p0, p1) + 30, hi = Math.max(p0, p1) - 30;
      const flow: Dir = isV ? (p1 > p0 ? 'd' : 'u') : (p1 > p0 ? 'r' : 'l');
      const avoid = crossings(seg);
      vs.forEach((v, i) => {
        let t = lo + ((hi - lo) * (i + 1)) / (vs.length + 1);
        for (let k = 0; k < 16 && [...avoid, ...marks].some((m) => Math.abs(m - snap(t)) < 30); k++) t += (k % 2 ? -1 : 1) * (k + 1) * 8;   // 阀宽 20，两只阀中心至少隔 30
        t = snap(t);
        const x = isV ? seg.a.x : t, y = isV ? t : seg.a.y;
        const type = s(v.type), tag = s(v.tag);
        const actuated = isActuated(v);
        valves.push({ type, tag, x, y, vertical: isV, flow, actuated, line: l.li });
        marks.push(t);
        // 竖着装的阀执行机构朝右，位号写在左边
        occupied.push(isV ? { x1: x - 9, y1: y - 12, x2: x + (actuated ? 36 : 9), y2: y + 12 } : { x1: x - 12, y1: y - (actuated ? 36 : 9), x2: x + 12, y2: y + 9 });
        if (tag) {
          const tw = textW(tag);
          const tx = isV ? x - 14 : x, ty = isV ? y + 4 : y + 24;
          texts.push({ x: tx, y: ty, text: tag, anchor: isV ? 'end' : 'middle' });
          occupied.push(isV ? { x1: tx - tw, y1: ty - 11, x2: tx, y2: ty + 2 } : { x1: tx - tw / 2, y1: ty - 11, x2: tx + tw / 2, y2: ty + 2 });
        }
      });
    }
    // 流向箭头：最长横线上找个空位；进设备前的竖线够长也画一个
    const placeArrow = (g: { a: Pt; b: Pt }, prefer: number[]) => {
      const isV = g.a.x === g.b.x;
      const [p0, p1] = isV ? [g.a.y, g.b.y] : [g.a.x, g.b.x];
      if (Math.abs(p1 - p0) < 80) return;
      const avoid = crossings(g);
      for (const f of prefer) {
        const t = p0 + (p1 - p0) * f;
        if ([...marks, ...avoid].some((m) => Math.abs(m - t) < 30)) continue;
        const x = isV ? g.a.x : t, y = isV ? t : g.a.y;
        if (!free({ x1: x - 7, y1: y - 7, x2: x + 7, y2: y + 7 })) continue;
        arrows.push({ x, y, d: isV ? (p1 > p0 ? 'd' : 'u') : (p1 > p0 ? 'r' : 'l') });
        marks.push(t);
        return;
      }
    };
    const label = [l.id, l.size].filter(Boolean).join(' ');
    if (label) placeLabelOn(horiz, vert, marks, label);
    if (horiz[0]) placeArrow(horiz[0], [0.5, 0.3, 0.7, 0.15, 0.85]);
    const last = sg[sg.length - 1];
    if (last && last !== horiz[0] && last.a.x === last.b.x) placeArrow(last, [0.5, 0.35, 0.65]);
  }

  // 管线号：在横线上找最宽的空当，放上面；放不下就放下面，再不行竖着写
  function placeLabelOn(horiz: { a: Pt; b: Pt }[], vert: { a: Pt; b: Pt }[], marks: number[], label: string) {
    const tw = textW(label);
    for (const g of horiz) {
      const x1 = Math.min(g.a.x, g.b.x) + 16, x2 = Math.max(g.a.x, g.b.x) - 16;
      const stops = [...marks, ...crossings(g)].filter((m) => m > x1 && m < x2).sort((p, q) => p - q);
      const cuts = [x1, ...stops, x2];
      const gaps = cuts.slice(1).map((c, i) => ({ a: cuts[i] + 14, b: c - 14 })).filter((x) => x.b - x.a >= tw).sort((p, q) => (q.b - q.a) - (p.b - p.a));
      for (const gp of gaps) {
        const cx = (gp.a + gp.b) / 2;
        for (const dy of [-8, 18]) {
          const r = { x1: cx - tw / 2, y1: g.a.y + dy - 10, x2: cx + tw / 2, y2: g.a.y + dy + 2 };
          if (clear(r)) { texts.push({ x: cx, y: g.a.y + dy, text: label, anchor: 'middle' }); occupied.push(r); return; }
        }
      }
    }
    for (const g of vert) {
      if (Math.abs(g.b.y - g.a.y) < tw + 30) continue;
      const cy = (g.a.y + g.b.y) / 2;
      for (const dx of [-8, 16]) {
        const r = { x1: g.a.x + dx - 12, y1: cy - tw / 2, x2: g.a.x + dx + 1, y2: cy + tw / 2 };
        if (clear(r)) { texts.push({ x: g.a.x + dx, y: cy, text: label, anchor: 'middle', rotate: true }); occupied.push(r); return; }
      }
    }
  }

  // 7. 仪表
  const valveByTag = new Map(valves.filter((v) => v.tag).map((v) => [v.tag.toUpperCase(), v]));
  const BR = 22;
  const bubbleFree = (x: number, y: number) => clear({ x1: x - BR, y1: y - BR, x2: x + BR, y2: y + BR });
  const placeBubble = (x0: number, y: number, step = 50): number => {
    for (let k = 0; k < 40; k++)
      for (const sgn of [1, -1]) {
        const x = snap(x0 + sgn * k * step / 2);
        if (bubbleFree(x, y)) return x;
      }
    return x0;
  };
  const placeNear = (x0: number, y0: number): Pt => {
    for (let r = 0; r < 12; r++)
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]]) {
        const x = snap(x0 + dx * r * 26), y = snap(y0 + dy * r * 26);
        if (bubbleFree(x, y)) return { x, y };
      }
    return { x: x0, y: y0 };
  };
  const tapUsed = new Map<string, number>();
  for (const r of occupied.slice(occAtRoute)) router.rect(r, 0);   // 走完管线后放的阀门、文字：信号线也要绕开
  const bubbleAt = new Map<string, Bubble>();
  // 信号线（虚线）也在网格上找路：绕开设备、文字，不和管线、别的信号线重叠
  const sigPath = (pre: Pt, from: Pt, fd: Dir, to: Pt, td: Dir, post: Pt): string => {
    router.point(from.x, from.y, 0); router.point(to.x, to.y, 0);
    const mid = router.route(from, fd, to, td);
    const pts = simplify([pre, ...(mid ?? lPath(from, to, fd)), post]);
    if (mid) router.mark(pts.slice(1, -1));
    return 'M' + pts.map((q) => `${q.x} ${q.y}`).join(' L');
  };
  /** 阀的执行机构顶上那一点：横着装的在上方，竖着装的在右边。 */
  const actuatorEnd = (v: ValvePlace): { to: Pt; td: Dir; post: Pt } => v.vertical
    ? { to: { x: v.x + 50, y: v.y }, td: 'l', post: { x: v.x + 34, y: v.y } }
    : { to: { x: v.x, y: Math.floor((v.y - 40) / G) * G }, td: 'd', post: { x: v.x, y: v.y - 34 } };
  const signalTo = (bx: number, by: number, v: ValvePlace) => {
    const { to, td, post } = actuatorEnd(v);
    const right = post.x >= bx;
    wires.push({ d: sigPath({ x: bx + (right ? BR : -BR), y: by }, { x: bx + (right ? 30 : -30), y: by }, right ? 'r' : 'l', to, td, post), signal: true });
  };
  list(d.instruments).forEach((ins, ii) => {
    const tag = s(ins.tag);
    if (!tag) return;
    const { fn, num } = parseTag(tag);
    const loc = locOf(fn, s(ins.location));
    const on = s(ins.on);
    const eq = byId.get(on);
    const run = runs.find((r) => r.id && r.id === on);
    const targets = targetsOf(ins.signal_to).map((t) => valveByTag.get(t)).filter((v): v is ValvePlace => !!v);
    let bx: number, by: number;
    const lv = levelAt.get(ii);
    if (eq && lv) {
      // 液位：容器右侧，上下两个取压口（位置走线前就占好了）
      bx = lv.x; by = lv.y;
      wires.push({ d: `M${eq.right} ${lv.t1} H${bx} V${by - BR + 2} M${eq.right} ${lv.t2} H${bx} V${by + BR - 2}`, signal: false });
    } else if (eq && (eq.kind === 'pump' || eq.kind === 'compressor')) {
      // 泵、压缩机上的仪表：挂在出口立管旁
      const r = runs.find((x) => lines[x.line]?.from === eq.id && x.path.length > 1 && x.path[0].x === x.path[1].x);
      const p0 = r?.path[0] ?? { x: eq.x, y: eq.top };
      by = snap(p0.y - 40);
      bx = placeBubble(p0.x - 64, by, 44);
      wires.push({ d: `M${p0.x} ${by} H${bx + (bx < p0.x ? BR - 2 : -BR + 2)}`, signal: false });
    } else if (eq) {
      // 设备上的仪表：设备正上方一排，从顶上取压 / 测温
      const k = tapUsed.get(eq.id) ?? 0; tapUsed.set(eq.id, k + 1);
      const f = [-0.27, 0.3, -0.42, 0.42, -0.12, 0.15][k % 6];
      let tx = snap(eq.x + f * eq.w);
      if (eq.kind === 'reactor' && Math.abs(tx - eq.x) < 26) tx = snap(eq.x + Math.sign(f || 1) * 30);
      by = snap(eq.crown - 40);
      bx = placeBubble(tx, by);
      const ty = surface(eq, 'u', tx);
      if (Math.abs(tx - bx) < 2) wires.push({ d: `M${tx} ${ty} V${by + BR - 2}`, signal: false });
      else wires.push({ d: `M${tx} ${ty} V${by} H${bx + (tx > bx ? BR - 2 : -BR + 2)}`, signal: false });
      occupied.push({ x1: Math.min(tx, bx) - 2, y1: by - 2, x2: Math.max(tx, bx) + 2, y2: ty });
    } else if (run) {
      // 管线上的仪表（流量计等）：放在管线上方，竖线接到管线；控制这条线上的阀就挨着阀
      const sg = run.path.slice(1).map((p, i) => ({ a: run.path[i], b: p })).filter((g) => g.a.y === g.b.y)
        .sort((g1, g2) => Math.abs(g2.b.x - g2.a.x) - Math.abs(g1.b.x - g1.a.x));
      const g = sg[0];
      const mine = targets.find((v) => v.line === run.line && !v.vertical);
      by = g ? snap(g.a.y - 76) : snap(run.path[0].y - 76);
      const x0 = mine ? mine.x - 56 : g ? (g.a.x + g.b.x) / 2 : run.path[0].x;
      bx = placeBubble(x0, by);
      if (g) {
        const lo = Math.min(g.a.x, g.b.x) + 10, hi = Math.max(g.a.x, g.b.x) - 10;
        const tx = Math.max(lo, Math.min(hi, bx));
        wires.push({ d: tx === bx ? `M${bx} ${by + BR - 2} V${g.a.y}` : `M${bx} ${by + BR - 2} V${(by + g.a.y) / 2} H${tx} V${g.a.y}`, signal: false });
        occupied.push({ x1: Math.min(tx, bx) - 2, y1: by, x2: Math.max(tx, bx) + 2, y2: g.a.y - 4 });
      }
    } else {
      const p = placeNear(80, 120); bx = p.x; by = p.y;
    }
    const b: Bubble = { tag, fn, num, loc, x: bx, y: by, inst: ii };
    bubbles.push(b);
    bubbleAt.set(tag.toUpperCase(), b);
    occupied.push({ x1: bx - BR, y1: by - BR, x2: bx + BR, y2: by + BR });
    router.rect({ x1: bx - BR, y1: by - BR, x2: bx + BR, y2: by + BR }, 0);
    for (const v of targets) signalTo(bx, by, v);
  });

  // 8. 联锁：菱形，虚线接到测点和执行的阀
  for (const il of list(d.interlocks)) {
    const tag = s(il.tag) || 'I';
    const causes = targetsOf(Array.isArray(il.causes) ? (il.causes as unknown[]).map(s).join(',') : il.causes).map((t) => bubbleAt.get(t)).filter((b): b is Bubble => !!b);
    const effects = targetsOf(Array.isArray(il.effects) ? (il.effects as unknown[]).map(s).join(',') : il.effects).map((t) => valveByTag.get(t)).filter((v): v is ValvePlace => !!v);
    const c0 = causes[0];
    const p = placeNear(c0 ? c0.x + 70 : 120, c0 ? c0.y - 60 : 120);
    diamonds.push({ tag, x: p.x, y: p.y });
    occupied.push({ x1: p.x - 22, y1: p.y - 22, x2: p.x + 22, y2: p.y + 22 });
    router.rect({ x1: p.x - 20, y1: p.y - 20, x2: p.x + 20, y2: p.y + 20 }, 0);
    // 触发的仪表从左边、上边进菱形，动作的阀从下边、右边出
    const side = (k: number, ins: boolean): [Pt, Pt, Dir] => {
      const d4: Dir = ins ? (['l', 'u'] as Dir[])[k % 2] : (['d', 'r'] as Dir[])[k % 2];
      const v = { l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1] }[d4];
      return [{ x: p.x + v[0] * 20, y: p.y + v[1] * 20 }, { x: p.x + v[0] * (30 + Math.floor(k / 2) * 0), y: p.y + v[1] * 30 }, d4];
    };
    causes.forEach((c, k) => {
      const [post, to, d4] = side(k, true);
      const right = to.x >= c.x;
      wires.push({ d: sigPath({ x: c.x + (right ? BR : -BR), y: c.y }, { x: c.x + (right ? 30 : -30), y: c.y }, right ? 'r' : 'l', to, opp(d4), post), signal: true });
    });
    effects.forEach((v, k) => {
      const [pre, from, d4] = side(k, false);
      const { to, td, post } = actuatorEnd(v);
      wires.push({ d: sigPath(pre, from, d4, to, td, post), signal: true });
    });
  }

  // 管口编号
  for (const nz of nozzles) if (nz.name) {
    const dx = nz.dir === 'l' ? 2 : nz.dir === 'r' ? -2 : 6, dy = nz.dir === 'u' ? 2 : nz.dir === 'd' ? -2 : 14;
    texts.push({ x: nz.x + dx, y: nz.y + dy, text: nz.name, anchor: nz.dir === 'l' ? 'start' : nz.dir === 'r' ? 'end' : 'start', size: 10, gray: true });
  }

  // 9. 图纸大小：内容加边，凑成 A3 横版比例（标题栏、说明在下方）
  const allX = [...eqs.map((e) => Math.max(e.right, labelRect(e).x2)), ...offpages.map((o) => o.x + OFF_W), ...bubbles.map((b) => b.x + BR), ...diamonds.map((x) => x.x + 22), ...segs.map((g) => Math.max(g.a.x, g.b.x))];
  const allY = [...eqs.map((e) => labelRect(e).y2), ...offpages.map((o) => o.y + 18), ...bubbles.map((b) => b.y + BR), ...segs.map((g) => Math.max(g.a.y, g.b.y))];
  // sheet：最小图纸大小（助手一步步画的时候按画完那张的大小，图框不跟着长）
  const minSheet = (d.sheet && typeof d.sheet === 'object' ? d.sheet : {}) as D;
  let width = Math.max(1190, Math.ceil((Math.max(400, ...allX) + 70) / 10) * 10, Number(minSheet.w) || 0);
  const areaBottom = Math.max(400, ...allY) + 30;
  let height = Math.max(Math.ceil(areaBottom + 210), Number(minSheet.h) || 0);
  if (width / height > 1.414) height = Math.ceil(width / 1.414);
  else width = Math.ceil(height * 1.414);
  return { width, height, eqs, runs, nozzles, valves, reliefs, arrows, texts, offpages, bubbles, diamonds, wires, area: { x1: 30, y1: 30, x2: width - 30, y2: height - 230 } };
}

/** 找不到路时的退路：先横后竖。 */
function lPath(a: Pt, b: Pt, ad: Dir): Pt[] {
  return ad === 'u' || ad === 'd' ? [a, { x: a.x, y: b.y }, b] : [a, { x: b.x, y: a.y }, b];
}

/** 立式容器椭圆封头上某个 x 处的高度。 */
export function headY(eq: Eq, x: number): number {
  const a = eq.w / 2, dx = Math.min(Math.abs(x - eq.x), a - 1);
  return eq.y - eq.h / 2 - eq.ry * Math.sqrt(1 - (dx * dx) / (a * a));
}

/** 去掉重复点、同一直线上的中间点。 */
function simplify(pts: Pt[]): Pt[] {
  const p = pts.filter((q, i) => i === 0 || q.x !== pts[i - 1].x || q.y !== pts[i - 1].y);
  return p.filter((q, i) => {
    if (i === 0 || i === p.length - 1) return true;
    const a = p[i - 1], b = p[i + 1];
    return !((a.x === q.x && q.x === b.x) || (a.y === q.y && q.y === b.y));
  });
}
