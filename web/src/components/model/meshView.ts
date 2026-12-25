// 三维模型查看器：把服务器转好的三角网格用 WebGL 画出来，能转、能缩放、能平移。
// 自己写的，不依赖第三方三维库（模型只有一种材质、一种显示方式，用不着整套引擎）。
// 画法和 CAD 软件里常见的一样：浅色的面 + 深色的棱线，平行投影（没有近大远小，尺寸比例看得准）；模型里 Z 朝上。
// 模型带零件信息时按零件上色，可以一个个隐藏、选中（别的变暗）、拆开（每个零件从整体中心往外挪）、
// 摆开（零件按做法分组，一组一排平放在地上，每组一块托盘和一个标签）。
// 场景：深色底，模型脚下一张地面网格（细灰线），过模型中心的两条主线用主题紫色、每格一个小刻度；网格越远越淡。

/** 服务器给的网格：v 顶点坐标（每 3 个数一个点，毫米），t 三角形（每 3 个数是 3 个顶点号），
 *  e 棱线（每条是一串点的坐标），box 外包尺寸 [xmin, ymin, zmin, xmax, ymax, zmax]。 */
export interface MeshData { v: number[]; t: number[]; f?: number[]; e?: number[][]; box: number[]; parts?: MeshPart[] }
/** 一个零件：n 名字，c 颜色（0–1 的红绿蓝，没有就自动配），t [第一个三角形, 几个]，e [第一条棱, 几条]，b 这个零件的外包尺寸；
 *  q 一样的有几件，d 单件的长宽高，r 是圆的话绕哪根轴（0、1、2，不是圆的 −1），m 材料，k 做法（卷板焊接、机加工、外购件……），
 *  w 这个零件（几件加起来）的重量，千克（写了材料、又是自己做的才有），
 *  p 有几件时每一件的 [第一个三角形, 几个, 第一条棱, 几条, 外包尺寸的 6 个数]（拆开、摆开时一件一件挪）。 */
export interface MeshPart { n: string; c: number[] | null; t: [number, number]; e: [number, number]; b: number[]; q?: number; d?: number[] | null; r?: number; m?: string; k?: string; w?: number | null; p?: number[][] }
/** 给界面用的零件：名字、颜色（#RRGGBB）、几件、材料、做法、尺寸（写好的一句）、重量（千克，几件加起来；没有是 0）。没有的是空字符串。 */
export interface PartInfo { name: string; color: string; qty: number; material: string; make: string; size: string; kg: number }

/** 重量写成一句：不到 1 千克写克。 */
export function weightText(kg: number): string {
  if (!(kg > 0)) return '';
  return kg >= 100 ? `${Math.round(kg)} kg` : kg >= 1 ? `${Math.round(kg * 10) / 10} kg` : `${Math.round(kg * 1000)} g`;
}

const num = (x: number) => (Math.abs(x) >= 100 ? String(Math.round(x)) : String(Math.round(x * 10) / 10));
/** 单件尺寸写成一句：圆的写直径和长（扁的写厚），别的写 长 × 宽 × 高（从大到小）。 */
export function sizeText(d?: number[] | null, r = -1): string {
  if (!d || d.length !== 3 || d.some((x) => !(x > 0))) return '';
  if (r >= 0 && r < 3) {
    const dia = d[(r + 1) % 3], len = d[r];
    return `直径 ${num(dia)}，${len < dia * 0.5 ? '厚' : '长'} ${num(len)} mm`;
  }
  return [...d].sort((a, b) => b - a).map(num).join(' × ') + ' mm';
}

export type ViewName = 'iso' | 'front' | 'top' | 'side';

export interface MeshView {
  /** 换到一个标准视角，并把模型放回画面正中 */
  setView: (v: ViewName) => void;
  setEdges: (on: boolean) => void;
  /** 零件清单（没有零件信息的模型是一整个，只有一项） */
  parts: PartInfo[];
  /** 拆开多少：0 合着，1 拆到最开 */
  setExplode: (k: number) => void;
  setVisible: (index: number, on: boolean) => void;
  /** 选中一个零件（别的变暗），null 取消 */
  setSelected: (index: number | null) => void;
  /** 摆开：零件按做法一组一排平放在地上（换成从前上方看）；关掉回到原来的样子 */
  setSpread: (on: boolean) => void;
  /** 画布左边被零件明细面板挡住多宽（CSS 像素）：模型放在剩下那块的正中 */
  setInset: (left: number) => void;
  dispose: () => void;
}

