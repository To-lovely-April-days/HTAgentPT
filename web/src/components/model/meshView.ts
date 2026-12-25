// 三维模型查看器：把服务器转好的三角网格用 WebGL 画出来，能转、能缩放、能平移。
// 自己写的，不依赖第三方三维库（模型只有一种材质、一种显示方式，用不着整套引擎）。
// 画法和 CAD 软件里常见的一样：浅色的面 + 深色的棱线，平行投影（没有近大远小，尺寸比例看得准）；模型里 Z 朝上。

/** 服务器给的网格：v 顶点坐标（每 3 个数一个点，毫米），t 三角形（每 3 个数是 3 个顶点号），
 *  e 棱线（每条是一串点的坐标），box 外包尺寸 [xmin, ymin, zmin, xmax, ymax, zmax]。 */
export interface MeshData { v: number[]; t: number[]; f?: number[]; e?: number[][]; box: number[] }

export type ViewName = 'iso' | 'front' | 'top' | 'side';

export interface MeshView {
  /** 换到一个标准视角，并把模型放回画面正中 */
  setView: (v: ViewName) => void;
  setEdges: (on: boolean) => void;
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
uniform mat4 uM; uniform mat3 uR;
varying vec3 vN;
void main() { vN = uR * aN; gl_Position = uM * vec4(aP, 1.0); }`;
// 两盏灯（右上前方一盏主灯、左边一盏补光）加环境光；正反面都照亮，面的朝向反了也不会黑一块
const MESH_FS = `
precision mediump float;
varying vec3 vN; uniform vec3 uColor;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  float d = 0.42 + 0.50 * max(dot(n, normalize(vec3(0.30, 0.50, 0.81))), 0.0) + 0.16 * max(dot(n, normalize(vec3(-0.70, -0.15, 0.45))), 0.0);
  gl_FragColor = vec4(uColor * d, 1.0);
}`;
const LINE_VS = `
attribute vec3 aP; uniform mat4 uM;
void main() { gl_Position = uM * vec4(aP, 1.0); }`;
const LINE_FS = `
precision mediump float; uniform vec4 uColor;
void main() { gl_FragColor = uColor; }`;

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
export function buildArrays(data: MeshData): { pos: Float32Array; nor: Float32Array; lines: Float32Array; center: [number, number, number]; radius: number } {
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
  let at = 0;
  for (const e of data.e ?? []) {
    for (let p = 0; p + 5 < e.length; p += 3) {
      for (let c = 0; c < 6; c++) lines[at++] = e[p + c] - center[c % 3];
    }
  }
  return { pos, nor, lines, center, radius };
}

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
export function createMeshView(canvas: HTMLCanvasElement, data: MeshData): MeshView | null {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: true });
  if (!gl) return null;
  const mesh = program(gl, MESH_VS, MESH_FS), line = program(gl, LINE_VS, LINE_FS);
  if (!mesh || !line) return null;
  const arr = buildArrays(data);
  const buffer = (a: Float32Array) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); return b; };
  const posBuf = buffer(arr.pos), norBuf = buffer(arr.nor), lineBuf = buffer(arr.lines);
  const triVerts = arr.pos.length / 3, lineVerts = arr.lines.length / 3;

  let [yaw, pitch] = VIEWS.iso;
  let scale = 1;            // 一毫米占几个画布像素
  let panX = 0, panY = 0;   // 画布像素，向右、向上为正
  let edges = true;
  let sized = false;
  let raf = 0;
  let dead = false;

  const fit = () => { scale = (Math.min(canvas.width, canvas.height) * 0.43) / arr.radius; panX = 0; panY = 0; };

  const draw = () => {
    raf = 0;
    if (dead) return;
    const w = canvas.width, h = canvas.height;
    if (w < 2 || h < 2) return;
    const r = rotation(yaw, pitch);
    const sx = scale / (w / 2), sy = scale / (h / 2), sz = -1 / (2.2 * arr.radius);
    // 列优先的 4×4：前三列是 x、y、z 各自的系数，第四列是平移
    const m = new Float32Array([
      r[0] * sx, r[3] * sy, r[6] * sz, 0,
      r[1] * sx, r[4] * sy, r[7] * sz, 0,
      r[2] * sx, r[5] * sy, r[8] * sz, 0,
      panX / (w / 2), panY / (h / 2), 0, 1,
    ]);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(mesh);
    gl.uniformMatrix4fv(gl.getUniformLocation(mesh, 'uM'), false, m);
    gl.uniformMatrix3fv(gl.getUniformLocation(mesh, 'uR'), false, new Float32Array([r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]]));
    gl.uniform3f(gl.getUniformLocation(mesh, 'uColor'), 0.80, 0.84, 0.89);
    const aP = gl.getAttribLocation(mesh, 'aP'), aN = gl.getAttribLocation(mesh, 'aN');
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf); gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, norBuf); gl.enableVertexAttribArray(aN); gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 0, 0);
    // 面往后让一点，棱线画在面上不会被面吃掉一半
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    gl.drawArrays(gl.TRIANGLES, 0, triVerts);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disableVertexAttribArray(aN);

    if (edges && lineVerts > 0) {
      gl.useProgram(line);
      gl.uniformMatrix4fv(gl.getUniformLocation(line, 'uM'), false, m);
      gl.uniform4f(gl.getUniformLocation(line, 'uColor'), 0.13, 0.17, 0.23, 1);
      const lP = gl.getAttribLocation(line, 'aP');
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf); gl.enableVertexAttribArray(lP); gl.vertexAttribPointer(lP, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, lineVerts);
    }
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
      for (const b of [posBuf, norBuf, lineBuf]) gl.deleteBuffer(b);
      gl.deleteProgram(mesh); gl.deleteProgram(line);
    },
  };
}
