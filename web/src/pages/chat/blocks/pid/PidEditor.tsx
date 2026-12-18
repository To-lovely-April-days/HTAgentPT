// 对话页右边的画图栏：一边和助手说，一边自己动手改 PID。
// · 改的是同一份结构化数据（设备、管线、仪表、联锁、pos），图每次照规矩重新排、管线重新走；
// · 选中设备拖动、从图形库拖设备 / 阀门 / 仪表进来、连管线、改属性、撤销重做；
// · 改完一会儿自动存（存回那条回答里的卡片，留旧版本）；再让助手改图时，助手拿到的是这一版。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, PointerEvent as RPointerEvent, ReactNode, WheelEvent as RWheelEvent } from 'react';
import { ApiError, get, put } from '../../../../lib/api';
import { Icon } from '../../../../components/Icons';
import type { D } from '../util';
import { s } from '../util';
import type { EqKind, PidLayout } from './pidLayout';
import { KIND_NAMES, inline, isActuated, isUtility, layoutPid, makeEq, parseTag } from './pidLayout';
import { Equipment, InstBubble, Relief, Sheet, ValveBody, exportPid } from './PidDrawing';
import type { Pid } from './pidEdit';
import { KIND_LABEL, buildAt, buildSteps, eqKind, livePid, nextEqTag, nextInstTag, nextLineId, normalize, removeEq, removeLine, renameEq, renameInst, renameLine, say, splitLine } from './pidEdit';
import type { CheckItem, Sel } from './pidCheck';
import { checkPid } from './pidCheck';

type Tool = 'select' | 'pan' | 'line' | 'inst';
type Drop = { t: 'eq'; kind: EqKind } | { t: 'valve'; type: string; label: string } | { t: 'inst'; fn: string };

const PALETTE_EQ: EqKind[] = ['vessel', 'tank', 'reactor', 'microreactor', 'tubular', 'mixer', 'separator', 'column', 'exchanger', 'filter', 'pump', 'compressor'];
const PALETTE_VALVE: { type: string; label: string }[] = [
  { type: 'gate', label: '闸阀' }, { type: 'globe', label: '截止阀' }, { type: 'ball', label: '球阀' }, { type: 'check', label: '止回阀' },
  { type: 'butterfly', label: '蝶阀' }, { type: 'needle', label: '针阀' }, { type: 'control', label: '调节阀' }, { type: 'on-off', label: '切断阀' },
  { type: 'safety', label: '安全阀' }, { type: 'rupture', label: '爆破片' },
];
const PALETTE_INST: { fn: string; label: string }[] = [
  { fn: 'TI', label: '温度' }, { fn: 'PI', label: '压力' }, { fn: 'FI', label: '流量' }, { fn: 'LI', label: '液位' },
  { fn: 'TIC', label: '温度控制' }, { fn: 'PIC', label: '压力控制' }, { fn: 'FIC', label: '流量控制' }, { fn: 'LIC', label: '液位控制' },
  { fn: 'TZA', label: '温度联锁' }, { fn: 'PZA', label: '压力联锁' }, { fn: 'FFIC', label: '比值控制' }, { fn: 'AI', label: '分析' },
];
const LOC: [string, string][] = [['', '按位号定'], ['field', '就地'], ['panel', '控制室盘面'], ['dcs', 'DCS']];
const VALVE_TYPES = PALETTE_VALVE.map((v) => v.type);
const VALVE_NAME = new Map(PALETTE_VALVE.map((v) => [v.type, v.label]));

export interface PidEditorProps {
  draft: string; title: string; data: D; rev: number; sessionId: string | null; busy: boolean;
  /** 助手还在画：图跟着数据一点点长出来，画完之前不能动手改 */
  live?: boolean;
  /** 助手刚画的（不是人点开的旧图）：从空白开始一步步画出来——先放设备、再连管线、装仪表，每步高亮、指针移过去 */
  play?: boolean;
  onChange: (data: D, rev: number) => void; onAsk: (text: string) => void; onClose: () => void;
}

