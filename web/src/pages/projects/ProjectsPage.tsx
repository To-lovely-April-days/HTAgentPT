// A2 项目台账（和设计稿 PrjList2 一样）：左边一张筛选卡（搜项目号、客户、设备型号；勾状态、设备、年份，每项写有几个），右边列表卡。
// 进页面时从台账读回你能看到的项目（结构化查询，不经模型），勾选、搜索都在本页上筛。
// 合同金额是字段级机密：没有机密权限时，列和金额区间筛选都不出现（只藏列不藏筛选等于留了反推通道）；裁剪本身在服务层。
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { post, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DELIVERY_LABEL } from '../../lib/types';
import type { ProjectRow, ProjectSearchResult } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';

/** 一次最多读回多少个项目（服务端上限 1000）。 */
const LIMIT = 1000;
/** 年份勾选：最近几年各一项，再早的并成「更早」。 */
const YEAR_ITEMS = 3;
/** 设备先摆几种，其余点「更多」。 */
const DEVICE_ITEMS = 8;

interface Sel { status: string[]; device: string[]; year: string[]; q: string; minWan: string; maxWan: string }
const EMPTY: Sel = { status: [], device: [], year: [], q: '', minWan: '', maxWan: '' };
type Facet = 'status' | 'device' | 'year';

const STATUS_DOT: Record<string, string> = { InProgress: 'var(--accent)', Delivered: 'var(--ok)', Closed: 'var(--ink-4)' };