const VIEWS: Record<ViewName, [number, number]> = {
  iso: [Math.PI / 4, 0.5],          // 转 45°、从上往下看约 30°
  front: [0, 0],
  top: [0, Math.PI / 2],
  side: [Math.PI / 2, 0],
};

const MESH_VS = `
attribute vec3 aP; attribute vec3 aN;
uniform mat4 uM; uniform mat3 uR; uniform vec3 uShift;
varying vec3 vN;
void main() { vN = uR * aN; gl_Position = uM * vec4(aP + uShift, 1.0); }`;
// 两盏灯（右上前方一盏主灯、左边一盏补光）加环境光（朝上的面亮一点）；主灯带一点高光，侧着看的边缘提亮一点，
// 圆筒、圆角看着是有光泽的金属件，不是一块平涂的颜色。正反面都照亮，面的朝向反了也不会黑一块
const MESH_FS = `
precision mediump float;
varying vec3 vN; uniform vec3 uColor; uniform float uGloss;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 key = normalize(vec3(0.30, 0.50, 0.81));
  float d = 0.36 + 0.08 * n.y + 0.50 * max(dot(n, key), 0.0) + 0.14 * max(dot(n, normalize(vec3(-0.70, -0.15, 0.45))), 0.0);
  float spec = pow(max(dot(n, normalize(key + vec3(0.0, 0.0, 1.0))), 0.0), 36.0) * 0.22 * uGloss;
  float rim = pow(1.0 - max(n.z, 0.0), 3.0) * 0.10 * uGloss;
  gl_FragColor = vec4(uColor * (d + rim) + vec3(spec), 1.0);
}`;
const LINE_VS = `
attribute vec3 aP; uniform mat4 uM; uniform vec3 uShift;
void main() { gl_Position = uM * vec4(aP + uShift, 1.0); }`;
const LINE_FS = `
precision mediump float; uniform vec4 uColor;
void main() { gl_FragColor = uColor; }`;

// 地面网格：位置按网格半宽折成 ±1 以内传给片元（离中心越远越淡，到边上淡没）
const GRID_VS = `
attribute vec3 aP; uniform mat4 uM; uniform float uHalf; uniform vec2 uOff;
varying vec2 vXY;
void main() { vXY = aP.xy / uHalf; gl_Position = uM * vec4(aP, 1.0); gl_Position.xy += uOff; }`;
const GRID_FS = `
precision mediump float; uniform vec4 uColor; varying vec2 vXY;
void main() { gl_FragColor = vec4(uColor.rgb, uColor.a * (1.0 - smoothstep(0.22, 0.96, length(vXY)))); }`;

/** 场景底色（和 preview.css 的 .m3-stage 一致）、主题紫色在深色底上用的那一档。 */
const BG: [number, number, number] = [0.047, 0.047, 0.059];
const THEME: [number, number, number] = [0.482, 0.388, 1.0];

/** 网格一格多大：取模型大小的三分之一上下，凑成 1、2、5 开头的整数（毫米）。 */
export function gridStep(radius: number): number {
  const raw = Math.max(radius / 3, 1e-6);
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const k = raw / pow;
  return (k < 1.5 ? 1 : k < 3.5 ? 2 : k < 7.5 ? 5 : 10) * pow;
}

/** 地面网格的线：minor 细灰线，axis 过中心的两条主线和上面的小刻度。half 是网格半宽。都在 z = floor 这个平面上。 */
export function buildGrid(step: number, floor: number, count = 30): { minor: Float32Array; axis: Float32Array; half: number } {
  const half = step * count, tick = step * 0.07;
  const minor: number[] = [], axis: number[] = [];
  for (let i = -count; i <= count; i++) {
    const d = i * step;
    if (i !== 0) {
      minor.push(d, -half, floor, d, half, floor, -half, d, floor, half, d, floor);
      axis.push(d, -tick, floor, d, tick, floor, -tick, d, floor, tick, d, floor);
    }
  }
  axis.push(-half, 0, floor, half, 0, floor, 0, -half, floor, 0, half, floor);
  return { minor: new Float32Array(minor), axis: new Float32Array(axis), half };
}