export function PidEditor({ draft, title, data, rev: rev0, sessionId, busy, live = false, play = false, onChange, onAsk, onClose }: PidEditorProps) {
  // 助手画的过程：target 是到目前为止写出来的整张，按步骤一步步放出来（落后太多就加快）；画完、放完才换成能改的
  const target = useMemo(() => normalize(live ? livePid(data) : data), [live, data]);
  const steps = useMemo(() => buildSteps(target), [target]);
  const tgtLay = useMemo(() => layoutPid(target), [target]);
  const pins = useMemo(() => Object.fromEntries(tgtLay.eqs.map((e) => [e.id, { x: e.x, y: e.y }])), [tgtLay]);
  const [shownN, setShownN] = useState(play ? 0 : Infinity);
  const playing = shownN < steps.length;
  const building = live || playing;
  useEffect(() => {
    if (!playing) return;
    const left = steps.length - shownN;
    const id = window.setTimeout(() => setShownN((n) => n + 1), left > 20 ? Math.max(70, 4000 / left) : 260);
    return () => window.clearTimeout(id);
  }, [playing, shownN, steps.length]);
  const shown = useMemo(() => (building ? buildAt(target, steps, Math.min(shownN, steps.length), pins, { w: tgtLay.width, h: tgtLay.height }) : null), [building, target, steps, shownN, pins, tgtLay]);
  const [p, setP] = useState<Pid>(() => normalize(data));
  const wasBuilding = useRef(building);
  const [undo, setUndo] = useState<Pid[]>([]);
  const [redo, setRedo] = useState<Pid[]>([]);
  const [sel, setSel] = useState<Sel>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [lineFrom, setLineFrom] = useState<string | null>(null);   // 连管线：已经点了起点（设备位号，'' 表示从外面来）
  const [palette, setPalette] = useState<'eq' | 'valve' | 'inst' | null>(null);
  const [showCheck, setShowCheck] = useState(true);
  const [menu, setMenu] = useState<'dl' | 'hist' | null>(null);
  const [save, setSave] = useState<'saved' | 'saving' | 'dirty' | 'failed'>('saved');
  const [rev, setRev] = useState(rev0 || 1);
  const [tip, setTip] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.6);
  const [pan, setPan] = useState({ x: 20, y: 20 });
  const [ghost, setGhost] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const exportBox = useRef<HTMLDivElement>(null);
  const view = shown?.d ?? p;   // 画的过程中看到的是画到这一步的；画完是能改的这份
  const lay: PidLayout = useMemo(() => layoutPid(view), [view]);
  const check = useMemo(() => checkPid(view, title), [view, title]);
  // 正在画的这一步：指针停在它上面
  const nowStep = building ? steps[Math.min(shownN, steps.length) - 1] : undefined;
  const cursorAt = useMemo(() => {
    const k = shown?.sel;
    if (!k) return null;
    if (k.k === 'eq') { const e = lay.eqs.find((x) => x.id === k.tag); return e ? { x: e.x + e.w * 0.3, y: e.y } : null; }
    if (k.k === 'inst') { const b = lay.bubbles.find((x) => x.inst === k.i); return b ? { x: b.x + 12, y: b.y + 12 } : null; }
    const run = lay.runs.filter((r) => r.line === k.i).sort((a, b) => b.path.length - a.path.length)[0];
    if (!run) return null;
    const a = run.path[Math.floor((run.path.length - 1) / 2)], b = run.path[Math.floor((run.path.length - 1) / 2) + 1] ?? a;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }, [shown, lay]);
  // 画完、放完：换成整张能改的，版本号、撤销记录从这份开始
  useEffect(() => {
    if (wasBuilding.current && !building) { setP(normalize(data)); setRev(rev0 || 1); setUndo([]); setRedo([]); setSel(null); }
    wasBuilding.current = building;
  }, [building, data, rev0]);
  const name = title || s(p.title) || '管道及仪表流程图';

  // 打开时整张放进画布
  const fit = useCallback(() => {
    const el = canvas.current;
    if (!el) return;
    // 正在画：按整张（到目前为止写出来的）放，画的过程中不一直缩放
    const W = building ? tgtLay.width : lay.width, H = building ? tgtLay.height : lay.height;
    const z = Math.max(0.15, Math.min(1.2, (el.clientWidth - 40) / W, (el.clientHeight - 40) / H));
    setZoom(z);
    setPan({ x: (el.clientWidth - W * z) / 2, y: 20 });
  }, [building, tgtLay.width, tgtLay.height, lay.width, lay.height]);
  const fitted = useRef(false);
  useEffect(() => { if (!fitted.current && canvas.current) { fitted.current = true; fit(); } }, [fit]);
  // 助手还在画：图变大了就跟着整张放进来
  useEffect(() => { if (building) fit(); }, [building, fit]);

  // ── 存 ──
  const saveTimer = useRef<number>(0);
  const pending = useRef<{ data: Pid; note: string } | null>(null);
  const flush = useCallback(async () => {
    const job = pending.current;
    if (!job || !sessionId) return;
    pending.current = null;
    setSave('saving');
    try {
      const r = await put<{ rev: number }>(`/api/qa-sessions/${sessionId}/blocks/${encodeURIComponent(draft)}`, { data: job.data, note: job.note });
      setRev(r.rev);
      onChange(job.data, r.rev);
      setSave(pending.current ? 'dirty' : 'saved');
    } catch (e) {
      pending.current = pending.current ?? job;
      setSave('failed');
      setTip(e instanceof ApiError ? `没存上：${e.message}` : '没存上，网络断了？改动还在，稍后会再存');
    }
  }, [sessionId, draft, onChange]);
  useEffect(() => () => { window.clearTimeout(saveTimer.current); void flush(); }, [flush]);

  /** 改一处：进撤销栈、记一句改了什么、过一会儿存。 */
  const apply = useCallback((next: Pid, note: string) => {
    setUndo((u) => [...u.slice(-59), p]);
    setRedo([]);
    const edits = [...p.edits];
    if (note && edits[edits.length - 1] !== note) edits.push(note);
    const withLog = { ...next, edits: edits.slice(-40) };
    setP(withLog);
    pending.current = { data: withLog, note };
    setSave('dirty');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void flush(), 900);
  }, [p, flush]);
  const step = (back: boolean) => {
    const src = back ? undo : redo;
    if (!src.length) return;
    const prev = src[src.length - 1];
    (back ? setUndo : setRedo)(src.slice(0, -1));
    (back ? setRedo : setUndo)((x) => [...x, p]);
    setP(prev);
    pending.current = { data: prev, note: back ? '撤销' : '重做' };
    setSave('dirty');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void flush(), 900);
  };

  // ── 坐标 ──
  const toSheet = (cx: number, cy: number) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: (cx - r.left - pan.x) / zoom, y: (cy - r.top - pan.y) / zoom };
  };
  const hitAt = (cx: number, cy: number): string | null => {
    const el = document.elementFromPoint(cx, cy)?.closest('[data-sel]');
    return el?.getAttribute('data-sel') ?? null;
  };
  const parseSel = (h: string | null): Sel => {
    if (!h) return null;
    const [k, v] = [h.slice(0, h.indexOf(':')), h.slice(h.indexOf(':') + 1)];
    return k === 'eq' ? { k: 'eq', tag: v } : k === 'line' ? { k: 'line', i: Number(v) } : k === 'inst' ? { k: 'inst', i: Number(v) } : null;
  };

  // ── 画布上的鼠标：选中、拖设备、平移、连线、加仪表 ──
  const drag = useRef<{ mode: 'pan' | 'eq'; sx: number; sy: number; px: number; py: number; tag?: string; moved?: boolean } | null>(null);
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('.pide-float')) return;
    const h = parseSel(hitAt(e.clientX, e.clientY));
    if (tool === 'pan' || e.button === 1 || (e.button === 0 && !h && tool === 'select' && e.altKey)) {
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y };
      (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      return;
    }
    if (tool === 'line') { pickForLine(h); return; }
    if (tool === 'inst') { addInstAt(h, 'TI'); return; }
    setSel(h);
    setMenu(null);
    if (h?.k === 'eq') {
      const eq = lay.eqs.find((x) => x.id === h.tag);
      if (eq) {
        drag.current = { mode: 'eq', sx: e.clientX, sy: e.clientY, px: eq.x, py: eq.y, tag: eq.id };
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
      }
    } else if (!h) {
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y };
      (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    }
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (d.mode === 'pan') { setPan({ x: d.px + dx, y: d.py + dy }); return; }
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    const eq = lay.eqs.find((x) => x.id === d.tag);
    if (eq && d.moved) setGhost({ x: eq.left + dx / zoom - 8, y: eq.crown + dy / zoom - 6, w: eq.w + 16, h: eq.foot - eq.crown + 12 });
  };
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setGhost(null);
    if (!d || d.mode !== 'eq' || !d.moved || !d.tag) return;
    const x = Math.max(80, Math.round((d.px + (e.clientX - d.sx) / zoom) / 10) * 10);
    const y = Math.max(80, Math.round((d.py + (e.clientY - d.sy) / zoom) / 10) * 10);
    apply({ ...p, pos: { ...p.pos, [d.tag]: { x, y } } }, say.move(d.tag));
  };
  const onWheel = (e: RWheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      const r = canvas.current!.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const z = Math.max(0.15, Math.min(2.5, zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
      setPan({ x: mx - ((mx - pan.x) * z) / zoom, y: my - ((my - pan.y) * z) / zoom });
      setZoom(z);
    } else setPan({ x: pan.x - e.deltaX, y: pan.y - e.deltaY });
  };
  const zoomBy = (f: number) => {
    const el = canvas.current;
    if (!el) return;
    const mx = el.clientWidth / 2, my = el.clientHeight / 2;
    const z = Math.max(0.15, Math.min(2.5, zoom * f));
    setPan({ x: mx - ((mx - pan.x) * z) / zoom, y: my - ((my - pan.y) * z) / zoom });
    setZoom(z);
  };

  // ── 连管线：点起点设备、再点终点设备；点空白表示从外面来 / 到外面去 ──
  function pickForLine(h: Sel) {
    const tag = h?.k === 'eq' ? h.tag : '';
    if (lineFrom === null) { setLineFrom(tag); setTip(tag ? `从 ${tag} 接出，再点要接到的设备（点空白是去下游）` : '从外面接进来，再点要接到的设备'); return; }
    if (!lineFrom && !tag) { setTip('起点、终点至少一头是设备'); return; }
    if (lineFrom === tag) { setTip('起点和终点是同一台，换一台点'); return; }
    const sample = p.lines.find((l) => !isUtility(l));
    const l: D = { id: nextLineId(p, s(sample?.id)), from: lineFrom, to: tag, size: '', valves: [] };
    if (!lineFrom) l.label = '来自上游';
    if (!tag) l.label = '去下游';
    apply({ ...p, lines: [...p.lines, l] }, `加了管线 ${s(l.id)}（${lineFrom || '上游'} → ${tag || '下游'}）`);
    setSel({ k: 'line', i: p.lines.length });
    setLineFrom(null); setTool('select'); setTip(null);
  }
  function addInstAt(h: Sel, fn: string) {
    const on = h?.k === 'eq' ? h.tag : h?.k === 'line' ? s(p.lines[h.i]?.id) : '';
    if (!on) { setTip(h?.k === 'line' ? '这条管线还没有管线号，先在右边填上管线号' : '仪表要放在设备或管线上'); return; }
    const tag = nextInstTag(p, fn);
    apply({ ...p, instruments: [...p.instruments, { tag, on }] }, say.add(tag, `（装在 ${on}）`));
    setSel({ k: 'inst', i: p.instruments.length });
    setTool('select'); setTip(null);
  }

  // ── 从图形库拖进来 ──
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    let it: Drop;
    try { it = JSON.parse(e.dataTransfer.getData('text/x-pid')) as Drop; } catch { return; }
    const at = toSheet(e.clientX, e.clientY);
    const h = parseSel(hitAt(e.clientX, e.clientY));
    if (it.t === 'eq') {
      const tag = nextEqTag(p, it.kind);
      const eq: D = { tag, type: it.kind, label: KIND_LABEL[it.kind] };
      let next: Pid = { ...p, equipment: [...p.equipment, eq], pos: { ...p.pos, [tag]: { x: Math.round(at.x / 10) * 10, y: Math.round(at.y / 10) * 10 } } };
      let note = say.add(tag, KIND_LABEL[it.kind]);
      if (h?.k === 'line' && inline(it.kind)) { next = splitLine(next, h.i, tag); note += `，接进 ${s(p.lines[h.i]?.id) || '管线'}`; }
      apply(next, note);
      setSel({ k: 'eq', tag });
    } else if (it.t === 'valve') {
      if (h?.k !== 'line') { setTip('阀门要拖到管线上'); return; }
      const auto = it.type === 'control' || it.type === 'on-off';
      const tag = auto ? nextValveTag(p, it.type === 'control' ? 'FV' : 'XV') : '';
      const lines = p.lines.map((l, i) => (i === h.i ? { ...l, valves: [...(l.valves as D[]), { type: it.type, tag }] } : l));
      apply({ ...p, lines }, `在 ${s(p.lines[h.i]?.id) || '管线'} 上加了${it.label}${tag ? ' ' + tag : ''}`);
      setSel({ k: 'line', i: h.i });
    } else {
      if (h?.k !== 'eq' && h?.k !== 'line') { setTip('仪表要拖到设备或管线上'); return; }
      addInstAt(h, it.fn);
    }
  };

  // ── 键盘：删除、撤销、Esc ──
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || building) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); step(!e.shiftKey); return; }
      if (e.key === 'Escape') { setSel(null); setLineFrom(null); setTool('select'); setTip(null); setMenu(null); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); delSel(); }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  });
  function delSel() {
    if (!sel) return;
    if (sel.k === 'eq') apply(removeEq(p, sel.tag), say.del(sel.tag));
    if (sel.k === 'line') apply(removeLine(p, sel.i), say.del(s(p.lines[sel.i]?.id) || '一条管线'));
    if (sel.k === 'inst') apply({ ...p, instruments: p.instruments.filter((_, k) => k !== sel.i) }, say.del(s(p.instruments[sel.i]?.tag)));
    setSel(null);
  }

  // ── 下载、版本 ──
  const [dlMsg, setDlMsg] = useState<string | null>(null);
  const download = async (kind: 'drawio' | 'dxf' | 'pdf') => {
    setMenu(null);
    const el = exportBox.current?.querySelector('svg.pid-svg') as SVGSVGElement | null;
    if (!el) return;
    try { await exportPid(el, kind, name, s(p.drawing_no), lay, setDlMsg); } catch { setDlMsg('导出失败，换个浏览器再试'); }
  };
  const [hist, setHist] = useState<{ rev: number; at: string; note: string; data: D }[] | null>(null);
  const openHist = async () => {
    setMenu(menu === 'hist' ? null : 'hist');
    if (!sessionId) return;
    try { setHist(await get(`/api/qa-sessions/${sessionId}/blocks/${encodeURIComponent(draft)}/history`)); } catch { setHist([]); }
  };

  const items = [...check.hazard, ...check.basic];
  const warns = items.filter((x) => !x.ok).length;
  const saveText = building ? '助手正在画…' : !sessionId ? '这条对话还没存，改动只在这页' : save === 'saved' ? '已保存' : save === 'saving' ? '保存中…' : save === 'failed' ? '没存上' : '有改动';

  return (
    <aside className={'pide' + (building ? ' live' : '')} aria-label="画图栏" aria-busy={building}>
      <div className="pide-hd">
        <b className="pide-t" title={name}>{name}</b>
        <span className="pide-rev">第 {rev} 版 · <i className={save === 'failed' ? 'bad' : ''}>{saveText}</i></span>
        <span className="pide-sp" />
        <button type="button" className="pide-ib" title="撤销（⌘Z）" aria-label="撤销" disabled={!undo.length} onClick={() => step(true)}><Icon name="undo" size={16} /></button>
        <button type="button" className="pide-ib" title="重做（⇧⌘Z）" aria-label="重做" disabled={!redo.length} onClick={() => step(false)}><Icon name="redo" size={16} /></button>
        <button type="button" className={'pide-ib' + (menu === 'hist' ? ' on' : '')} title="改动记录、旧版本" aria-label="改动记录" onClick={() => void openHist()}><Icon name="versions" size={16} /></button>
        <span className="pide-zoom">
          <button type="button" aria-label="缩小" onClick={() => zoomBy(1 / 1.2)}><Icon name="minus" size={14} /></button>
          <button type="button" className="pide-zv" title="整张放进来" onClick={fit}>{Math.round(zoom * 100)}%</button>
          <button type="button" aria-label="放大" onClick={() => zoomBy(1.2)}><Icon name="plus" size={14} /></button>
        </span>
        <button type="button" className={'pide-btn' + (showCheck ? ' on' : '')} onClick={() => setShowCheck(!showCheck)}>
          <Icon name="checks" size={15} />核对{warns > 0 && <em>{warns}</em>}
        </button>
        <button type="button" className={'pide-btn' + (menu === 'dl' ? ' on' : '')} onClick={() => setMenu(menu === 'dl' ? null : 'dl')}><Icon name="download" size={15} />下载</button>
        <button type="button" className="pide-ib" aria-label="关掉画图栏" title="关掉画图栏" onClick={onClose}><Icon name="x" size={16} /></button>
        {menu === 'dl' && (
          <div className="pide-menu dl" role="menu">
            <button type="button" onClick={() => void download('drawio')}><b>draw.io</b><span>设备、阀门是图块，能接着改</span></button>
            <button type="button" onClick={() => void download('dxf')}><b>DXF</b><span>AutoCAD 打开，按图层分</span></button>
            <button type="button" onClick={() => void download('pdf')}><b>PDF（A3）</b><span>打印、发客户</span></button>
          </div>
        )}
        {menu === 'hist' && (
          <div className="pide-menu hist">
            <div className="pide-mh">这次改的</div>
            {p.edits.length === 0 ? <p className="pide-none">还没有手动改过</p> : [...p.edits].reverse().slice(0, 12).map((x, i) => <p key={i} className="pide-log">{x}</p>)}
            <div className="pide-mh">存过的版本</div>
            {hist === null ? <p className="pide-none">读取中…</p> : hist.length === 0 ? <p className="pide-none">还没有旧版本</p> : hist.map((h) => (
              <button type="button" key={h.rev} className="pide-ver" onClick={() => { apply(normalize(h.data), `回到第 ${h.rev} 版`); setMenu(null); }}>
                <b>第 {h.rev} 版</b><span>{h.note || '—'}</span><i>{h.at.slice(5, 16).replace('T', ' ')}</i>
              </button>
            ))}
          </div>
        )}
      </div>
      {dlMsg && <div className="pide-tip">{dlMsg}</div>}

      <div className="pide-body">
        <div className="pide-rail" role="toolbar" aria-label="画图工具">
          <RailBtn on={tool === 'select'} icon="cursor" label="选择、拖动（拖空白处平移）" onClick={() => { setTool('select'); setLineFrom(null); setTip(null); }} />
          <RailBtn on={tool === 'pan'} icon="hand" label="平移画布" onClick={() => { setTool('pan'); setLineFrom(null); setTip(null); }} />
          <RailBtn on={tool === 'line'} icon="spline" label="连管线：先点起点设备，再点终点设备" onClick={() => { setTool('line'); setLineFrom(null); setTip('点起点设备（点空白表示从外面接进来）'); }} />
          <RailBtn on={tool === 'inst'} icon="gauge" label="加仪表：点设备或管线" onClick={() => { setTool('inst'); setTip('点要装仪表的设备或管线'); }} />
          <span className="pide-rail-sep" />
          <RailBtn on={palette !== null} icon="shapes" label="图形库" onClick={() => setPalette(palette ? null : 'eq')} />
        </div>

        <div className={'pide-canvas tool-' + tool} ref={canvas} onPointerDown={building ? undefined : onDown} onPointerMove={building ? undefined : onMove} onPointerUp={building ? undefined : onUp} onWheel={onWheel}
          onDragOver={(e) => e.preventDefault()} onDrop={building ? undefined : onDrop}>
          <div className="pide-paper" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, width: lay.width, height: lay.height }}>
            <Sheet lay={lay} title={name} project={s(view.project)} no={s(view.drawing_no)} notes={view.notes} sel={shown ? shown.sel : sel} edit />
            {ghost && <div className="pide-ghost" style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }} />}
          </div>
          {building && cursorAt && (
            <div className="pide-cursor" style={{ left: pan.x + cursorAt.x * zoom, top: pan.y + cursorAt.y * zoom }} aria-hidden="true">
              <Icon name="cursor" size={20} /><span>{nowStep?.text}</span>
            </div>
          )}
          {building && (
            <div className="pide-hint pide-float pide-live" role="status"><span className="pide-dot" />
              {view.equipment.length > 0
                ? `助手正在画：${view.equipment.length} 台设备、${view.lines.length} 条管线、${view.instruments.length} 个仪表${live ? '' : `（${Math.min(shownN, steps.length)} / ${steps.length} 步）`}。画完就能动手改`
                : '助手正在画，设备马上出来'}
            </div>
          )}
          {!building && tip && <div className="pide-hint pide-float">{tip}<button type="button" aria-label="知道了" onClick={() => setTip(null)}><Icon name="x" size={12} /></button></div>}
          {palette && <Palette tab={palette} setTab={setPalette} onClose={() => setPalette(null)} />}
          {showCheck && !building && <CheckPanel process={check.process} items={items} onPick={(x) => x.sel && setSel(x.sel)} onClose={() => setShowCheck(false)} />}
        </div>

        <Props p={view} lay={lay} sel={shown ? shown.sel : sel} setSel={setSel} apply={apply} onAsk={onAsk} busy={busy} onDelete={delSel} />
      </div>
      {/* 下载用的干净图纸：不带点选、选中框 */}
      <div ref={exportBox} className="pide-export-src" aria-hidden="true">
        <Sheet lay={lay} title={name} project={s(view.project)} no={s(view.drawing_no)} notes={view.notes} />
      </div>
    </aside>
  );
}

