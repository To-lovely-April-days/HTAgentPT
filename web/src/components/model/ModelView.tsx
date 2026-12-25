// 三维模型（STEP）在网页上看：服务器把模型转成三角网格（第一次十几秒，转好的存着），这里画出来。
// 能转、能缩放、能平移，四个标准视角；带零件信息的模型按零件上色，有零件明细（几件、材料、尺寸，按做法分组；点一个只突出它、点眼睛隐藏、
// 能复制成表格贴进 Excel），能拆开看，也能按做法一组一排摆开看。
// 看到的只是外形，要量尺寸、改模型还是下载后用 CAD 软件打开。
import { useEffect, useRef, useState } from 'react';
import { ApiError, download, get } from '../../lib/api';
import { ErrorBox, Spinner } from '../Common';
import { Icon } from '../Icons';
import { createMeshView, weightText } from './meshView';
import type { MeshData, MeshView, PartInfo, ViewName } from './meshView';

const VIEW_NAMES: [ViewName, string][] = [['iso', '轴测'], ['front', '主视'], ['top', '俯视'], ['side', '侧视']];

/** 零件按做法分组（按第一次出现的先后）；都没写做法的是一组、没有组名。 */
export function groupParts(parts: PartInfo[]): { make: string; items: number[] }[] {
  const groups: { make: string; items: number[] }[] = [];
  parts.forEach((p, i) => {
    const g = groups.find((x) => x.make === p.make);
    if (g) g.items.push(i); else groups.push({ make: p.make, items: [i] });
  });
  return groups;
}

/** 零件清单写成表格文字（制表符分列），贴进 Excel 就是一张表。 */
export function partsTable(parts: PartInfo[]): string {
  const rows = [['名称', '数量', '材料', '尺寸', '做法', '重量（kg）']];
  for (const g of groupParts(parts)) for (const i of g.items) {
    const p = parts[i];
    rows.push([p.name, String(p.qty), p.material, p.size, p.make, p.kg > 0 ? String(Math.round(p.kg * 1000) / 1000) : '']);
  }
  return rows.map((r) => r.join('\t')).join('\n');
}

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
  const [spread, setSpread] = useState(false);
  const [copied, setCopied] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const viewer = useRef<MeshView | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null); setError(null); setSlow(false); setNoGl(false);
    const timer = window.setTimeout(() => { if (alive) setSlow(true); }, 2500);
    // v：转换的做法改了就加一（和服务器 ModelMeshService.Version 一起改），免得浏览器还用存着的旧网格
    get<MeshData>(`${src}/mesh?v=4`)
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
    const v = createMeshView(canvas.current, data, { tags: tags.current });
    viewer.current = v;
    if (!v) setNoGl(true);
    setView('iso'); setEdges(true);
    setParts(v?.parts ?? []); setHidden(new Set()); setSel(null); setExplode(0); setSpread(false); setCopied(false);
    return () => { v?.dispose(); viewer.current = null; };
  }, [data]);

  const many = parts.length > 1;
  // 零件明细面板挡住画布左边一块：模型放到剩下那块的正中（面板宽 232，加两边的空）
  useEffect(() => { viewer.current?.setInset(many && listOpen ? 250 : 0); }, [many, listOpen, parts]);
  const pick = (i: number) => { const next = sel === i ? null : i; setSel(next); viewer.current?.setSelected(next); };
  const toggle = (i: number) => {
    const next = new Set(hidden);
    if (next.has(i)) next.delete(i); else next.add(i);
    setHidden(next);
    viewer.current?.setVisible(i, !next.has(i));
  };
  const showAll = () => { hidden.forEach((i) => viewer.current?.setVisible(i, true)); setHidden(new Set()); };
  const pull = (k: number) => { setExplode(k); viewer.current?.setExplode(k / 100); };
  const lay = () => { setSpread(!spread); viewer.current?.setSpread(!spread); };
  const groups = groupParts(parts);
  const totalKg = parts.reduce((n, p) => n + p.kg, 0);
  const copy = async () => {
    try { await navigator.clipboard.writeText(partsTable(parts)); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { setMsg('复制失败'); }
  };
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
            <button type="button" className={'cb-btn m3-dl' + (spread ? ' on' : '')} aria-pressed={spread} title="零件按做法一组一排平放开" onClick={lay}>
              <Icon name="grid" size={13} />摆开
            </button>
            <label className={'m3-pull' + (spread ? ' off' : '')}>
              <span>拆开</span>
              <input type="range" min={0} max={100} step={1} value={explode} disabled={spread} onChange={(e) => pull(Number(e.target.value))} aria-label="拆开多少" />
            </label>
          </>
        )}
        <span className="cb-sp" />
        {msg && <span className="cb-msg">{msg}</span>}
        <button type="button" className="cb-btn m3-dl" onClick={save}><Icon name="download" size={13} />下载 STEP</button>
      </div>
      <div className={'m3-stage' + (data && !noGl ? ' live' : '')}>
        {data && !noGl && <canvas ref={canvas} className="m3-canvas" aria-label={`${fileName} 的三维预览`} />}
        {data && !noGl && <div ref={tags} className="m3-tags" aria-hidden="true" />}
        {data && !noGl && many && listOpen && (
          <div className="m3-parts sc" aria-label="零件明细">
            <div className="m3-parts-h">
              <b>零件明细</b>
              <span className="cb-sp" />
              {hidden.size > 0 && <button type="button" onClick={showAll}>全部显示</button>}
              <button type="button" title="复制成表格，可以直接贴进 Excel" onClick={() => void copy()}>{copied ? '已复制' : '复制清单'}</button>
            </div>
            {groups.map((g) => (
              <div key={g.make} role="list" aria-label={g.make || '零件'}>
                {g.make && <div className="m3-parts-g"><span>{g.make}</span><em>{g.items.reduce((n, i) => n + parts[i].qty, 0)} 件</em></div>}
                {g.items.map((i) => {
                  const p = parts[i];
                  const note = [p.material, p.size, weightText(p.kg)].filter(Boolean).join(' · ');
                  return (
                    <div key={i} role="listitem" className={'m3-part' + (sel === i ? ' on' : '') + (hidden.has(i) ? ' off' : '')}>
                      <button type="button" className="m3-part-n" title={sel === i ? '再点一下取消突出' : '只突出这个零件'} aria-pressed={sel === i} onClick={() => pick(i)}>
                        <i style={{ background: p.color }} />
                        <span className="m3-part-t">
                          <span>{p.name}{p.qty > 1 && <em> × {p.qty}</em>}</span>
                          {note && <small>{note}</small>}
                        </span>
                      </button>
                      <button type="button" className="m3-part-eye" title={hidden.has(i) ? '显示' : '隐藏'} aria-label={(hidden.has(i) ? '显示' : '隐藏') + p.name} aria-pressed={!hidden.has(i)} onClick={() => toggle(i)}>
                        <Icon name="eye" size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
            {totalKg > 0 && <div className="m3-parts-g" title="只算了写了材料、自己做的零件；外购件没算"><span>重量合计（写了材料的）</span><em>约 {weightText(totalKg)}</em></div>}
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
