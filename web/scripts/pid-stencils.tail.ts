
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