function nextValveTag(p: Pid, fn: string): string {
  const nums = p.lines.flatMap((l) => (l.valves as D[]).map((v) => Number(/(\d+)/.exec(parseTag(s(v.tag)).num)?.[1] ?? 0)));
  return `${fn}-${(nums.length ? Math.max(100, ...nums) : 100) + 1}`;
}

function RailBtn({ on, icon, label, onClick }: { on: boolean; icon: string; label: string; onClick: () => void }) {
  return <button type="button" className={'pide-rb' + (on ? ' on' : '')} title={label} aria-label={label} aria-pressed={on} onClick={onClick}><Icon name={icon} size={18} /></button>;
}

// ── 图形库 ──────────────────────────────────────────
function Palette({ tab, setTab, onClose }: { tab: 'eq' | 'valve' | 'inst'; setTab: (t: 'eq' | 'valve' | 'inst') => void; onClose: () => void }) {
  const start = (e: DragEvent, it: Drop) => { e.dataTransfer.setData('text/x-pid', JSON.stringify(it)); e.dataTransfer.effectAllowed = 'copy'; };
  const cell = (key: string, it: Drop, label: string, art: ReactNode, vb: string) => (
    <div key={key} className="pide-pi" draggable onDragStart={(e) => start(e, it)} title={`拖到图上：${label}`}>
      <svg viewBox={vb} width={58} height={40} aria-hidden="true">{art}</svg>
      <span>{label}</span>
    </div>
  );
  return (
    <div className="pide-pal pide-float" onPointerDown={(e) => e.stopPropagation()}>
      <div className="pide-pal-hd"><b>图形库</b><button type="button" aria-label="收起图形库" onClick={onClose}><Icon name="x" size={13} /></button></div>
      <div className="pide-tabs" role="tablist">
        {([['eq', '设备'], ['valve', '阀门'], ['inst', '仪表']] as const).map(([k, t]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>
        ))}
      </div>
      <div className="pide-pal-g">
        {tab === 'eq' && PALETTE_EQ.map((k) => {
          const e = makeEq('', '', k, '', 0, 0);
          const pad = 10, w = e.right - e.left + pad * 2, h = e.foot - e.crown + pad * 2;
          return cell(k, { t: 'eq', kind: k }, KIND_NAMES.find(([x]) => x === k)?.[1] ?? k, <Equipment e={e} />, `${e.left - pad} ${e.crown - pad} ${w} ${h}`);
        })}
        {tab === 'valve' && PALETTE_VALVE.map((v) => cell(v.type, { t: 'valve', type: v.type, label: v.label }, v.label,
          v.type === 'safety' || v.type === 'rupture' ? <Relief x={0} y={4} rupture={v.type === 'rupture'} /> : <g><line x1={-26} y1={0} x2={26} y2={0} stroke="#1a1a1a" strokeWidth={1.6} /><ValveBody type={v.type} x={0} y={0} actuated={v.type === 'control' || v.type === 'on-off'} flowBack={false} /></g>,
          '-30 -34 60 46'))}
        {tab === 'inst' && PALETTE_INST.map((x) => cell(x.fn, { t: 'inst', fn: x.fn }, x.label,
          <InstBubble b={{ tag: x.fn, fn: x.fn, num: '', loc: /C|Z/.test(x.fn.slice(1)) ? 'dcs' : 'field', x: 0, y: 0, inst: -1 }} />, '-26 -24 52 48'))}
      </div>
      <p className="pide-pal-n">{tab === 'eq' ? '拖到图上放下；混合器、换热器、泵这类拖到管线上会自动接进去' : tab === 'valve' ? '拖到管线上' : '拖到设备或管线上'}</p>
    </div>
  );
}

