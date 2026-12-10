// 价格库：采购价格表导入后，助手估算材料成本时按这里查价。
// 看要「查看采购价格」权限；上传、上传新版、删除要「管理价格库」权限（采购、系统管理员）。
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, post, upload } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Perm } from '../../lib/types';
import type { ColumnMap, PriceHit, PriceOverview, PricePreview, PriceTableRow } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';

const FIELDS: [string, string][] = [
  ['name', '名称'], ['spec', '规格'], ['group', '分组'], ['unit', '数量单位'], ['price', '含税单价'], ['price_net', '未税单价'],
  ['price_unit', '计价单位'], ['supplier', '供应商 / 品牌'], ['model', '型号'], ['code', '物料代码'], ['lead', '货期'],
  ['freq', '采购频率'], ['note', '备注'], ['date', '采购日期'], ['tax_rate', '税率'], ['ignore', '不导入'],
];
const fmt = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: v >= 100 ? 0 : 2 });
const price = (lo: number | null, hi: number | null) => (lo == null ? '—' : hi == null || hi === lo ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`);

export default function PricesPage() {
  const { profile } = useAuth();
  const canManage = !!profile?.permissions.includes(Perm.PriceManage);
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const overview = useQuery({ queryKey: ['prices'], queryFn: () => get<PriceOverview>('/api/prices') });
  const [q, setQ] = useState(params.get('q') ?? '');
  const [table, setTable] = useState('');
  const [material, setMaterial] = useState('');
  const [supplier, setSupplier] = useState('');
  const [debounced, setDebounced] = useState(q);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  const search = useQuery({
    queryKey: ['price-search', debounced, table, material, supplier],
    queryFn: () => get<PriceHit[]>(`/api/prices/search?${new URLSearchParams({ q: debounced, table, material, supplier, take: '60' })}`),
    enabled: !!overview.data,
  });
  const [drawer, setDrawer] = useState<{ table: PriceTableRow | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);

  if (overview.isLoading) return <div style={{ padding: 40 }}><Spinner text="载入…" /></div>;
  if (overview.error) return <div style={{ padding: 40 }}><ErrorBox message={overview.error instanceof ApiError ? overview.error.message : '载入失败'} /></div>;
  const o = overview.data!;
  const stale = o.tables.filter((t) => t.stale).length;
  // 「采购记录」「沿用上面的订单」是导入时的说明，不是数据问题：不进「数据问题」那一栏，表名下面标一句「采购记录」
  const INFO = new Set(['ledger', 'filled']);

  const remove = async (t: PriceTableRow) => {
    if (!window.confirm(`删除价格表「${t.name}」和它的全部 ${t.versions} 个版本？删除后助手就查不到这些价格了，不能恢复。`)) return;
    setError(null);
    try { await del(`/api/prices/${t.id}`); void qc.invalidateQueries({ queryKey: ['prices'] }); void qc.invalidateQueries({ queryKey: ['price-search'] }); }
    catch (err) { setError(err instanceof ApiError ? err.message : '删除失败'); }
  };

  // 右边「需要你看一下的」：各张表导入时发现的数据问题，按类归在一起
  const issueKinds = new Map<string, { label: string; count: number; tables: string[]; message: string }>();
  for (const t of o.tables) for (const i of t.issues) {
    if (INFO.has(i.kind)) continue;
    const g = issueKinds.get(i.kind) ?? { label: i.label, count: 0, tables: [], message: i.message };
    g.count += i.count; g.tables.push(t.name); issueKinds.set(i.kind, g);
  }
  const latest = o.tables.map((t) => t.versionDate).filter((d): d is string => !!d).sort().pop();
  const hits = search.data ?? [];
  const cur = hits.find((h) => h.id === sel) ?? null;

  return (
    <div className="pl-page pr">
      <section className="pr-main">
        <header className="pj-head">
          <div className="pj-head-t">
            <h1>价格库</h1>
            <p>{latest ? <>最近一版 <span className="m">{latest}</span> · </> : ''}<span className="m">{o.totalItems.toLocaleString()}</span> 条 · {o.tables.length} 张价格表 · 近 30 天助手查了 <span className="m">{o.queries30d}</span> 次{stale > 0 && <> · <span className="pr-warn">{stale} 张超过 {o.staleMonths} 个月没更新</span></>}</p>
          </div>
          <label className="pj-search pr-q"><Icon name="search" size={14} /><input placeholder="物料代码、名称、规格，如「C276 管」" value={q} onChange={(e) => setQ(e.target.value)} aria-label="查价格" /></label>
          {canManage && <button type="button" className="pbtn cs-new" onClick={() => setDrawer({ table: null })}><Icon name="upload" size={14} />上传价格表</button>}
        </header>
        {error && <div style={{ padding: '10px 18px 0' }}><ErrorBox message={error} /></div>}

        {/* 按价格表切换；材质、供应商在右边细筛 */}
        <div className="pr-tabs" role="tablist" aria-label="价格表">
          <button type="button" role="tab" aria-selected={table === ''} className={table === '' ? 'on' : ''} onClick={() => setTable('')}>全部</button>
          {o.tables.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={table === t.id} className={table === t.id ? 'on' : ''} onClick={() => setTable(t.id)} title={t.stale ? '可能过时' : undefined}>
              {t.name}{t.stale && <i className="pr-dot" aria-label="可能过时" />}
            </button>
          ))}
          <span className="pr-f">
            <select value={material} onChange={(e) => setMaterial(e.target.value)} aria-label="材质">
              <option value="">全部材质</option>{o.materials.map((m) => <option key={m}>{m}</option>)}
            </select>
            <select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="供应商">
              <option value="">全部供应商</option>{o.suppliers.map((m) => <option key={m}>{m}</option>)}
            </select>
          </span>
        </div>
        <div className="pr-note">金额都是元；只写了未税价的按税率推含税价，标「按未税推算」。{hits.length >= 60 ? ' 只显示前 60 条，换个说法或细筛能找得更准。' : ''}</div>

        <div className="pr-list sc">
          <table className="pj-table pr-table">
            <thead><tr><th>物料代码</th><th>名称</th><th>规格</th><th>供应商</th><th>单位</th><th className="r">含税单价</th><th className="r">未税单价</th><th>货期</th><th>采购</th></tr></thead>
            <tbody>
              {search.isLoading && <tr><td colSpan={9}><Spinner text="查找…" /></td></tr>}
              {!search.isLoading && hits.length === 0 && <tr><td colSpan={9} className="pj-mute" style={{ height: 64 }}>{o.tables.length === 0 ? (canManage ? '还没有价格表，点右上角「上传价格表」。' : '还没有价格表，请采购上传。') : '没有查到。换个说法试试（材质 + 品名）。'}</td></tr>}
              {hits.map((h) => {
                const up = (h.changePct ?? 0) > 0, down = (h.changePct ?? 0) < 0;
                return (
                  <tr key={h.id} className={sel === h.id ? 'on' : ''} onClick={() => setSel(sel === h.id ? null : h.id)}>
                    <td className="m pj-mute">{h.code ?? '—'}</td>
                    <td className="pj-strong">{h.name}{h.stale && <span className="pr-tag">可能过时</span>}</td>
                    <td className="m">{h.spec ?? '—'}</td>
                    <td>{h.supplier ?? '—'}{h.model && <span className="m pj-mute"> · {h.model}</span>}</td>
                    <td>{h.priceUnit ?? h.unit ?? '—'}</td>
                    <td className="m r">
                      {h.taxLow == null ? <span className="pj-mute">—</span> : price(h.taxLow, h.taxHigh)}
                      {h.changePct != null && (up || down) && <span className={'pr-chg ' + (up ? 'up' : 'down')}>{up ? '↑' : '↓'}{Math.abs(h.changePct)}%</span>}
                      {h.taxDerived && <span className="pr-sub">按未税推算</span>}
                    </td>
                    <td className="m r">{price(h.netLow, h.netHigh)}</td>
                    <td className="pj-mute">{h.leadTime ?? '—'}</td>
                    <td className="pj-mute">{h.priceDate ? <>{h.purchases} 次 · <span className="m">{h.priceDate}</span></> : `${h.versions} 个版本`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 右：选中一条看这版和上一版；没选时是「需要你看一下的」和各张价格表 */}
      <aside className="pr-side sc">
        {cur ? <ItemPanel h={cur} staleMonths={o.staleMonths} onClose={() => setSel(null)} /> : (
          <>
            <div className="cs-side-h"><span>需要你看一下的{issueKinds.size > 0 ? `（${issueKinds.size} 类）` : ''}</span></div>
            {issueKinds.size === 0 && <p className="cp-tip" style={{ marginTop: 0 }}>导入时没发现数据问题。</p>}
            {[...issueKinds.values()].map((g) => (
              <div key={g.label} className="pr-issue" title={g.message}>
                <b>{g.label}</b>
                <span><span className="m">{g.count}</span> 条 · {g.tables.slice(0, 2).join('、')}{g.tables.length > 2 ? ` 等 ${g.tables.length} 张` : ''}</span>
                <small>{g.message}</small>
              </div>
            ))}
            <div className="cs-sec" style={{ marginTop: 20 }}>价格表</div>
            {o.tables.map((t) => (
              <div key={t.id} className="pr-tb">
                <span className="pr-tb-t"><b>{t.name}</b><small><span className="m">{t.versionDate ?? '—'}</span> · <span className="m">{t.itemCount.toLocaleString()}</span> 条 · {t.versions} 版{t.uploadedBy ? ` · ${t.uploadedBy}` : ''}</small></span>
                <span className={'pj-st pr-age' + (t.stale ? ' warn' : '')}><i />{t.ageMonths === 0 ? '本月' : `${t.ageMonths} 个月`}</span>
                {canManage && (
                  <span className="pr-tb-a">
                    <button type="button" className="dv-link" onClick={() => setDrawer({ table: t })}>上传新版</button>
                    <button type="button" className="dv-link pr-del" onClick={() => void remove(t)}>删除</button>
                  </span>
                )}
              </div>
            ))}
            {o.tables.length === 0 && <p className="cp-tip" style={{ marginTop: 0 }}>还没有价格表。</p>}
          </>
        )}
      </aside>

      {drawer && <ImportDrawer table={drawer.table} onClose={() => setDrawer(null)}
        onDone={() => { setDrawer(null); void qc.invalidateQueries({ queryKey: ['prices'] }); void qc.invalidateQueries({ queryKey: ['price-search'] }); }} />}
    </div>
  );
}

/** 右边：一条价格的这版、上一版、最近一次采购，历次价格一行一个。 */
function ItemPanel({ h, staleMonths, onClose }: { h: PriceHit; staleMonths: number; onClose: () => void }) {
  const hist = useQuery({
    queryKey: ['price-history', h.id],
    queryFn: () => get<{ versionDate: string; taxLow: number | null; taxHigh: number | null; fileName: string }[]>(`/api/prices/items/${h.id}/history`),
  });
  const rows = [...(hist.data ?? [])].sort((a, b) => b.versionDate.localeCompare(a.versionDate));
  const prev = rows[1];
  const unit = h.priceUnit ?? h.unit ?? '';
  return (
    <>
      <div className="cs-side-h"><span>价格详情</span><button type="button" className="dv-x" aria-label="关掉" onClick={onClose}><Icon name="x" size={14} /></button></div>
      <b className="cs-title">{h.name}{h.spec ? ` · ${h.spec}` : ''}</b>
      <div className="cs-kv"><span>这版</span><b className="m">{price(h.taxLow, h.taxHigh)}{unit ? ` 元/${unit}` : ' 元'}</b></div>
      <div className="cs-kv"><span>上一版</span><b className="m">{prev ? `${price(prev.taxLow, prev.taxHigh)}${unit ? ` 元/${unit}` : ' 元'}` : hist.isLoading ? '…' : '—'}</b></div>
      {h.changePct != null && <div className="cs-kv"><span>涨跌</span><b className={'m ' + (h.changePct > 0 ? 'pr-up' : h.changePct < 0 ? 'pr-down' : '')}>{h.changePct > 0 ? '+' : ''}{h.changePct}%</b></div>}
      <div className="cs-kv"><span>未税</span><b className="m">{price(h.netLow, h.netHigh)}</b></div>
      {h.priceDate && <div className="cs-kv"><span>最近一次采购</span><b className="m">{h.priceDate}</b></div>}
      {h.purchases > 1 && h.minTax != null && <div className="cs-kv"><span>历次采购</span><b className="m">{price(h.minTax, h.maxTax)}（{h.purchases} 次）</b></div>}
      <div className="cs-kv"><span>供应商</span><b>{h.supplier ?? '—'}{h.model ? ` · ${h.model}` : ''}</b></div>
      <div className="cs-kv"><span>货期</span><b>{h.leadTime ?? '—'}</b></div>
      <div className="cs-kv"><span>来源</span><b className="m">{h.tableName} #{h.rowNo}</b></div>
      {h.stale && <p className="cs-note">这条价格超过 {staleMonths} 个月没更新，助手报价时会提醒「可能过时」，建议找采购确认。</p>}
      {h.note && <><div className="cs-sec">备注</div><p>{h.note}</p></>}
      {rows.length > 1 && (
        <>
          <div className="cs-sec">历次版本</div>
          {rows.map((r, i) => <div key={i} className="cs-kv"><span className="m">{r.versionDate}</span><b className="m">{price(r.taxLow, r.taxHigh)}</b></div>)}
        </>
      )}
    </>
  );
}

function ImportDrawer({ table, onClose, onDone }: { table: PriceTableRow | null; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<{ fileKey: string; fileName: string } | null>(null);
  const [pv, setPv] = useState<PricePreview | null>(null);
  const [map, setMap] = useState<ColumnMap[]>([]);
  const [name, setName] = useState(table?.name ?? '');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = async (f: { fileKey: string; fileName: string }, m: ColumnMap[] | null, sheet?: string) => {
    setBusy(true); setError(null);
    try {
      const r = await post<PricePreview>('/api/prices/preview', { fileKey: f.fileKey, fileName: f.fileName, tableId: table?.id ?? null, sheet: sheet ?? pv?.sheet ?? null, map: m, tableName: table ? null : name || null });
      setPv(r); setMap(r.map);
      if (!table && !name) setName(r.tableName);
      if (!date) setDate(r.suggestedDate);
    } catch (err) { setError(err instanceof ApiError ? err.message : '读取失败'); }
    finally { setBusy(false); }
  };
  const pick = async (f: File) => {
    setBusy(true); setError(null); setPv(null);
    try {
      const fd = new FormData(); fd.append('file', f);
      const r = await upload<{ fileKey: string; fileName: string; sheets: string[] }>('/api/prices/upload', fd);
      setFile(r);
      await preview(r, null);
    } catch (err) { setError(err instanceof ApiError ? err.message : '上传失败'); setBusy(false); }
  };
  const commit = async () => {
    if (!file || !pv) return;
    setBusy(true); setError(null);
    try {
      await post('/api/prices/commit', { fileKey: file.fileKey, fileName: file.fileName, tableId: table?.id ?? pv.tableId ?? null,
        tableName: table || pv.tableId ? null : name.trim(), sheet: pv.sheet, map, versionDate: date });
      onDone();
    } catch (err) { setError(err instanceof ApiError ? err.message : '导入失败'); setBusy(false); }
  };
  const changed = useMemo(() => pv != null && JSON.stringify(pv.map) !== JSON.stringify(map), [pv, map]);
  const replacing = table ?? (pv?.tableId ? { name: pv.tableName } : null);

  return (
    <aside className="acc-drawer pl-drawer" aria-label="导入价格表">
      <div className="acc-drawer-hd"><b>{table ? `上传新版 · ${table.name}` : '上传价格表'}</b><button type="button" className="refs-x" aria-label="关闭" onClick={onClose}><Icon name="x" size={14} style={{ display: 'block' }} /></button></div>
      <div className="acc-drawer-body sc">
        {error && <ErrorBox message={error} />}
        <label className="pl-drop">
          <input type="file" accept=".xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); }} />
          <b>{file ? file.fileName : '选择 Excel 文件（.xlsx）'}</b>
          <span className="muted">{pv ? `${pv.includedSheets.join('、')} · ${pv.itemCount} 条价格` : '老的 .xls 请先用 Excel 另存为 .xlsx'}</span>
        </label>
        {busy && <Spinner text="读取中…" />}
        {pv && (
          <>
            <div className="pl-row2">
              {replacing
                ? <div className="acc-field"><span>更新哪张表</span><b>{replacing.name}</b><small className="muted">旧版本会保留，用来看价格历史</small></div>
                : <label className="acc-field"><span>价格表名称</span><input className="inp" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>}
              <label className="acc-field"><span>{pv.issues.some((i) => i.kind === 'ledger') ? '这批采购记录截止到' : '这版价格的日期'}</span><input className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            </div>
            {pv.sheets.length > 1 && (
              <label className="acc-field"><span>工作表</span>
                <select className="inp" value={pv.sheet} onChange={(e) => void preview(file!, null, e.target.value)}>
                  {pv.sheets.map((s) => <option key={s}>{s}</option>)}
                </select>
                {pv.includedSheets.length > 1 && <small className="muted">表头一样的工作表会一起导入：{pv.includedSheets.join('、')}</small>}
              </label>
            )}

            <div className="pl-step"><b>① 确认每一列是什么</b><span className="muted">按表头猜的；同一张表以后上传新版会记住</span></div>
            <div className="pl-map">
              {map.filter((m) => m.header || m.field !== 'ignore').map((m) => (
                <div key={m.col} className="pl-map-row">
                  <span className="pl-map-from" title={m.header}>{m.header || `第 ${m.col + 1} 列（没有表头）`}</span>
                  <Icon name="forward" size={14} className="muted" />
                  <select className="inp" aria-label={`${m.header || `第 ${m.col + 1} 列`} 对应`} value={m.field}
                    onChange={(e) => setMap(map.map((x) => (x.col === m.col ? { ...x, field: e.target.value } : x)))}>
                    {FIELDS.map(([k, l]) => <option key={k} value={k}>{l}{m.supplier && ['price', 'price_net', 'model', 'lead'].includes(k) ? ` · ${m.supplier}` : ''}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {changed && <button type="button" className="gbtn" onClick={() => void preview(file!, map)}>按新的对应关系重新读取</button>}

            {pv.diff && (
              <>
                <div className="pl-step"><b>② 和当前版本比</b></div>
                <div className="pl-diff">
                  <div><span>涨价</span><b className="d-up">{pv.diff.up}</b></div>
                  <div><span>降价</span><b className="d-down">{pv.diff.down}</b></div>
                  <div><span>新增</span><b>{pv.diff.added}</b></div>
                  <div><span>删除</span><b className="muted">{pv.diff.removed}</b></div>
                </div>
                {pv.diff.top.slice(0, 5).map((c, i) => (
                  <div key={i} className="pl-change">
                    <span>{c.name} {c.spec}{c.supplier ? ` · ${c.supplier}` : ''}</span>
                    <s className="muted tnum">{c.old != null ? fmt(c.old) : '—'}</s>
                    <b className={'tnum ' + (c.pct > 0 ? 'd-up' : 'd-down')}>{c.new != null ? fmt(c.new) : '—'}（{c.pct > 0 ? '+' : ''}{c.pct}%）</b>
                  </div>
                ))}
              </>
            )}

            <div className="pl-step"><b>{pv.diff ? '③' : '②'} 需要你看一下的{pv.issues.length ? `（${pv.issues.length} 类）` : ''}</b></div>
            {pv.issues.length === 0 && <div className="st-pill ok" style={{ alignSelf: 'flex-start' }}>没有发现问题</div>}
            {pv.issues.map((i) => (
              <div key={i.kind} className={'pl-issue ' + (i.kind === 'unit' || i.kind === 'missing' || i.kind === 'noheader' ? 'warn' : i.kind === 'ledger' ? 'info' : '')}>
                <b>{i.label}{i.count ? ` ${i.count} 行` : ''}</b>
                <span>{i.message}{i.rows.length ? `（第 ${i.rows.slice(0, 8).join('、')}${i.rows.length > 8 ? ' 等' : ''} 行）` : ''}</span>
              </div>
            ))}

            <div className="pl-step"><b>前几条长这样</b></div>
            <div className="dc-scroll">
              <table className="dc-table compact">
                <thead><tr><th>行</th>{pv.sample.some((s) => s.date) && <th>采购日期</th>}<th>名称 · 规格</th><th>供应商</th><th className="num">含税</th><th className="num">未税</th><th>计价单位</th></tr></thead>
                <tbody>
                  {pv.sample.map((s, i) => (
                    <tr key={i}><td className="tnum muted">{s.rowNo}</td>{pv.sample.some((x) => x.date) && <td className="tnum">{s.date ?? '—'}</td>}
                      <td><span className="cell-main">{s.name}</span><span className="cell-sub">{s.spec}</span></td>
                      <td>{s.supplier ?? '—'}</td><td className="num tnum">{price(s.taxLow, s.taxHigh)}</td><td className="num tnum muted">{price(s.netLow, s.netHigh)}</td><td>{s.priceUnit ?? '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <div className="acc-drawer-f">
        <button type="button" className="gbtn" onClick={onClose}>取消</button>
        <button type="button" className="pbtn" disabled={!pv || busy || changed || !date || (!replacing && !name.trim())} onClick={() => void commit()}>
          {replacing ? '确认导入，替换为新版' : '确认导入'}
        </button>
      </div>
    </aside>
  );
}