export default function ProjectsPage() {
  const nav = useNavigate();
  const { profile } = useAuth();
  // 与服务端同一条判定：金额可见 = 可访问机密密级。前端只决定要不要画筛选项。
  const amountAllowed = profile?.classifications.includes('Confidential') ?? false;

  const [data, setData] = useState<ProjectSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Sel>(EMPTY);
  const [moreDevices, setMoreDevices] = useState(false);

  useEffect(() => {
    let live = true;
    post<ProjectSearchResult>('/api/projects/search', { limit: LIMIT })
      .then((r) => { if (live) setData(r); })
      .catch((err) => { if (live) setError(err instanceof ApiError ? err.message : '读取台账失败，请稍后重试'); });
    return () => { live = false; };
  }, []);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const amountVisible = !!data?.amountVisible;

  // 年份：最近 YEAR_ITEMS 年各一项，其余并成「更早」
  const years = useMemo(() => [...new Set(rows.map((r) => r.year))].sort((a, b) => b - a), [rows]);
  const recentYears = years.slice(0, YEAR_ITEMS);
  const yearKey = (y: number) => (recentYears.includes(y) ? String(y) : 'older');

  /** 这一行是否满足当前条件；except 指定的那一组不看（算这一组每项的条数时用）。 */
  const match = (r: ProjectRow, except?: Facet) => {
    if (except !== 'status' && sel.status.length > 0 && !sel.status.includes(r.deliveryStatus ?? '')) return false;
    if (except !== 'device' && sel.device.length > 0 && !sel.device.includes(r.deviceType)) return false;
    if (except !== 'year' && sel.year.length > 0 && !sel.year.includes(yearKey(r.year))) return false;
    const q = sel.q.trim().toLowerCase();
    if (q && ![r.projectNo, r.customerName, r.deviceType, r.deviceModel ?? '', r.specParams ?? ''].some((v) => v.toLowerCase().includes(q))) return false;
    if (amountVisible) {
      const min = sel.minWan ? Number(sel.minWan) * 10000 : null;
      const max = sel.maxWan ? Number(sel.maxWan) * 10000 : null;
      if (min != null && (r.contractAmount ?? -1) < min) return false;
      if (max != null && (r.contractAmount == null || r.contractAmount > max)) return false;
    }
    return true;
  };
  const shown = rows.filter((r) => match(r));
  const count = (f: Facet, key: string) => rows.filter((r) => match(r, f) && (
    f === 'status' ? (r.deliveryStatus ?? '') === key : f === 'device' ? r.deviceType === key : yearKey(r.year) === key)).length;

  const devices = useMemo(() => {
    const n = new Map<string, number>();
    rows.forEach((r) => n.set(r.deviceType, (n.get(r.deviceType) ?? 0) + 1));
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  }, [rows]);

  const toggle = (f: Facet, key: string) => setSel((s) => ({ ...s, [f]: s[f].includes(key) ? s[f].filter((x) => x !== key) : [...s[f], key] }));
  const anySel = sel.status.length + sel.device.length + sel.year.length > 0 || !!sel.q.trim() || !!sel.minWan || !!sel.maxWan;

  const total = amountVisible ? shown.reduce((s, r) => s + (r.contractAmount ?? 0), 0) : null;
  const picked = [...sel.status.map((k) => DELIVERY_LABEL[k] ?? k), ...sel.device, ...sel.year.map((y) => (y === 'older' ? '更早' : y))];

  const exportCsv = () => {
    const head = ['项目编号', '客户名称', '年份', '设备类型', '设备型号', '规模参数', '交付状态', ...(amountVisible ? ['合同金额'] : []), '负责人'];
    // 防公式注入：以 =+-@ 开头的单元格前置单引号
    const esc = (v: string | number | null | undefined) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@]/.test(s)) s = `'${s}`;
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head.map(esc).join(',')];
    for (const r of shown) {
      lines.push([r.projectNo, r.customerName, r.year, r.deviceType, r.deviceModel ?? '', r.specParams ?? '',
        r.deliveryStatus ? DELIVERY_LABEL[r.deliveryStatus] ?? r.deliveryStatus : '',
        ...(amountVisible ? [r.contractAmount ?? ''] : []), r.ownerName ?? ''].map(esc).join(','));
    }
    const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `项目台账-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const box = (f: Facet, key: string, label: string) => (
    <label key={key} className={'pj-ck' + (sel[f].includes(key) ? ' on' : '')}>
      <input type="checkbox" checked={sel[f].includes(key)} onChange={() => toggle(f, key)} />
      <span className="pj-ck-t">{label}</span>
      <em>{count(f, key)}</em>
    </label>
  );

  return (
    <div className="pj">
      {/* 左：筛选 */}
      <aside className="pj-side sc" aria-label="筛选">
        <label className="pj-search">
          <Icon name="search" size={14} />
          <input value={sel.q} onChange={(e) => setSel({ ...sel, q: e.target.value })} placeholder="项目号、客户、设备型号" />
        </label>
        <div className="pj-grp">状态</div>
        {Object.entries(DELIVERY_LABEL).map(([k, v]) => box('status', k, v))}
        {devices.length > 0 && <div className="pj-grp">设备</div>}
        {(moreDevices ? devices : devices.slice(0, DEVICE_ITEMS)).map((d) => box('device', d, d))}
        {devices.length > DEVICE_ITEMS && (
          <button type="button" className="pj-more" onClick={() => setMoreDevices(!moreDevices)}>
            {moreDevices ? '收起' : `更多 ${devices.length - DEVICE_ITEMS} 种`}
          </button>
        )}
        {years.length > 0 && <div className="pj-grp">年份</div>}
        {recentYears.map((y) => box('year', String(y), String(y)))}
        {years.length > YEAR_ITEMS && box('year', 'older', '更早')}
        {amountAllowed && (
          <>
            <div className="pj-grp">合同金额 <span className="pill pill-conf pj-conf">机密</span></div>
            <div className="pj-range">
              <input className="m" inputMode="decimal" placeholder="不限" value={sel.minWan} onChange={(e) => setSel({ ...sel, minWan: e.target.value.replace(/[^\d.]/g, '') })} />
              <span>—</span>
              <input className="m" inputMode="decimal" placeholder="不限" value={sel.maxWan} onChange={(e) => setSel({ ...sel, maxWan: e.target.value.replace(/[^\d.]/g, '') })} />
              <span>万</span>
            </div>
          </>
        )}
        {anySel && <button type="button" className="pj-clear" onClick={() => setSel(EMPTY)}>清空条件</button>}
      </aside>

      {/* 右：列表 */}
      <section className="pj-main">
        <header className="pj-head">
          <div className="pj-head-t">
            <h1>项目</h1>
            <p>
              {data ? <>你能看到的 <b className="m">{shown.length}</b> 个{picked.length > 0 ? `（${picked.join('、')}）` : ''}</> : '正在读台账'}
              {' · '}数据来自项目台账，不经模型
              {total != null && shown.length > 0 && <> · 合计 <span className="m">¥ {total.toLocaleString()}</span></>}
            </p>
          </div>
          <button type="button" className="gbtn pj-export" onClick={exportCsv} disabled={shown.length === 0}><Icon name="download" size={14} />导出台账</button>
        </header>

        {error && <div style={{ padding: 16 }}><ErrorBox message={error} /></div>}
        {!error && !data && <div style={{ padding: 40 }}><Spinner text="正在读台账…" /></div>}
        {!error && data && shown.length > 0 && (
          <div className="pj-list sc">
            <table className="pj-table">
              <thead>
                <tr>
                  <th>项目号</th><th>客户</th><th>设备</th><th>规模参数</th><th>年份</th><th>状态</th>
                  {amountVisible && <th className="r">合同金额</th>}
                  <th>负责人</th><th className="r">更新</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.projectNo} onClick={() => nav(`/projects/${encodeURIComponent(r.projectNo)}`)}>
                    <td className="m pj-no">{r.projectNo}</td>
                    <td className="pj-strong">{r.customerName}</td>
                    <td>{r.deviceType}{r.deviceModel ? <span className="m pj-mute"> · {r.deviceModel}</span> : null}</td>
                    <td className="pj-mute pj-ell" title={r.specParams ?? undefined}>{r.specParams ?? '—'}</td>
                    <td className="m">{r.year}</td>
                    <td>
                      {r.deliveryStatus
                        ? <span className="pj-st"><i style={{ background: STATUS_DOT[r.deliveryStatus] ?? 'var(--ink-4)' }} />{DELIVERY_LABEL[r.deliveryStatus] ?? r.deliveryStatus}</span>
                        : '—'}
                    </td>
                    {amountVisible && <td className="m r">{r.contractAmount != null ? `¥ ${r.contractAmount.toLocaleString()}` : '—'}</td>}
                    <td>{r.ownerName ?? '—'}</td>
                    <td className="m r pj-mute">{r.updatedAt.slice(5, 10).replace('-', '/')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length >= LIMIT && <div className="pj-foot">只读了最近 {LIMIT} 个项目；更早的请在左上角搜项目号或客户。</div>}
          </div>
        )}
        {/* 没有结果：台账按字段精确匹配，没命中就是台账里确实没有，不是「可能相关但分数不够」 */}
        {!error && data && shown.length === 0 && (
          <div className="pj-empty">
            <b>{rows.length === 0 ? '台账里还没有你能看到的项目' : '没有符合条件的项目'}</b>
            <span>{rows.length === 0
              ? '项目台账由管理员在「元数据与词表」里维护。确认项目存在但看不到，多半是还没登记，联系管理员补录。'
              : '台账按字段精确匹配，没有命中就是台账里确实没有这样的记录。可以去掉几个条件再看。'}</span>
            {anySel && <button type="button" className="gbtn" onClick={() => setSel(EMPTY)}>清空条件</button>}
          </div>
        )}
      </section>
    </div>
  );
}