// ── 出图核对 ────────────────────────────────────────
function CheckPanel({ process, items, onPick, onClose }: { process: string; items: CheckItem[]; onPick: (x: CheckItem) => void; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const ok = items.filter((x) => x.ok).length;
  return (
    <div className="pide-chk pide-float" onPointerDown={(e) => e.stopPropagation()}>
      <div className="pide-chk-hd">
        <button type="button" className="pide-chk-t" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name={open ? 'down' : 'right'} size={13} /><b>出图核对</b>{process && <span>· {process}工艺安全控制</span>}
        </button>
        <i>{ok} 项齐全{items.length - ok > 0 ? ` · ${items.length - ok} 处要确认` : ''}</i>
        <button type="button" aria-label="关掉核对" onClick={onClose}><Icon name="x" size={13} /></button>
      </div>
      {open && (
        <ul>
          {items.map((x, i) => (
            <li key={i} className={x.ok ? 'ok' : 'warn'}>
              <button type="button" onClick={() => onPick(x)} disabled={!x.sel}>
                <Icon name={x.ok ? 'check' : 'warn'} size={14} stroke={2.2} /><b>{x.title}</b><span title={x.detail}>{x.detail}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── 右边属性 ────────────────────────────────────────
function Field({ label, value, onCommit, placeholder, mono }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string; mono?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => { if (v.trim() !== value) onCommit(v.trim()); };
  return (
    <label className="pide-f">
      <span>{label}</span>
      <input className={mono ? 'mono' : ''} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={done}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); (e.target as HTMLInputElement).blur(); } }} />
    </label>
  );
}

function Props({ p, lay, sel, setSel, apply, onAsk, busy, onDelete }: {
  p: Pid; lay: PidLayout; sel: Sel; setSel: (s: Sel) => void; apply: (p: Pid, note: string) => void; onAsk: (t: string) => void; busy: boolean; onDelete: () => void;
}) {
  const [ask, setAsk] = useState('');
  const eqOpts = p.equipment.map((e) => s(e.tag));
  const send = (who: string) => {
    const t = ask.trim();
    if (!t || busy) return;
    onAsk(`${who}：${t}`);
    setAsk('');
  };
  const askBox = (who: string) => (
    <div className="pide-ask">
      <textarea rows={2} value={ask} placeholder={`让助手改${who === '整张图' ? '这张图' : '这台'}，比如：${who === '整张图' ? '分相器后面加一级水洗' : '改成两台串联'}`} onChange={(e) => setAsk(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(who); } }} />
      <button type="button" aria-label="发给助手" disabled={!ask.trim() || busy} onClick={() => send(who)}><Icon name="up" size={15} stroke={2.2} /></button>
    </div>
  );

  if (sel?.k === 'eq') {
    const i = p.equipment.findIndex((e) => s(e.tag) === sel.tag);
    const e = p.equipment[i];
    if (!e) return <aside className="pide-props" />;
    const tag = s(e.tag);
    const set = (k: string, v: string, what: string) => apply({ ...p, equipment: p.equipment.map((x, j) => (j === i ? { ...x, [k]: v } : x)) },
      say.field(tag, what, k === 'type' ? KIND_NAMES.find(([x]) => x === v)?.[1] ?? v : v));
    const kind = eqKind(e);
    const nz = lay.nozzles.filter((n) => n.eq === tag && n.name);
    const insts = p.instruments.map((x, k) => ({ x, k })).filter(({ x }) => s(x.on) === tag);
    return (
      <aside className="pide-props">
        <div className="pide-ph"><span>选中的设备</span><b>{tag} {s(e.label)}</b></div>
        <div className="pide-sec">
          <Field label="位号" mono value={tag} onCommit={(v) => { if (v && !eqOpts.includes(v)) { apply(renameEq(p, tag, v), say.field(tag, '位号', v)); setSel({ k: 'eq', tag: v }); } }} />
          <Field label="名称" value={s(e.label)} onCommit={(v) => set('label', v, '名称')} />
          <label className="pide-f"><span>类型</span>
            <select value={kind} onChange={(ev) => set('type', ev.target.value, '类型')}>
              {KIND_NAMES.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
            </select>
          </label>
          <Field label="材质" value={s(e.material)} placeholder="如 316L、碳化硅" onCommit={(v) => set('material', v, '材质')} />
        </div>
        <div className="pide-sec">
          <div className="pide-sh">操作 / 设计条件</div>
          <div className="pide-g2">
            <Field label="操作温度" value={s(e.op_t)} placeholder="填" onCommit={(v) => set('op_t', v, '操作温度')} />
            <Field label="设计温度" value={s(e.design_t)} placeholder="填" onCommit={(v) => set('design_t', v, '设计温度')} />
            <Field label="操作压力" value={s(e.op_p)} placeholder="填" onCommit={(v) => set('op_p', v, '操作压力')} />
            <Field label="设计压力" value={s(e.design_p)} placeholder="填" onCommit={(v) => set('design_p', v, '设计压力')} />
          </div>
        </div>
        {nz.length > 0 && (
          <div className="pide-sec">
            <div className="pide-sh">管口</div>
            {nz.map((n) => {
              const l = n.line != null && n.line >= 0 ? p.lines[n.line] : undefined;
              const other = l ? (s(l.from) === tag ? `→ ${s(l.to) || s(l.label) || '下游'}` : `← ${s(l.from) || s(l.label) || '上游'}`) : '';
              return (
                <button type="button" key={n.name} className="pide-nz" disabled={!l} onClick={() => n.line != null && n.line >= 0 && setSel({ k: 'line', i: n.line })}>
                  <b>{n.name}</b><span>{l ? `${s(l.id) || '管线'} ${other}` : '进料口（没接管线）'}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="pide-sec">
          <div className="pide-sh">装在上面的仪表</div>
          <div className="pide-chips">
            {insts.length === 0 && <span className="pide-none">没有</span>}
            {insts.map(({ x, k }) => <button type="button" key={k} onClick={() => setSel({ k: 'inst', i: k })}>{s(x.tag)}</button>)}
          </div>
        </div>
        <div className="pide-sec foot">
          <button type="button" className="pide-del" onClick={onDelete}><Icon name="trash" size={14} />删掉这台</button>
        </div>
        {askBox(`${tag} ${s(e.label)}`.trim())}
      </aside>
    );
  }

  if (sel?.k === 'line') {
    const i = sel.i;
    const l = p.lines[i];
    if (!l) return <aside className="pide-props" />;
    const id = s(l.id);
    const who = id || '这条管线';
    const set = (patch: D, what: string, v: string) => apply({ ...p, lines: p.lines.map((x, j) => (j === i ? { ...x, ...patch } : x)) }, say.field(who, what, v));
    const vs = l.valves as D[];
    const setValve = (k: number, patch: D, what: string, v: string) => set({ valves: vs.map((x, j) => (j === k ? { ...x, ...patch } : x)) }, what, v);
    return (
      <aside className="pide-props">
        <div className="pide-ph"><span>选中的管线</span><b>{id || '没有管线号'}</b></div>
        <div className="pide-sec">
          <Field label="管线号" mono value={id} placeholder="介质-序号-管径，如 P-1001-25" onCommit={(v) => apply(renameLine(p, i, v), say.field(who, '管线号', v))} />
          <div className="pide-g2">
            <Field label="管径" value={s(l.size)} placeholder="DN25" onCommit={(v) => set({ size: v }, '管径', v)} />
            <Field label="管道等级" value={s(l.spec)} placeholder="填" onCommit={(v) => set({ spec: v }, '管道等级', v)} />
          </div>
          <label className="pide-f"><span>从</span>
            <select value={s(l.from)} onChange={(e) => set({ from: e.target.value }, '起点', e.target.value || '上游')}>
              <option value="">外面接进来</option>{eqOpts.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="pide-f"><span>到</span>
            <select value={s(l.to)} onChange={(e) => set({ to: e.target.value }, '终点', e.target.value || '下游')}>
              <option value="">去外面</option>{eqOpts.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          {(!s(l.from) || !s(l.to)) && <Field label="接续标记" value={s(l.label)} placeholder={!s(l.from) ? '来自哪里' : '去哪里'} onCommit={(v) => set({ label: v }, '接续标记', v)} />}
          <label className="pide-ck"><input type="checkbox" checked={isUtility(l)} onChange={(e) => set({ utility: e.target.checked }, '介质类别', e.target.checked ? '公用工程' : '工艺')} />公用工程（冷却水、蒸汽、氮气…从设备下进上出）</label>
        </div>
        <div className="pide-sec">
          <div className="pide-sh">阀门 <i>{vs.length} 个</i></div>
          {vs.map((v, k) => (
            <div key={k} className="pide-vrow">
              <select value={VALVE_TYPES.includes(s(v.type)) ? s(v.type) : ''} onChange={(e) => setValve(k, { type: e.target.value }, '阀门类型', VALVE_NAME.get(e.target.value) ?? '')}>
                {!VALVE_TYPES.includes(s(v.type)) && <option value="">{s(v.type) || '阀门'}</option>}
                {PALETTE_VALVE.map((x) => <option key={x.type} value={x.type}>{x.label}</option>)}
              </select>
              <ValveTag value={s(v.tag)} actuated={isActuated(v)} onCommit={(t) => setValve(k, { tag: t }, '阀门位号', t)} />
              <button type="button" aria-label="删掉这个阀" onClick={() => set({ valves: vs.filter((_, j) => j !== k) }, '阀门', '')}><Icon name="x" size={13} /></button>
            </div>
          ))}
          <button type="button" className="pide-add" onClick={() => set({ valves: [...vs, { type: 'gate', tag: '' }] }, '阀门', '加了一个闸阀')}><Icon name="plus" size={13} />加一个阀</button>
        </div>
        <div className="pide-sec foot">
          <button type="button" className="pide-del" onClick={onDelete}><Icon name="trash" size={14} />删掉这条管线</button>
        </div>
        {askBox(id ? `管线 ${id}` : '这条管线')}
      </aside>
    );
  }

  if (sel?.k === 'inst') {
    const i = sel.i;
    const x = p.instruments[i];
    if (!x) return <aside className="pide-props" />;
    const tag = s(x.tag);
    const set = (k: string, v: string, what: string) => apply({ ...p, instruments: p.instruments.map((y, j) => (j === i ? { ...y, [k]: v } : y)) }, say.field(tag, what, v));
    const lineOpts = p.lines.map((l) => s(l.id)).filter(Boolean);
    return (
      <aside className="pide-props">
        <div className="pide-ph"><span>选中的仪表</span><b>{tag}</b></div>
        <div className="pide-sec">
          <Field label="位号" mono value={tag} placeholder="如 TICA-101" onCommit={(v) => { if (v) apply(renameInst(p, i, v), say.field(tag, '位号', v)); }} />
          <label className="pide-f"><span>装在</span>
            <select value={s(x.on)} onChange={(e) => set('on', e.target.value, '安装位置')}>
              <optgroup label="设备">{eqOpts.map((t) => <option key={t} value={t}>{t}</option>)}</optgroup>
              <optgroup label="管线">{lineOpts.map((t) => <option key={t} value={t}>{t}</option>)}</optgroup>
            </select>
          </label>
          <label className="pide-f"><span>显示在</span>
            <select value={s(x.location)} onChange={(e) => set('location', e.target.value, '显示位置')}>
              {LOC.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
            </select>
          </label>
          <Field label="用途" value={s(x.service)} placeholder="如 反应温度" onCommit={(v) => set('service', v, '用途')} />
          <Field label="量程" value={s(x.range)} placeholder="填" onCommit={(v) => set('range', v, '量程')} />
          <Field label="信号去" mono value={s(x.signal_to)} placeholder="阀门位号，几个用顿号隔开" onCommit={(v) => set('signal_to', v, '信号去向')} />
        </div>
        <div className="pide-sec foot">
          <button type="button" className="pide-del" onClick={onDelete}><Icon name="trash" size={14} />删掉这块仪表</button>
        </div>
        {askBox(`仪表 ${tag}`)}
      </aside>
    );
  }

  // 什么都没选：整张图的信息
  return (
    <aside className="pide-props">
      <div className="pide-ph"><span>整张图</span><b>{s(p.title) || '管道及仪表流程图'}</b></div>
      <div className="pide-sec">
        <Field label="项目" value={s(p.project)} placeholder="写在标题栏" onCommit={(v) => apply({ ...p, project: v }, say.field('图纸', '项目', v))} />
        <Field label="图号" mono value={s(p.drawing_no)} placeholder="填" onCommit={(v) => apply({ ...p, drawing_no: v }, say.field('图纸', '图号', v))} />
        <Field label="工艺" value={s(p.process)} placeholder="如 硝化（按危险工艺核对）" onCommit={(v) => apply({ ...p, process: v }, say.field('图纸', '工艺', v))} />
      </div>
      <div className="pide-sec">
        <div className="pide-sh">图上的补充说明 <i>最多 3 条</i></div>
        {[0, 1, 2].map((k) => (
          <Field key={k} label={`${5 + k}.`} value={p.notes[k] ?? ''} placeholder={k === 0 ? '如 碳化硅反应器由供应商成套' : ''}
            onCommit={(v) => { const notes = [...p.notes]; notes[k] = v; apply({ ...p, notes: notes.filter(Boolean) }, say.field('图纸', '说明', v)); }} />
        ))}
      </div>
      <div className="pide-sec">
        <div className="pide-sh">怎么改</div>
        <ul className="pide-how">
          <li>点设备、管线、仪表，在这里改属性；拖设备换位置，管线会重新走</li>
          <li>左边「图形库」把设备、阀门、仪表拖到图上</li>
          <li>Delete 删掉选中的，⌘Z 撤销</li>
        </ul>
      </div>
      {askBox('整张图')}
    </aside>
  );
}

function ValveTag({ value, actuated, onCommit }: { value: string; actuated: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input className="mono" value={v} placeholder={actuated ? '位号，如 FV-101' : '位号（可空）'} onChange={(e) => setV(e.target.value)}
    onBlur={() => { if (v.trim() !== value) onCommit(v.trim()); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

