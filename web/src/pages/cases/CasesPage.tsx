// B2 案例检索（和设计稿 Cases2 一样）：一张白卡，顶上标题和「录入案例」，下面一行条件（设备型号、报警代码、故障现象关键词），
// 结果是一张表，点一行右边出这条案例的现象、原因、处理和状态。
// 同型归并（FR-8.6）照旧：同一设备型号归为一组，每组先给 3 条，其余点「展开」，避免常见型号把别的型号挤出首屏。
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, post, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Perm } from '../../lib/types';
import type { CaseDetailData, CaseModelGroup, CaseRow, CaseSyncStatus } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';

interface Filters { deviceModel: string; alarmCode: string; keyword: string; }
const EMPTY: Filters = { deviceModel: '', alarmCode: '', keyword: '' };

const SYNC: Record<CaseSyncStatus, [string, string]> = {
  Local: ['只在本公司', 'var(--ink-4)'], Pending: ['待总部审核', 'var(--cls-int)'], Shared: ['已共享', 'var(--ok)'], Rejected: ['总部驳回', 'var(--brand)'],
};
const day = (iso: string) => iso.slice(0, 10);

export default function CasesPage() {
  const nav = useNavigate();
  const { profile } = useAuth();
  const canWrite = profile?.permissions.includes(Perm.CaseWrite) ?? false;
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [groups, setGroups] = useState<CaseModelGroup[] | null>(null);
  const [expanded, setExpanded] = useState<Record<string, CaseRow[]>>({});
  const [sort, setSort] = useState<'rel' | 'time'>('rel');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);

  const run = useCallback(async (f: Filters) => {
    setBusy(true);
    setError(null);
    setExpanded({});
    try {
      setGroups(await post<CaseModelGroup[]>('/api/cases/search-grouped', {
        deviceModel: f.deviceModel.trim() || null,
        alarmCode: f.alarmCode.trim() || null,
        keyword: f.keyword.trim() || null,
      }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '检索失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void run(EMPTY); }, [run]);

  const expand = async (model: string) => {
    const rows = await post<CaseRow[]>('/api/cases/search', {
      deviceModel: model,
      alarmCode: filters.alarmCode.trim() || null,
      keyword: filters.keyword.trim() || null,
      limit: 500,
    });
    setExpanded((e) => ({ ...e, [model]: rows }));
  };

  const detail = useQuery({ queryKey: ['case', sel], enabled: !!sel, queryFn: () => get<CaseDetailData>(`/api/cases/${sel}`) });

  const total = groups?.reduce((s, g) => s + g.count, 0) ?? 0;
  const byTime = (rows: CaseRow[]) => (sort === 'time' ? [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : rows);
  const d = sel ? detail.data : undefined;

  return (
    <div className="cs">
      <header className="pj-head">
        <div className="pj-head-t">
          <h1>案例</h1>
          <p>售后处理过的故障；本公司录入立刻能查，提交总部审核通过后进集团共享库。</p>
        </div>
        {canWrite && <button type="button" className="pbtn cs-new" onClick={() => nav('/cases/new')}><Icon name="plus" size={14} />录入案例</button>}
      </header>

      <form className="cs-bar" onSubmit={(e) => { e.preventDefault(); void run(filters); }}>
        <label className="cs-f" style={{ width: 180 }}>
          <span>设备型号</span>
          <input className="m" value={filters.deviceModel} placeholder="如 CJF-5L" onChange={(e) => setFilters({ ...filters, deviceModel: e.target.value })} />
        </label>
        <label className="cs-f" style={{ width: 140 }}>
          <span>报警代码</span>
          <input className="m" value={filters.alarmCode} placeholder="如 E-17" onChange={(e) => setFilters({ ...filters, alarmCode: e.target.value })} />
        </label>
        <label className="cs-f" style={{ flex: 1, minWidth: 180 }}>
          <span>故障现象关键词</span>
          <input value={filters.keyword} placeholder="如：搅拌 停机" onChange={(e) => setFilters({ ...filters, keyword: e.target.value })} />
        </label>
        <button type="submit" className="pbtn cs-go" disabled={busy}><Icon name="search" size={14} />检索</button>
        <button type="button" className="gbtn cs-go" onClick={() => { setFilters(EMPTY); setSel(null); void run(EMPTY); }}>重置</button>
      </form>

      {error && <div style={{ padding: 16 }}><ErrorBox message={error} /></div>}
      {!error && !groups && <div style={{ padding: 40 }}><Spinner text="正在检索…" /></div>}
      {!error && groups && (
        <div className="cs-body">
          <div className="cs-list sc">
            <div className="cs-sum">
              <span>命中 <b className="m">{total}</b> 条{groups.length > 1 ? ` · 按设备型号归成 ${groups.length} 组` : ''}</span>
              <span className="cs-sort" role="group" aria-label="排序">
                <button type="button" className={sort === 'rel' ? 'on' : ''} onClick={() => setSort('rel')}>相关度</button>
                <button type="button" className={sort === 'time' ? 'on' : ''} onClick={() => setSort('time')}>时间</button>
              </span>
            </div>
            {groups.length === 0 ? (
              <div className="pj-empty">
                <b>没有匹配的案例</b>
                <span>设备型号和报警代码是精确匹配，关键词匹配现象、原因和处理步骤全文。也可以到对话里用自己的话描述现象，措辞不同也能找到。</span>
              </div>
            ) : (
              <table className="pj-table cs-table">
                <thead>
                  <tr><th>案例</th><th>设备</th><th>报警</th><th>来源</th><th>状态</th><th className="r">更新</th></tr>
                </thead>
                {groups.map((g) => {
                  const rows = expanded[g.deviceModel] ?? g.top;
                  const rest = g.count - rows.length;
                  return (
                    <tbody key={g.deviceModel}>
                      {groups.length > 1 && (
                        <tr className="cs-grp">
                          <td colSpan={6}>
                            <span className="m">{g.deviceModel}</span>
                            <span>本公司 <span className="m">{g.ownCount}</span> 条{g.sharedCount > 0 && <> · 共享库 <span className="m">{g.sharedCount}</span> 条</>}</span>
                          </td>
                        </tr>
                      )}
                      {byTime(rows).map((c) => {
                        const [label, dot] = c.sourceCompany ? (['已共享', 'var(--ok)'] as [string, string]) : SYNC[c.syncStatus];
                        return (
                          <tr key={c.id} className={sel === c.id ? 'on' : ''} onClick={() => setSel(sel === c.id ? null : c.id)}>
                            <td className="pj-strong cs-ph" title={c.phenomenon}>{c.phenomenon}</td>
                            <td className="m">{c.deviceModel}</td>
                            <td>{c.alarmCode ? <span className="m cs-alarm">{c.alarmCode}</span> : <span className="pj-mute">—</span>}</td>
                            <td className="pj-mute">{c.sourceCompany ? `共享库 · ${c.sourceCompany}` : '本公司'}</td>
                            <td><span className="pj-st"><i style={{ background: dot }} />{label}</span></td>
                            <td className="m r pj-mute">{day(c.updatedAt).slice(5).replace('-', '/')}</td>
                          </tr>
                        );
                      })}
                      {rest > 0 && (
                        <tr className="cs-rest">
                          <td colSpan={6}><button type="button" onClick={() => void expand(g.deviceModel)}>展开其余 {rest} 条</button></td>
                        </tr>
                      )}
                    </tbody>
                  );
                })}
              </table>
            )}
          </div>

          {/* 右：选中的案例 */}
          {sel && (
            <aside className="cs-side sc" aria-label="案例详情">
              <div className="cs-side-h">
                <span>案例详情</span>
                <button type="button" className="dv-x" aria-label="关掉" onClick={() => setSel(null)}><Icon name="x" size={14} /></button>
              </div>
              {detail.isLoading && <Spinner text="正在读…" />}
              {!!detail.error && <ErrorBox message="这条案例读不出来，可能已被删除或你没有权限。" />}
              {d && (
                <>
                  <b className="cs-title">{d.phenomenon}</b>
                  <div className="cs-kv"><span>设备</span><b className="m">{d.deviceModel}</b></div>
                  <div className="cs-kv"><span>报警</span><b className="m">{d.alarmCode ?? '—'}</b></div>
                  <div className="cs-kv"><span>来源</span><b>{d.sourceCompany ? `共享库 · ${d.sourceCompany}` : '本公司'}</b></div>
                  <div className="cs-kv"><span>状态</span><b><span className="pj-st"><i style={{ background: d.sourceCompany ? 'var(--ok)' : SYNC[d.syncStatus][1] }} />{d.sourceCompany ? '已共享' : SYNC[d.syncStatus][0]}</span></b></div>
                  {d.syncStatus === 'Rejected' && d.rejectReason && <div className="cs-note">总部驳回的原因：{d.rejectReason}</div>}
                  <div className="cs-sec">原因</div><p>{d.causeAnalysis || '—'}</p>
                  <div className="cs-sec">处理</div><p>{d.steps || '—'}</p>
                  {d.spareParts && <><div className="cs-sec">备件</div><p>{d.spareParts}</p></>}
                  <div className="cs-sec">结果</div><p>{d.result || '—'}</p>
                  <div className="cs-kv"><span>录入</span><b className="m">{day(d.createdAt)}</b></div>
                  <div className="cs-kv"><span>最近修改</span><b className="m">{day(d.updatedAt)}</b></div>
                  <button type="button" className="gbtn cs-open" onClick={() => nav(`/cases/${d.id}`)}>打开完整案例<Icon name="right" size={13} /></button>
                </>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
