// 设备、阀门的图形：取自 draw.io 的 P&ID 图形库（jgraph/drawio v24.7.17，src/main/webapp/stencils/pid/*.xml，
// Copyright (c) JGraph Ltd，JGraph License 2.0 = Apache License 2.0 加一条：不得用于和 Atlassian Confluence / Jira 集成的应用或插件）。
// 有改动：图形描述换成 svg 路径（坐标是原图形自己的单位，画的时候再缩放到位）；止回阀的圆点和箭头填黑；气动执行机构只取膜头。
// 许可全文见 web/public/licenses/drawio-pid-stencils.txt（随前端一起发布）。微通道反应器、管式反应器、分相器 draw.io 没有，仍用自己画的。
// 这个文件由 web/scripts/pid-stencils.py 生成，改图形请改脚本，不要手改路径。

/** m：s 只描边，fs 白底描边，f 只填；dash 虚线；dark 填黑。 */
export interface SymPart { m: 's' | 'f' | 'fs'; d: string; dash?: boolean; dark?: boolean }
export interface Sym { w: number; h: number; p: SymPart[] }

export const SYM: Record<string, Sym> = {
  // 带夹套搅拌釜：draw.io「Jacketed Mixing Vessel」
  jacketed: { w: 100.17, h: 174.5, p: [
    { m: 'fs', d: 'M 10.08 100 L 0.08 110 L 0.08 145 A 50 30 0 0 0 40.08 174.5 L 46.08 165 Z M 90.08 100 L 100.08 110 L 100.08 145 A 50 30 0 0 1 60.08 174.5 L 54.08 165 Z' },
    { m: 'fs', d: 'M 10.08 50 A 40 15 0 1 1 90.08 50 L 90.08 140 A 40 25 0 1 1 10.08 140 Z' },
    { m: 'fs', d: 'M 45.08 0 L 55.08 0 L 55.08 20 L 45.08 20 Z' },
    { m: 's', d: 'M 43.08 3 L 57.08 3 M 43.08 17 L 57.08 17 M 50.08 20 L 50.08 150.5' },
    { m: 's', d: 'M 30.08 150 A 10 3 0 1 0 50.08 150 A 10 3 0 1 0 30.08 150 Z' },
    { m: 's', d: 'M 50.08 150 A 10 3 0 1 0 70.08 150 A 10 3 0 1 0 50.08 150 Z' },
  ] },
  // 立式容器（椭圆封头、支腿）：draw.io「Vessel (Dished Ends, Legs)」
  vessel: { w: 40, h: 122.69, p: [
    { m: 'fs', d: 'M 0 87.69 L 8 87.69 L 8 122.69 L 0 122.69 Z' },
    { m: 'fs', d: 'M 32 87.69 L 40 87.69 L 40 122.69 L 32 122.69 Z' },
    { m: 'fs', d: 'M 40 7.69 L 40 87.69 A 13 5 0 0 1 0 87.69 L 0 7.69 A 13 5 0 0 1 40 7.69 Z' },
    { m: 's', d: 'M 0 7.69 L 40 7.69 M 0 87.69 L 40 87.69' },
  ] },
  // 填料塔：draw.io「Tower With Packing」
  column: { w: 14, h: 97, p: [
    { m: 'fs', d: 'M 14 3.5 L 14 93.5 A 5 2.5 0 0 1 0 93.5 L 0 3.5 A 5 2.5 0 0 1 14 3.5 Z M 0 3.5 L 14 3.5 M 0 93.5 L 14 93.5 M 0 43.5 L 14 43.5 M 0 53.5 L 14 53.5 M 0 18.5 L 14 18.5 M 0 78.5 L 14 78.5 M 14 18.5 L 0 43.5 M 14 43.5 L 0 18.5 M 14 53.5 L 0 78.5 M 14 78.5 L 0 53.5' },
  ] },
  // 锥顶储罐：draw.io「Tank (Conical Roof)」
  tank: { w: 100, h: 90, p: [
    { m: 'fs', d: 'M 0 20 L 0 90 L 100 90 L 100 20 L 50 0 Z M 0 20 L 100 20' },
  ] },
  // 液体过滤器（滤袋 / 滤芯）：draw.io「Liquid Filter (Bag, Candle, Cartridge)」
  filter: { w: 50, h: 100, p: [
    { m: 'fs', d: 'M 0 0 L 50 0 L 50 100 L 0 100 Z' },
    { m: 's', d: 'M 0 20 L 50 20 M 0 80 L 50 80 M 0 40 L 15 40 L 15 60 L 35 60 L 35 40 L 50 40', dash: true },
  ] },
  // 管壳式换热器（直管）：draw.io「Heat Exchanger (Straight Tubes)」
  exchanger: { w: 100, h: 30, p: [
    { m: 'fs', d: 'M 0 0 L 100 0 L 100 30 L 0 30 Z' },
    { m: 's', d: 'M 15 0 L 15 30 M 85 0 L 85 30 M 85 7.5 L 15 7.5 M 85 15 L 15 15 M 85 22.5 L 15 22.5' },
  ] },
  // 离心泵：draw.io「Centrifugal Pump 2」
  pump: { w: 62.09, h: 77, p: [
    { m: 'fs', d: 'M 12 64 L 0 77 L 60 77 L 48 64' },
    { m: 'fs', d: 'M 25 69.4 A 30 30 0 0 1 0 40 L 0 0 L 20 0 L 20 11.55 A 30 30 0 1 1 35 69.4' },
    { m: 's', d: 'M 25 48.6 A 10 10 0 1 1 35 48.6' },
  ] },
  // 压缩机：draw.io「Compressor」
  compressor: { w: 100, h: 100, p: [
    { m: 'fs', d: 'M 0 50 A 50 50 0 1 0 100 50 A 50 50 0 1 0 0 50 Z' },
    { m: 's', d: 'M 0 0 L 14.5 14.5 M 100 0 L 85.5 14.5' },
  ] },
  // 管道静态混合器：draw.io「In-Line Static Mixer」
  mixer: { w: 100, h: 100, p: [
    { m: 'fs', d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z' },
    { m: 's', d: 'M 17.5 40 L 17.5 10 L 82.5 90 L 82.5 60' },
  ] },
  // 闸阀：draw.io「Gate Valve」
  gate: { w: 98, h: 60, p: [
    { m: 'fs', d: 'M 0 60 L 0 0 L 98 60 L 98 0 Z' },
  ] },
  // 球阀：draw.io「Ball Valve」
  ball: { w: 98, h: 60, p: [
    { m: 'fs', d: 'M 0 0 L 31.9 19.7 A 20 20 0 0 1 66.2 19.7 L 98 0 L 98 60 L 66.2 40.5 A 20 20 0 0 1 31.9 40.5 L 0 60 Z' },
    { m: 's', d: 'M 31.9 40.5 A 20 20 0 0 1 31.9 19.7 M 66.2 19.7 A 20 20 0 0 1 66.2 40.5' },
  ] },
  // 蝶阀：draw.io「Butterfly Valve 1」
  butterfly: { w: 98, h: 60, p: [
    { m: 'fs', d: 'M 44 30 A 5 5 0 1 0 54 30 A 5 5 0 1 0 44 30 Z' },
    { m: 's', d: 'M 0 60 L 0 0 L 45 27.5 M 53 32.5 L 98 60 L 98 0' },
  ] },
  // 止回阀：draw.io「Check Valve 1」
  check: { w: 98.5, h: 62, p: [
    { m: 's', d: 'M 3 62 L 3 2 L 98.5 62 L 98.5 2' },
    { m: 'fs', d: 'M 0 3 A 3 3 0 1 0 6 3 A 3 3 0 1 0 0 3 Z', dark: true },
    { m: 'fs', d: 'M 89.5 50 L 98.5 62 L 84 59.5 L 89.5 56.5 Z', dark: true },
  ] },
  // 针阀：draw.io「Needle」
  needle: { w: 98, h: 60, p: [
    { m: 'fs', d: 'M 0 60 L 0 0 L 98 60 L 98 0 Z M 49 5 L 49 55' },
  ] },
  // 气动执行机构：draw.io「Pneumatic Operated」上面的膜头（原图形阀体、膜头、阀杆在一条路径里，这里只取膜头，阀体和阀杆另画）
  pneumatic: { w: 98, h: 79, p: [
    { m: 'fs', d: 'M 29 20 A 20 20 0 0 1 69 20 Z' },
  ] },
  // 安全阀：draw.io「Safety PSV 1」
  psv: { w: 55.5, h: 94.5, p: [
    { m: 'fs', d: 'M 0 94.5 L 21 60 L 55.5 39 L 55.5 81 L 21 60 L 42 94.5 Z M 21 61 L 21 0 M 6 39 L 36 19 M 6 32 L 36 12 M 6 25 L 36 5' },
  ] },
  // 爆破片：draw.io「Rupture Disc」
  rupture: { w: 50, h: 100, p: [
    { m: 'fs', d: 'M 0 0 L 50 0 L 50 100 L 0 100 Z' },
    { m: 's', d: 'M 10 0 L 10 20 A 30 30 0 0 1 10 80 L 10 100' },
  ] },
};

/** 仿射变换 [a, b, c, d, e, f]：X = a·u + c·v + e，Y = b·u + d·v + f（只用到缩放、镜像、转 90°）。 */
export type Tf = [number, number, number, number, number, number];

/** 把原图形里 (u0,v0)-(u1,v1) 这块对到图上 (x0,y0)-(x1,y1)；x1 < x0 就是左右镜像。 */
export function fit(u0: number, v0: number, u1: number, v1: number, x0: number, y0: number, x1: number, y1: number): Tf {
  const a = (x1 - x0) / (u1 - u0), d = (y1 - y0) / (v1 - v0);
  return [a, 0, 0, d, x0 - a * u0, y0 - d * v0];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 按变换改写路径（只有 M L C A Z 几种命令，都是绝对坐标）。 */
export function tfPath(d: string, t: Tf): string {
  const [a, b, c, dd, e, f] = t;
  const P = (u: number, v: number) => `${r2(a * u + c * v + e)} ${r2(b * u + dd * v + f)}`;
  const flip = a * dd - b * c < 0;
  const tok = d.trim().split(/\s+/);
  const out: string[] = [];
  for (let i = 0; i < tok.length;) {
    const k = tok[i++];
    const n = (j: number) => Number(tok[i + j]);
    if (k === 'M' || k === 'L') { out.push(k, P(n(0), n(1))); i += 2; }
    else if (k === 'C') { out.push('C', P(n(0), n(1)), P(n(2), n(3)), P(n(4), n(5))); i += 6; }
    else if (k === 'A') {
      const rx = n(0), ry = n(1), rot = b === 0 && c === 0;
      const ox = rot ? rx * Math.abs(a) : ry * Math.abs(c), oy = rot ? ry * Math.abs(dd) : rx * Math.abs(b);
      const sw = flip ? 1 - n(4) : n(4);
      out.push('A', `${r2(ox)} ${r2(oy)} 0 ${n(3)} ${sw}`, P(n(5), n(6))); i += 7;
    } else if (k === 'Z') out.push('Z');
  }
  return out.join(' ');
}