function program(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram | null {
  const p = gl.createProgram();
  if (!p) return null;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

/** 网格 → 画图用的数组：每个三角形 3 个点（位置、法向），已经挪到以模型中心为原点。
 *  法向按顶点平均：同一个面里的顶点是共用的，圆筒、封头看起来是光滑的；不同的面不共用顶点，面和面之间是清楚的棱。 */
export function buildArrays(data: MeshData): { pos: Float32Array; nor: Float32Array; lines: Float32Array; lineAt: Int32Array; center: [number, number, number]; radius: number } {
  const b = data.box.length === 6 ? data.box : [0, 0, 0, 1, 1, 1];
  const center: [number, number, number] = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
  const radius = Math.max(1e-6, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2);
  const v = data.v, t = data.t;
  const nv = Math.floor(v.length / 3), nt = Math.floor(t.length / 3);
  const acc = new Float32Array(nv * 3);
  const face = new Float32Array(nt * 3);
  for (let k = 0; k < nt; k++) {
    const i = t[k * 3] * 3, j = t[k * 3 + 1] * 3, l = t[k * 3 + 2] * 3;
    const ux = v[j] - v[i], uy = v[j + 1] - v[i + 1], uz = v[j + 2] - v[i + 2];
    const wx = v[l] - v[i], wy = v[l + 1] - v[i + 1], wz = v[l + 2] - v[i + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;   // 长度 = 面积的两倍：大三角形说话分量重
    face[k * 3] = nx; face[k * 3 + 1] = ny; face[k * 3 + 2] = nz;
    for (const a of [i, j, l]) { acc[a] += nx; acc[a + 1] += ny; acc[a + 2] += nz; }
  }
  const pos = new Float32Array(nt * 9), nor = new Float32Array(nt * 9);
  for (let k = 0; k < nt; k++) {
    for (let c = 0; c < 3; c++) {
      const a = t[k * 3 + c] * 3, o = k * 9 + c * 3;
      pos[o] = v[a] - center[0]; pos[o + 1] = v[a + 1] - center[1]; pos[o + 2] = v[a + 2] - center[2];
      let nx = acc[a], ny = acc[a + 1], nz = acc[a + 2];
      let len = Math.hypot(nx, ny, nz);
      if (!(len > 1e-12)) { nx = face[k * 3]; ny = face[k * 3 + 1]; nz = face[k * 3 + 2]; len = Math.hypot(nx, ny, nz) || 1; }
      nor[o] = nx / len; nor[o + 1] = ny / len; nor[o + 2] = nz / len;
    }
  }
  let segs = 0;
  for (const e of data.e ?? []) segs += Math.max(0, Math.floor(e.length / 3) - 1);
  const lines = new Float32Array(segs * 6);
  // lineAt[i]：第 i 条棱的线段从第几个顶点开始（最后多一项是总数），按零件画棱线时用
  const lineAt = new Int32Array((data.e?.length ?? 0) + 1);
  let at = 0, ei = 0;
  for (const e of data.e ?? []) {
    lineAt[ei++] = at / 3;
    for (let p = 0; p + 5 < e.length; p += 3) {
      for (let c = 0; c < 6; c++) lines[at++] = e[p + c] - center[c % 3];
    }
  }
  lineAt[ei] = at / 3;
  return { pos, nor, lines, lineAt, center, radius };
}

/** 没带颜色的零件轮着用这几种；整台只有一个零件时用钢色。 */
const PALETTE: [number, number, number][] = [[0.72, 0.76, 0.82], [0.62, 0.55, 0.78], [0.80, 0.70, 0.52], [0.50, 0.72, 0.62], [0.78, 0.58, 0.62], [0.55, 0.68, 0.82], [0.82, 0.80, 0.62]];
const STEEL: [number, number, number] = [0.80, 0.84, 0.89];

/** 画的时候的一件：三角形和棱线各自的顶点范围、外包尺寸（已经挪到以模型中心为原点）、拆开时往哪边挪。 */
interface Piece { tri: [number, number]; line: [number, number]; box: number[] | null; dir: [number, number, number] }
interface DrawPart { name: string; color: [number, number, number]; pieces: Piece[]; on: boolean; qty: number; material: string; make: string; size: string; kg: number }

/** 网格里的零件 → 画的时候用的：颜色、每一件的范围和拆开方向（这一件的中心相对整体中心）。 */
export function drawParts(data: MeshData, arr: { pos: Float32Array; lines: Float32Array; lineAt: Int32Array; center: [number, number, number] }): DrawPart[] {
  const triVerts = arr.pos.length / 3, lineVerts = arr.lines.length / 3;
  const list = (data.parts ?? []).filter((p) => Array.isArray(p.t) && p.t[1] > 0);
  if (list.length === 0) return [{ name: '整体', color: STEEL, pieces: [{ tri: [0, triVerts], line: [0, lineVerts], box: null, dir: [0, 0, 0] }], on: true, qty: 1, material: '', make: '', size: '', kg: 0 }];
  const edges = arr.lineAt.length - 1;
  const piece = (t0: number, tn: number, e0: number, en: number, b: number[] | null): Piece => {
    const a = Math.min(Math.max(0, e0), edges), z = Math.min(a + Math.max(0, en), edges);
    const tri0 = Math.min(Math.max(0, t0) * 3, triVerts);
    const box = b && b.length === 6 ? b.map((x, k) => x - arr.center[k % 3]) : null;
    return {
      tri: [tri0, Math.min(Math.max(0, tn) * 3, triVerts - tri0)], line: [arr.lineAt[a], arr.lineAt[z] - arr.lineAt[a]], box,
      dir: box ? [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2] : [0, 0, 0],
    };
  };
  return list.map((p, i) => {
    const c = Array.isArray(p.c) && p.c.length >= 3 ? [p.c[0], p.c[1], p.c[2]] as [number, number, number] : list.length === 1 ? STEEL : PALETTE[i % PALETTE.length];
    const subs = Array.isArray(p.p) ? p.p.filter((x) => Array.isArray(x) && x.length === 10) : [];
    const pieces = subs.length > 1 ? subs.map((x) => piece(x[0], x[1], x[2], x[3], x.slice(4))) : [piece(p.t[0], p.t[1], p.e?.[0] ?? 0, p.e?.[1] ?? 0, p.b ?? null)];
    return {
      name: p.n?.trim() || `零件 ${i + 1}`, color: c, pieces, on: true,
      qty: typeof p.q === 'number' && p.q > 1 ? Math.round(p.q) : 1, material: (p.m ?? '').trim(), make: (p.k ?? '').trim(), size: sizeText(p.d, p.r),
      kg: typeof p.w === 'number' && p.w > 0 ? p.w : 0,
    };
  });
}

/** 摆开的摆法：一件一件的东西按 group 分组（按第一次出现的先后），一组一排从左往右平放在 z = floor 上，排不下折行；组从后往前一排排排下来。
 *  shifts 每个零件挪多少；tags 每组标签放哪（组名是空的不出标签）；trays 每组的托盘 [x0, y0, x1, y1]；half 整个摆开后左右、前后各占多宽的一半；height 最高的零件多高。 */
export function layOut(parts: { box: number[] | null; group: string }[], floor: number, gap: number): {
  shifts: [number, number, number][]; tags: { text: string; at: [number, number, number] }[]; trays: number[][]; half: [number, number]; height: number;
} {
  const shifts: [number, number, number][] = parts.map(() => [0, 0, 0]);
  const order: string[] = [];
  parts.forEach((p) => { if (p.box && !order.includes(p.group)) order.push(p.group); });
  let area = 0, widest = 0, height = 0;
  parts.forEach((p) => {
    if (!p.box) return;
    const w = p.box[3] - p.box[0], d = p.box[4] - p.box[1];
    area += (w + gap) * (d + gap); widest = Math.max(widest, w); height = Math.max(height, p.box[5] - p.box[2]);
  });
  const maxW = Math.max(widest + gap, Math.sqrt(area * 1.8));
  const bands: { text: string; x1: number; y0: number; y1: number; items: [number, number, number][] }[] = [];
  let top = 0;      // 这一组的后沿（y 最大的一边），往 −y 方向排
  for (const g of order) {
    let x = 0, y = top, rowDepth = 0, x1 = 0;
    const items: [number, number, number][] = [];
    parts.forEach((p, i) => {
      if (!p.box || p.group !== g) return;
      const w = p.box[3] - p.box[0], d = p.box[4] - p.box[1];
      if (x > 0 && x + w > maxW) { x = 0; y -= rowDepth + gap; rowDepth = 0; }
      items.push([i, x, y - d]);      // 这个零件左前角放哪
      x += w + gap; x1 = Math.max(x1, x - gap); rowDepth = Math.max(rowDepth, d);
    });
    bands.push({ text: g, x1, y0: y - rowDepth, y1: top, items });
    top = y - rowDepth - gap * 2.6;
  }
  if (bands.length === 0) return { shifts, tags: [], trays: [], half: [1, 1], height: 0 };
  // 整个挪到以原点为中心
  const W = Math.max(...bands.map((b) => b.x1)), y0 = bands[bands.length - 1].y0, cx = W / 2, cy = y0 / 2;
  const tags: { text: string; at: [number, number, number] }[] = [], trays: number[][] = [];
  const pad = gap * 0.7;
  for (const b of bands) {
    for (const [i, x, y] of b.items) {
      const box = parts[i].box!;
      shifts[i] = [x - cx - box[0], y - cy - box[1], floor - box[2]];
    }
    trays.push([-cx - pad, b.y0 - cy - pad, W - cx + pad, b.y1 - cy + pad]);
    if (b.text) tags.push({ text: b.text, at: [-cx - pad, (b.y0 + b.y1) / 2 - cy, floor] });
  }
  return { shifts, tags, trays, half: [W / 2 + pad, -y0 / 2 + pad], height };
}

const hex = (c: [number, number, number]) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('');

/** 视角 → 3×3 旋转矩阵（按行）。先绕竖直轴（Z）转 yaw，再把视线抬高 pitch；
 *  yaw = pitch = 0 是主视图：屏幕右边是 X，屏幕上方是 Z，Y 朝里。 */
export function rotation(yaw: number, pitch: number): number[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // 绕 Z 转：x1 = cy·x − sy·y，y1 = sy·x + cy·y；换到屏幕坐标 (x1, z, −y1)；再绕屏幕横轴抬高
  return [
    cy, -sy, 0,
    sp * sy, sp * cy, cp,
    -cp * sy, -cp * cy, sp,
  ];
}

/** 在画布上建一个查看器。浏览器不支持 WebGL 时返回 null。 */
export function createMeshView(canvas: HTMLCanvasElement, data: MeshData, opts?: { tags?: HTMLElement | null }): MeshView | null {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
  if (!gl) return null;
  const mesh = program(gl, MESH_VS, MESH_FS), line = program(gl, LINE_VS, LINE_FS), gridProg = program(gl, GRID_VS, GRID_FS);
  if (!mesh || !line || !gridProg) return null;
  const arr = buildArrays(data);
  // 地面放在模型最低处再往下一点点（免得和模型的底面贴在一起闪）
  const zLow = data.box.length === 6 ? data.box[2] - arr.center[2] : -arr.radius;
  const grid = buildGrid(gridStep(arr.radius), zLow - arr.radius * 0.004);
  const buffer = (a: Float32Array) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); return b; };
  const posBuf = buffer(arr.pos), norBuf = buffer(arr.nor), lineBuf = buffer(arr.lines);
  const minorBuf = buffer(grid.minor), axisBuf = buffer(grid.axis);
  const lineVerts = arr.lines.length / 3;
  const parts = drawParts(data, arr);
  let explode = 0;                    // 0–1
  let selected: number | null = null;
  // 摆开：每个零件挪到哪、托盘、标签。lay 是现在摆开了多少（0–1，带动画），layGoal 是要到的
  const floorZ = zLow;
  // 每个零件的第一件在摆法里排第几（摆法是一件一件排的）
  const first: number[] = [];
  const flat: { box: number[] | null; group: string }[] = [];
  parts.forEach((p) => { first.push(flat.length); p.pieces.forEach((q) => flat.push({ box: q.box, group: p.make })); });
  const laid = layOut(flat, floorZ, arr.radius * 0.09);
  let inset = 0;                      // 左边被面板挡住多宽，画布像素
  const trayFill: number[] = [], trayLine: number[] = [];
  const trayZ = floorZ - arr.radius * 0.008;
  for (const [x0, y0, x1, y1] of laid.trays) {
    trayFill.push(x0, y0, trayZ, x1, y0, trayZ, x1, y1, trayZ, x0, y0, trayZ, x1, y1, trayZ, x0, y1, trayZ);
    trayLine.push(x0, y0, trayZ, x1, y0, trayZ, x1, y0, trayZ, x1, y1, trayZ, x1, y1, trayZ, x0, y1, trayZ, x0, y1, trayZ, x0, y0, trayZ);
  }
  const trayFillBuf = buffer(new Float32Array(trayFill)), trayLineBuf = buffer(new Float32Array(trayLine));
  let lay = 0, layGoal = 0, layFrom = 0;
  let layZoom = 1;      // 摆开后画面要缩到原来的几分之几才装得下
  let layPad = 0;       // 摆开后左边给标签留多宽，画布像素
  let saved: { yaw: number; pitch: number; scale: number; panX: number; panY: number } | null = null;
  const tagBox = opts?.tags ?? null;
  const tagEls = laid.tags.map((t) => {
    const el = document.createElement('div');
    el.className = 'm3-tag';
    el.textContent = t.text;
    el.style.display = 'none';
    tagBox?.appendChild(el);
    return el;
  });
  // 前后要装得下整张地面网格（比模型大得多）
  const depth = Math.max(arr.radius, grid.half) * 1.6;

  let [yaw, pitch] = VIEWS.iso;
  let scale = 1;            // 一毫米占几个画布像素
  let panX = 0, panY = 0;   // 画布像素，向右、向上为正
  let edges = true;
  let sized = false;
  let raf = 0;
  let dead = false;

  const fit = () => { scale = (Math.min(Math.max(canvas.width - inset, canvas.width * 0.4), canvas.height) * 0.43) / arr.radius; panX = 0; panY = 0; };

  const draw = () => {
    raf = 0;
    if (dead) return;
    const w = canvas.width, h = canvas.height;
    if (w < 2 || h < 2) return;
    const r = rotation(yaw, pitch);
    // 摆开、收回的动画：约 0.45 秒，先快后慢
    if (lay !== layGoal) {
      const k = Math.min(1, (performance.now() - layFrom) / 450);
      const e = 1 - Math.pow(1 - k, 3);
      lay = layGoal === 1 ? e : 1 - e;
      if (k >= 1) lay = layGoal;
      else raf = requestAnimationFrame(draw);
    }
    // 拆开时零件往外挪，画面跟着缩一点，免得挪到画面外面；摆开时按摆开后的大小缩，并把画面中心降到零件堆的半高
    const eff = (scale / (1 + explode * 0.95 * (1 - lay))) * (1 + (layZoom - 1) * lay);
    const sx = eff / (w / 2), sy = eff / (h / 2), sz = -1 / depth;
    const spread = explode * 2.2 * (1 - lay);
    const cz = (floorZ + laid.height / 2) * lay;
    const offX = panX + inset / 2 + (layPad / 2) * lay - r[2] * cz * eff, offY = panY - r[5] * cz * eff;
    const shiftOf = (q: Piece, k: number): [number, number, number] => {
      const s = laid.shifts[k];
      return [q.dir[0] * spread + s[0] * lay, q.dir[1] * spread + s[1] * lay, q.dir[2] * spread + s[2] * lay];
    };
    // 列优先的 4×4：前三列是 x、y、z 各自的系数，第四列是平移
    const m = new Float32Array([
      r[0] * sx, r[3] * sy, r[6] * sz, 0,
      r[1] * sx, r[4] * sy, r[7] * sz, 0,
      r[2] * sx, r[5] * sy, r[8] * sz, 0,
      offX / (w / 2), offY / (h / 2), -r[8] * cz * sz, 1,
    ]);
    gl.viewport(0, 0, w, h);
    gl.clearColor(BG[0], BG[1], BG[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(mesh);
    gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uM'), false, m);
    gl.uniformMatrix3fv(gl.getUniformLocation(mesh, 'uR'), false, new Float32Array([r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]]));
    const mColor = gl.getUniformLocation(mesh, 'uColor'), mShift = gl.getUniformLocation(mesh, 'uShift'), mGloss = gl.getUniformLocation(mesh, 'uGloss');
    const aP = gl.getAttribLocation(mesh, 'aP'), aN = gl.getAttribLocation(mesh, 'aN');
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, norBuf); gl.enableVertexAttribArray(aN); gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 0, 0);
    // 面往后让一点，棱线画在面上不会被面吃掉一半
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    parts.forEach((p, i) => {
      if (!p.on) return;
      // 选中了一个零件：别的变暗，它自己原色
      const dim = selected !== null && selected !== i ? 0.38 : 1;
      gl.uniform3f(mColor, p.color[0] * dim, p.color[1] * dim, p.color[2] * dim);
      gl.uniform1f(mGloss, dim);
      p.pieces.forEach((q, k) => {
        if (q.tri[1] <= 0) return;
        const s = shiftOf(q, first[i] + k);
        gl.uniform3f(mShift, s[0], s[1], s[2]);
        gl.drawArrays(gl.TRIANGLES, q.tri[0], q.tri[1]);
      });
    });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disableVertexAttribArray(aN);

    gl.useProgram(line);
    gl.uniformMatrix4fv(gl.getUniformLocation(line, 'uM'), false, m);
    const lColor = gl.getUniformLocation(line, 'uColor'), lShift = gl.getUniformLocation(line, 'uShift');
    const lP = gl.getAttribLocation(line, 'aP');
    gl.enableVertexAttribArray(lP);
    if (edges && lineVerts > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf); gl.vertexAttribPointer(lP, 3, gl.FLOAT, false, 0, 0);
      parts.forEach((p, i) => {
        if (!p.on) return;
        const dark = 0.3 * p.color[0] + 0.59 * p.color[1] + 0.11 * p.color[2] < 0.42;
        // 选中的零件用主题紫色描边；深色零件（机架、底座）的棱用浅一档的，不然糊成一团看不出形状
        if (selected === i) gl.uniform4f(lColor, THEME[0], THEME[1], THEME[2], 1);
        else if (dark && selected === null) gl.uniform4f(lColor, Math.min(1, p.color[0] * 1.9 + 0.06), Math.min(1, p.color[1] * 1.9 + 0.06), Math.min(1, p.color[2] * 1.9 + 0.06), 1);
        else gl.uniform4f(lColor, 0.10, 0.12, 0.16, 1);
        p.pieces.forEach((q, k) => {
          if (q.line[1] <= 0) return;
          const s = shiftOf(q, first[i] + k);
          gl.uniform3f(lShift, s[0], s[1], s[2]);
          gl.drawArrays(gl.LINES, q.line[0], q.line[1]);
        });
      });
    }
    // 摆开时每组脚下一块托盘：比底色亮一档的底，加一圈细边（跟着动画淡入）
    if (lay > 0.01 && trayFill.length > 0) {
      const mix = (a: number, b: number) => a + (b - a) * lay;
      gl.uniform3f(lShift, 0, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, trayFillBuf); gl.vertexAttribPointer(lP, 3, gl.FLOAT, false, 0, 0);
      gl.uniform4f(lColor, mix(BG[0], 0.105), mix(BG[1], 0.105), mix(BG[2], 0.135), 1);
      gl.drawArrays(gl.TRIANGLES, 0, trayFill.length / 3);
      gl.bindBuffer(gl.ARRAY_BUFFER, trayLineBuf); gl.vertexAttribPointer(lP, 3, gl.FLOAT, false, 0, 0);
      gl.uniform4f(lColor, mix(BG[0], 0.30), mix(BG[1], 0.30), mix(BG[2], 0.38), 1);
      gl.drawArrays(gl.LINES, 0, trayLine.length / 3);
    }
    // 每组的标签：跟着托盘左边中间走
    const dpr = w / Math.max(1, canvas.clientWidth);
    laid.tags.forEach((t, i) => {
      const el = tagEls[i];
      const show = lay > 0.5 && parts.some((p) => p.on && p.make === t.text);
      el.style.display = show ? '' : 'none';
      if (!show) return;
      const px = (r[0] * t.at[0] + r[1] * t.at[1] + r[2] * t.at[2]) * eff + offX, py = (r[3] * t.at[0] + r[4] * t.at[1] + r[5] * t.at[2]) * eff + offY;
      el.style.opacity = String(Math.min(1, (lay - 0.5) * 2));
      el.style.transform = `translate(${(w / 2 + px) / dpr}px, ${(h / 2 - py) / dpr}px) translate(calc(-100% - 6px), -50%)`;
    });

    // 地面网格最后画：半透明，被模型挡住的地方不画，自己不占深度
    gl.useProgram(gridProg);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniformMatrix4fv(gl.getUniformLocation(gridProg, 'uM'), false, m);
    gl.uniform1f(gl.getUniformLocation(gridProg, 'uHalf'), grid.half);
    const gP = gl.getAttribLocation(gridProg, 'aP'), gC = gl.getUniformLocation(gridProg, 'uColor'), gO = gl.getUniformLocation(gridProg, 'uOff');
    gl.uniform2f(gO, 0, 0);
    gl.enableVertexAttribArray(gP);
    gl.bindBuffer(gl.ARRAY_BUFFER, minorBuf); gl.vertexAttribPointer(gP, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4f(gC, 1, 1, 1, 0.15);
    gl.drawArrays(gl.LINES, 0, grid.minor.length / 3);
    gl.bindBuffer(gl.ARRAY_BUFFER, axisBuf); gl.vertexAttribPointer(gP, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4f(gC, THEME[0], THEME[1], THEME[2], 0.95);
    gl.drawArrays(gl.LINES, 0, grid.axis.length / 3);
    // 高分屏上一个像素的线太细：主线错开一个像素再画一遍，看起来和普通屏上一样粗
    if (w / Math.max(1, canvas.clientWidth) >= 1.5) {
      gl.uniform2f(gO, 2 / w, 2 / h);
      gl.drawArrays(gl.LINES, 0, grid.axis.length / 3);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };
  const ask = () => { if (!raf && !dead) raf = requestAnimationFrame(draw); };

  // 画布跟着所在的格子变大小；清晰度按屏幕的像素比
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (w === canvas.width && h === canvas.height && sized) return;
    const before = Math.min(canvas.width, canvas.height);
    canvas.width = w; canvas.height = h;
    if (!sized) { sized = true; fit(); }
    else if (before > 2) { const k = Math.min(w, h) / before; scale *= k; panX *= k; panY *= k; }
    ask();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  // 左键拖：转；右键、中键或按着 Shift 拖：平移；滚轮：以鼠标所在位置为中心缩放；双击：放回正中
  let drag: { x: number; y: number; pan: boolean } | null = null;
  const ratio = () => canvas.width / Math.max(1, canvas.clientWidth);
  const down = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan) { panX += dx * ratio(); panY -= dy * ratio(); }
    else { yaw += dx * 0.01; pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch + dy * 0.01)); }
    ask();
  };
  const up = (e: PointerEvent) => {
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = 'grab';
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const k = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    // 最小缩到画面的二十分之一，最大放到四十倍
    const side = Math.min(canvas.width, canvas.height);
    const s = Math.max((side * 0.05) / arr.radius, Math.min((side * 40) / arr.radius, scale * k));
    const rect = canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left - rect.width / 2) * ratio(), cy = (rect.height / 2 - (e.clientY - rect.top)) * ratio();
    const f = s / scale;
    panX = cx - (cx - panX) * f; panY = cy - (cy - panY) * f;
    scale = s;
    ask();
  };
  const dbl = () => { fit(); ask(); };
  const menu = (e: Event) => e.preventDefault();
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('dblclick', dbl);
  canvas.addEventListener('contextmenu', menu);
  canvas.style.cursor = 'grab';

  return {
    setView: (v) => { [yaw, pitch] = VIEWS[v]; fit(); ask(); },
    setEdges: (on) => { edges = on; ask(); },
    parts: parts.map((p) => ({ name: p.name, color: hex(p.color), qty: p.qty, material: p.material, make: p.make, size: p.size, kg: p.kg })),
    setInset: (left) => {
      const px = Math.max(0, left) * (canvas.width / Math.max(1, canvas.clientWidth));
      if (Math.abs(px - inset) < 0.5) return;
      // 缩放跟着能用的宽度变，模型在剩下那块里还是原来的占比
      const side = (x: number) => Math.min(Math.max(canvas.width - x, canvas.width * 0.4), canvas.height);
      scale *= side(px) / side(inset);
      inset = px;
      ask();
    },
    setSpread: (on) => {
      const goal = on ? 1 : 0;
      if (goal === layGoal) return;
      layGoal = goal;
      layFrom = performance.now();
      if (on) {
        // 换成从前上方看：每组一排横着摆，看着像摆在桌上
        saved = { yaw, pitch, scale, panX, panY };
        yaw = 0.32; pitch = 0.80; fit();
        // 按摆开后的样子算要缩多少：把摆开后的外包盒子投到屏幕上，左右、上下都装得下（左边给标签留一条）
        const q = rotation(yaw, pitch);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) {
          const X = a * laid.half[0], Y = b * laid.half[1], Z = (c * laid.height) / 2;
          const sx = q[0] * X + q[1] * Y + q[2] * Z, sy = q[3] * X + q[4] * Y + q[5] * Z;
          x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
        }
        layPad = laid.tags.length > 0 ? 84 * (canvas.width / Math.max(1, canvas.clientWidth)) : 0;
        const room = Math.max(canvas.width - inset - layPad, canvas.width * 0.3);
        layZoom = Math.min((room * 0.94) / Math.max(1e-6, x1 - x0), (canvas.height * 0.88) / Math.max(1e-6, y1 - y0)) / scale;
      } else if (saved) {
        ({ yaw, pitch, scale, panX, panY } = saved);
        saved = null;
      }
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) lay = layGoal;
      ask();
    },
    setExplode: (k) => { explode = Math.max(0, Math.min(1, k)); ask(); },
    setVisible: (i, on) => { if (parts[i]) { parts[i].on = on; ask(); } },
    setSelected: (i) => { selected = i !== null && parts[i] ? i : null; ask(); },
    dispose: () => {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('dblclick', dbl);
      canvas.removeEventListener('contextmenu', menu);
      // 只收自己建的东西，不把画布的 WebGL 整个关掉：同一块画布再建查看器时还要用
      for (const b of [posBuf, norBuf, lineBuf, minorBuf, axisBuf, trayFillBuf, trayLineBuf]) gl.deleteBuffer(b);
      tagEls.forEach((el) => el.remove());
      gl.deleteProgram(mesh); gl.deleteProgram(line); gl.deleteProgram(gridProg);
    },
  };
}
