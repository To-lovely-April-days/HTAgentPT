// 三维模型（STEP）在网页上看：服务器把模型转成三角网格（第一次十几秒，转好的存着），这里画出来。
// 能转、能缩放、能平移，四个标准视角；带零件信息的模型按零件上色，有零件清单（点一个只突出它、点眼睛隐藏），能拆开看。
// 看到的只是外形，要量尺寸、改模型还是下载后用 CAD 软件打开。
import { useEffect, useRef, useState } from 'react';
import { ApiError, download, get } from '../../lib/api';
import { ErrorBox, Spinner } from '../Common';
import { Icon } from '../Icons';
import { createMeshView } from './meshView';
import type { MeshData, MeshView, PartInfo, ViewName } from './meshView';

const VIEW_NAMES: [ViewName, string][] = [['iso', '轴测'], ['front', '主视'], ['top', '俯视'], ['side', '侧视']];

/** 外包尺寸，毫米：长 × 宽 × 高（X × Y × Z）。 */
export function boxText(box: number[]): string {
  if (box.length !== 6) return '';
  const n = (x: number) => (Math.abs(x) >= 100 ? Math.round(x).toString() : (Math.round(x * 10) / 10).toString());
  return `${n(box[3] - box[0])} × ${n(box[4] - box[1])} × ${n(box[5] - box[2])} mm`;
}

export function ModelView({ src, fileName }: { src: string; fileName: string }) {
  const [data, setData] = useState<MeshData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [view, setView] = useState<ViewName>('iso');
  const [edges, setEdges] = useState(true);
  const [noGl, setNoGl] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [parts, setParts] = useState<PartInfo[]>([]);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState<number | null>(null);
  const [explode, setExplode] = useState(0);
  const [listOpen, setListOpen] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<MeshView | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null); setError(null); setSlow(false); setNoGl(false);
    const timer = window.setTimeout(() => { if (alive) setSlow(true); }, 2500);
    // v：转换的做法改了就加一（和服务器 ModelMeshService.Version 一起改），免得浏览器还用存着的旧网格
    get<MeshData>(`${src}/mesh?v=3`)
      .then((d) => {
        if (!alive) return;
        if (!Array.isArray(d?.v) || !Array.isArray(d?.t) || d.t.length < 3) setError('这个模型里没有能显示的面；模型文件可以照常下载，用 CAD 软件打开。');
        else setData(d);
      })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? e.message : '三维预览没能加载出来，可以先下载模型文件。'); })
      .finally(() => window.clearTimeout(timer));
    return () => { alive = false; window.clearTimeout(timer); };
  }, [src]);

  useEffect(() => {
    if (!data || !canvas.current) return;
    const v = createMeshView(canvas.current, data);
    viewer.current = v;
    if (!v) setNoGl(true);
    setView('iso'); setEdges(true);
    setParts(v?.parts ?? []); setHidden(new Set()); setSel(null); setExplode(0);
    return () => { v?.dispose(); viewer.current = null; };
  }, [data]);

  const many = parts.length > 1;
  const pick = (i: number) => { const next = sel === i ? null : i; setSel(next); viewer.current?.setSelected(next); };
  const toggle = (i: number) => {
    const next = new Set(hidden);
    if (next.has(i)) next.delete(i); else next.add(i);
    setHidden(next);
    viewer.current?.setVisible(i, !next.has(i));
  };
  const showAll = () => { hidden.forEach((i) => viewer.current?.setVisible(i, true)); setHidden(new Set()); };
  const pull = (k: number) => { setExplode(k); viewer.current?.setExplode(k / 100); };
  const save = () => { setMsg(null); void download(src, fileName).catch((e: unknown) => setMsg(e instanceof ApiError ? e.message : '下载失败')); };

  return (
    <div className="m3">
      <div className="m3-bar">
        <div className="m3-seg" role="group" aria-label="视角">
          {VIEW_NAMES.map(([k, label]) => (
            <button key={k} type="button" className={'cb-btn' + (view === k ? ' on' : '')} aria-pressed={view === k} disabled={!data || noGl}
              onClick={() => { setView(k); viewer.current?.setView(k); }}>{label}</button>
          ))}
        </div>
        <button type="button" className={'cb-btn' + (edges ? ' on' : '')} aria-pressed={edges} disabled={!data || noGl}
          onClick={() => { setEdges(!edges); viewer.current?.setEdges(!edges); }}>棱线</button>
        {many && (
          <>
            <button type="button" className={'cb-btn m3-dl' + (listOpen ? ' on' : '')} aria-pressed={listOpen} onClick={() => setListOpen(!listOpen)}>
              <Icon name="layers" size={13} />零件 {parts.length}
            </button>
            <label className="m3-pull">
              <span>拆开</span>
              <input type="range" min={0} max={100} step={1} value={explode} onChange={(e) => pull(Number(e.target.value))} aria-label="拆开多少" />
            </label>
          </>
        )}
        <span className="cb-sp" />
        {msg && <span className="cb-msg">{msg}</span>}
        <button type="button" className="cb-btn m3-dl" onClick={save}><Icon name="download" size={13} />下载 STEP</button>
      </div>
      <div className={'m3-stage' + (data && !noGl ? ' live' : '')}>
        {data && !noGl && <canvas ref={canvas} className="m3-canvas" aria-label={`${fileName} 的三维预览`} />}
        {data && !noGl && many && listOpen && (
          <div className="m3-parts sc" role="list" aria-label="零件清单">
            <div className="m3-parts-h">
              <b>零件</b>
              {hidden.size > 0 && <button type="button" onClick={showAll}>全部显示</button>}
            </div>
            {parts.map((p, i) => (
              <div key={i} role="listitem" className={'m3-part' + (sel === i ? ' on' : '') + (hidden.has(i) ? ' off' : '')}>
                <button type="button" className="m3-part-n" title={sel === i ? '再点一下取消突出' : '只突出这个零件'} aria-pressed={sel === i} onClick={() => pick(i)}>
                  <i style={{ background: p.color }} />
                  <span>{p.name}</span>
                </button>
                <button type="button" className="m3-part-eye" title={hidden.has(i) ? '显示' : '隐藏'} aria-label={(hidden.has(i) ? '显示' : '隐藏') + p.name} aria-pressed={!hidden.has(i)} onClick={() => toggle(i)}>
                  <Icon name="eye" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
        {!data && !error && (
          <div className="m3-wait">
            <Spinner text={slow ? '正在把模型转成网页上能看的样子，第一次要十几秒…' : '正在打开三维模型…'} />
          </div>
        )}
        {error && <div className="m3-wait"><ErrorBox message={error} /></div>}
        {noGl && <div className="m3-wait"><ErrorBox message="这个浏览器没开三维显示（WebGL），看不了三维预览；模型文件可以照常下载。" /></div>}
      </div>
      {data && !noGl && (
        <div className="pv-ft m3-ft">
          <span>外形 {boxText(data.box)}</span>
          <span className="cb-sp" />
          <span>左键拖动旋转 · 滚轮缩放 · 右键拖动平移 · 双击放回正中</span>
        </div>
      )}
    </div>
  );
}
