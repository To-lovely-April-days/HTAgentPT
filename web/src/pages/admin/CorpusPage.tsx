import { useNavigate, useSearchParams } from 'react-router-dom';
// E1 语料管理（文档列表）+ E3 解析任务队列。
// FR-1.2 上传后不自动解析（解析占算力，与在线问答共用资源）；
// FR-1.7 失败必须给出具体原因；10.3 「等待」与「失败」是两回事，分开呈现。
import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, del, download, ApiError } from '../../lib/api';
import { CLS_PILL, CLS_LABEL, PARSE_LABEL, isEncrypted } from '../../lib/types';
import type { DocRow, KbRow, ParseJobRow, ParseStatus } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import UploadModal from './UploadModal';
import CorpusReviewTab from './CorpusReviewTab';
import UploadStatsTab from './UploadStatsTab';
import { Icon } from '../../components/Icons';
import { FileTile } from '../../components/FileTypeIcon';

const STATUS_PILL: Record<ParseStatus, React.CSSProperties> = {
  Parsed: { background: '#e6f2ec', color: '#1c6b45', border: '1px solid #c2ded1' },
  Parsing: { background: 'var(--accent-bg)', color: 'var(--accent)', border: '1px solid var(--accent-line)' },
  Queued: { background: '#eef1f5', color: 'var(--ink-2)', border: '1px solid #dde3ea' },
  NotParsed: { background: 'var(--panel)', color: 'var(--cls-int-fg)', border: '1px dashed var(--cls-int-line)' },
  Failed: { background: 'var(--cls-conf-bg)', color: 'var(--cls-conf-fg)', border: '1px solid var(--cls-conf-line)' },
  Waiting: { background: 'var(--cls-int-bg)', color: 'var(--cls-int-fg)', border: '1px solid var(--cls-int-line)' },
  Reparsing: { background: 'var(--accent-bg)', color: 'var(--accent)', border: '1px solid var(--accent-line)' },
  StoredOnly: { background: '#eef1f5', color: 'var(--ink-2)', border: '1px solid #dde3ea' },
};
const JOB_LABEL: Record<string, string> = {
  Queued: '排队中', Running: '解析中', Waiting: '等待中', Succeeded: '已完成', Failed: '失败', Cancelled: '已取消',
};
const JOB_PILL: Record<string, React.CSSProperties> = {
  Queued: STATUS_PILL.Queued, Running: STATUS_PILL.Parsing,
  Waiting: { background: 'var(--cls-int-bg)', color: 'var(--cls-int-fg)', border: '1px solid var(--cls-int-line)' },
  Succeeded: STATUS_PILL.Parsed, Failed: STATUS_PILL.Failed, Cancelled: STATUS_PILL.Queued,
};

type Tab = 'docs' | 'queue' | 'review' | 'stats';
const PAGE = 200;

/** 文档列表上面那排状态：按「人要不要管」分，不按引擎内部状态分。 */
type Chip = 'all' | 'parsing' | 'failed' | 'review' | 'todo' | 'stored' | 'done';
const CHIPS: [Chip, string][] = [['all', '全部'], ['parsing', '解析中'], ['failed', '没成功'], ['review', '等审核'], ['todo', '还没解析'], ['done', '已入库'], ['stored', '只存档']];
function chipOf(r: DocRow): Chip {
  if (r.review === 'Pending') return 'review';
  if (r.review === 'Rejected') return 'all';
  if (r.parseStatus === 'Failed') return 'failed';
  if (['Queued', 'Parsing', 'Reparsing', 'Waiting'].includes(r.parseStatus)) return 'parsing';
  if (r.parseStatus === 'NotParsed') return 'todo';
  if (r.parseStatus === 'StoredOnly') return 'stored';
  return 'done';
}
/** 每份文档一句话的状态和颜色点。 */
function stateOf(r: DocRow): [string, string] {
  if (r.review === 'Pending') return ['等审核', 'var(--cls-int)'];
  if (r.review === 'Rejected') return ['已驳回', 'var(--brand)'];
  if (r.parseStatus === 'Failed') return [isEncrypted(r) ? '文件加密了' : '解析没成功', 'var(--brand)'];
  if (r.parseStatus === 'Waiting') return ['等解析服务', 'var(--cls-int)'];
  if (r.parseStatus === 'Parsed') return ['已入库', 'var(--ok)'];
  if (r.parseStatus === 'NotParsed') return ['还没解析', 'var(--ink-4)'];
  if (r.parseStatus === 'StoredOnly') return ['只存档', 'var(--ink-4)'];
  return [PARSE_LABEL[r.parseStatus], 'var(--accent)'];
}
const KIND_LABEL: Record<string, string> = { Parse: '解析', Reparse: '重新解析', EmbedOnly: '重算向量', EmbedDoc: '整篇重算向量' };

export default function CorpusPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = (['docs', 'queue', 'review', 'stats'].includes(params.get('tab') ?? '') ? params.get('tab') : 'docs') as Tab;
  const setTab = (t: Tab) => setParams(t === 'docs' ? {} : { tab: t }, { replace: true });
  const by = params.get('by');   // 只看这个人传的（从「上传统计」点过来）
  const reviewCount = useQuery({ queryKey: ['docs-review-count'], queryFn: () => get<{ pending: number }>('/api/documents/review/count'), refetchInterval: 30_000 });
  const [kbId, setKbId] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);   // 表格先画这么多行，几千份一次画完会卡
  const [uploading, setUploading] = useState(false);
  const [actError, setActError] = useState<string | null>(null);

  const kbs = useQuery({ queryKey: ['kbs'], queryFn: () => get<KbRow[]>('/api/kbs'), staleTime: 60_000 });
  const docs = useQuery({
    queryKey: ['docs', kbId],
    queryFn: () => {
      const p = new URLSearchParams();
      if (kbId) p.set('kbId', kbId);
      return get<DocRow[]>(`/api/documents${p.size ? `?${p}` : ''}`);
    },
  });
  const queue = useQuery({
    queryKey: ['parse-queue'],
    queryFn: () => get<ParseJobRow[]>('/api/documents/queue'),
    refetchInterval: tab === 'queue' ? 4000 : false,
  });

  // 按文件名、上传人找（本页上筛）；上面那排状态的条数按找出来的算
  const found = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = by ? (docs.data ?? []).filter((r) => r.uploadedById === by) : docs.data ?? [];
    return q ? all.filter((r) => [r.title, r.fileName, r.uploaderName ?? ''].some((v) => v.toLowerCase().includes(q))) : all;
  }, [docs.data, search, by]);
  const chipCount = (c: Chip) => (c === 'all' ? found.length : found.filter((r) => chipOf(r) === c).length);
  const rows = chip === 'all' ? found : found.filter((r) => chipOf(r) === chip);
  const byName = by ? (docs.data ?? []).find((r) => r.uploadedById === by)?.uploaderName ?? '这个人' : '';
  const cur = sel ? (docs.data ?? []).find((r) => r.id === sel) ?? null : null;
  // 这份文档最近的解析任务（试过几次、最后一次什么时候、为什么没成功）
  const curJobs = cur ? (queue.data ?? []).filter((j) => j.docId === cur.id).sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)) : [];
  const activeJobs = (queue.data ?? []).filter((j) => j.status === 'Queued' || j.status === 'Running' || j.status === 'Waiting').length;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['docs'] });
    void qc.invalidateQueries({ queryKey: ['parse-queue'] });
    void qc.invalidateQueries({ queryKey: ['kbs'] });
    void qc.invalidateQueries({ queryKey: ['docs-review-count'] });
  };

  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const submitParse = async (ids: string[]) => {
    setActError(null);
    try {
      // 后端一次最多收 50 份，多的分几批交
      for (let i = 0; i < ids.length; i += 50) await post('/api/documents/parse', { docIds: ids.slice(i, i + 50) });
      setSelected(new Set());
      refresh();
    } catch (err) {
      setActError(err instanceof ApiError ? err.message : '提交解析失败');
    }
  };
  const reparse = async (id: string) => {
    setActError(null);
    try {
      await post(`/api/documents/${id}/reparse`, { newStrategy: null });
      refresh();
    } catch (err) {
      setActError(err instanceof ApiError ? err.message : '重新解析失败');
    }
  };

  const saveOriginal = async (r: DocRow) => {
    setActError(null);
    try { await download(`/api/files/${r.id}`, r.fileName); }
    catch (err) { setActError(err instanceof ApiError ? err.message : '下载失败'); }
  };

  const reparseAll = async () => {
    if (!window.confirm('把已入库的文档全部重新解析一遍？\n切片规则升级后需要做一次。解析期间这些文档暂时查不到；手动拆分、合并、改过的分块会被新切法覆盖。文档多的话要跑一段时间，建议下班后做。')) return;
    setActError(null);
    try {
      const r = await post<{ queued: number }>('/api/documents/reparse-all');
      window.alert(`已排进解析队列：${r.queued} 份。可以在「解析任务」里看进度。`);
      refresh();
    } catch (err) {
      setActError(err instanceof ApiError ? err.message : '重新解析失败');
    }
  };

  const removeDocs = async (ids: string[], label: string) => {
    if (!window.confirm(`删除 ${ids.length} 份文档（${label}）？\n原件、分块、图片与解析记录将一并删除，不可恢复。`)) return;
    setActError(null);
    const errs: string[] = [];
    for (const id of ids) {
      try { await del(`/api/documents/${id}`); }
      catch (err) { errs.push(err instanceof ApiError ? err.message : '删除失败'); }
    }
    setSelected(new Set());
    refresh();
    if (errs.length) setActError(`部分删除未完成：${errs[0]}${errs.length > 1 ? `（共 ${errs.length} 条）` : ''}`);
  };

  const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const tabStyle = (on: boolean): React.CSSProperties => ({
    height: 40, padding: '0 13px', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, cursor: 'pointer',
    borderBottom: on ? '2px solid var(--accent)' : '2px solid transparent',
    color: on ? 'var(--accent)' : 'var(--ink-2)', fontWeight: on ? 600 : 400,
  });

  return (
    <>
      <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 2, padding: '0 40px', background: 'var(--panel)', borderBottom: '1px solid var(--line)' }}>
        <span style={tabStyle(tab === 'review')} onClick={() => setTab('review')}>
          待审核{(reviewCount.data?.pending ?? 0) > 0 && <span className="m" style={{ color: '#fff', background: 'var(--brand)', borderRadius: 9, padding: '0 6px', fontSize: 11, lineHeight: '16px' }}>{reviewCount.data!.pending}</span>}
        </span>
        <span style={tabStyle(tab === 'docs')} onClick={() => setTab('docs')}>文档列表</span>
        <span style={tabStyle(tab === 'queue')} onClick={() => setTab('queue')}>
          解析队列{activeJobs > 0 && <span className="m" style={{ color: 'var(--cls-int-fg)' }}>{activeJobs}</span>}
        </span>
        <span style={tabStyle(tab === 'stats')} onClick={() => setTab('stats')}>上传统计</span>
      </div>

      {tab === 'docs' && (
        <div className="cp">
          <div className="cp-main">
            <div className="cp-bar">
              <label className="pj-search cp-search">
                <Icon name="search" size={14} />
                <input placeholder="按文件名、上传人找" value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} />
              </label>
              <select className="cp-sel" value={kbId} onChange={(e) => { setKbId(e.target.value); setSelected(new Set()); }}>
                <option value="">知识库：全部</option>
                {(kbs.data ?? []).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
              </select>
              {by && docs.data && (
                <button type="button" className="cp-chip on" title="看所有人的" onClick={() => { setParams({}, { replace: true }); setSelected(new Set()); }}>只看 {byName}<Icon name="x" size={12} /></button>
              )}
              <div style={{ flexGrow: 1 }} />
              <button className="gbtn cp-b" onClick={() => void reparseAll()} title="切片规则升级后做一次；文档多时要跑一段时间">全部重新解析</button>
              <button className="pbtn cp-b" onClick={() => setUploading(true)}><Icon name="upload" size={14} />批量上传</button>
            </div>
            <div className="cp-chips" role="tablist" aria-label="按状态看">
              {CHIPS.map(([k, label]) => {
                const n = chipCount(k);
                if (k !== 'all' && n === 0 && chip !== k) return null;
                return (
                  <button key={k} type="button" role="tab" aria-selected={chip === k} className={'cp-chip' + (chip === k ? ' on' : '') + (k === 'failed' && n > 0 ? ' bad' : '')}
                    onClick={() => { setChip(k); setSelected(new Set()); setLimit(PAGE); }}>
                    {label}{docs.data && <b className="m">{n}</b>}
                  </button>
                );
              })}
              {selected.size > 0 && (
                <span className="cp-pick">
                  选了 <b className="m">{selected.size}</b> 份
                  <button className="gbtn cp-b" onClick={() => void submitParse([...selected])}>解析 / 重新解析</button>
                  <button className="gbtn cp-b cp-del" onClick={() => {
                    const picked = rows.filter((r) => selected.has(r.id));
                    void removeDocs([...selected], picked.slice(0, 3).map((r) => r.title).join('、') + (picked.length > 3 ? ' 等' : ''));
                  }}>删除</button>
                  <button className="dv-link" onClick={() => setSelected(new Set())}>不选了</button>
                </span>
              )}
            </div>

            {actError && <div style={{ padding: '10px 18px' }}><ErrorBox message={actError} /></div>}

            <div className="cp-list sc">
              {docs.isLoading && <div style={{ padding: 30 }}><Spinner text="正在载入…" /></div>}
              {!docs.isLoading && (
                <table className="pj-table cp-table">
                  <thead>
                    <tr>
                      <th style={{ width: 36 }}>
                        <input type="checkbox" aria-label="全选" checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                          onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                      </th>
                      <th>文件</th><th>谁传的</th><th>类别</th><th>密级</th><th>状态</th><th className="r">大小</th><th className="r">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, limit).map((r) => {
                      const [label, dot] = stateOf(r);
                      const why = r.review === 'Rejected' ? r.reviewNote : (r.parseStatus === 'Failed' || r.parseStatus === 'Waiting') ? r.parseError : null;
                      return (
                        <tr key={r.id} className={(sel === r.id ? 'on' : '') + (selected.has(r.id) ? ' picked' : '')} onClick={() => setSel(sel === r.id ? null : r.id)}>
                          <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>
                          <td>
                            <div className="cp-file">
                              <FileTile name={r.fileName} size={24} />
                              <span className="cp-file-t">
                                <b title={r.title}>{r.title}</b>
                                <small>{(r.kbNames?.length ? r.kbNames : [r.kbName]).join('、')}{r.customerName ? ` · ${r.customerName}` : ''}{r.projectNo ? ` · ${r.projectNo}` : ''}</small>
                              </span>
                            </div>
                          </td>
                          <td>{r.uploaderName ?? '—'}</td>
                          <td className="pj-mute">{r.docCategory ?? '—'}</td>
                          <td><span className={CLS_PILL[r.classification]}>{CLS_LABEL[r.classification]}</span></td>
                          <td className="cp-state">
                            <span className="pj-st"><i style={{ background: dot }} />{label}</span>
                            {why && <small title={why}>{why}</small>}
                          </td>
                          <td className="m r pj-mute">{fmtSize(r.fileSize)}</td>
                          <td className="m r pj-mute">{r.uploadedAt.slice(5, 16).replace('T', ' ').replace('-', '/')}</td>
                        </tr>
                      );
                    })}
                    {rows.length > limit && (
                      <tr className="cp-more"><td colSpan={8}>
                        <button type="button" className="gbtn cp-b" onClick={() => setLimit(limit + PAGE)}>后面还有 {rows.length - limit} 份，再显示 {Math.min(PAGE, rows.length - limit)} 份</button>
                      </td></tr>
                    )}
                    {rows.length === 0 && (
                      <tr><td colSpan={8} className="pj-mute" style={{ height: 64 }}>{chip === 'all' ? '没有匹配的文档。' : '这一类现在没有文档。'}</td></tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* 右：选中的文档现在怎样、为什么没成功、能怎么办 */}
          {cur && (
            <aside className="cp-side sc" aria-label="文档详情">
              <div className="cs-side-h"><span>文档详情</span><button type="button" className="dv-x" aria-label="关掉" onClick={() => setSel(null)}><Icon name="x" size={14} /></button></div>
              <div className="cp-side-name"><FileTile name={cur.fileName} size={30} /><b>{cur.title}</b></div>
              <div className="cs-kv"><span>状态</span><b><span className="pj-st"><i style={{ background: stateOf(cur)[1] }} />{stateOf(cur)[0]}</span></b></div>
              {(cur.parseStatus === 'Failed' || cur.parseStatus === 'Waiting') && (
                <>
                  <div className="cs-sec">{cur.parseStatus === 'Failed' ? '为什么没成功' : '为什么在等'}</div>
                  <p className="cp-why">{cur.parseError || (curJobs[0]?.lastError ?? '没记下具体原因')}</p>
                  {cur.parseStatus === 'Waiting' && <p className="cp-tip">解析服务暂时不可用，进度保留着，服务恢复后自动接着做，不用管。</p>}
                </>
              )}
              {cur.parseStatus === 'StoredOnly' && <p className="cp-tip">这种格式系统读不了里面的内容，只存着供下载，助手答不了。</p>}
              {cur.review === 'Rejected' && cur.reviewNote && (<><div className="cs-sec">驳回原因</div><p className="cp-why">{cur.reviewNote}</p></>)}
              {curJobs.length > 0 && (
                <>
                  <div className="cs-kv"><span>试过</span><b className="m">{Math.max(...curJobs.map((j) => j.attempts))} 次</b></div>
                  <div className="cs-kv"><span>最后一次</span><b className="m">{(curJobs[0].finishedAt ?? curJobs[0].startedAt ?? curJobs[0].queuedAt).slice(5, 16).replace('T', ' ').replace('-', '/')}</b></div>
                </>
              )}
              <div className="cs-kv"><span>知识库</span><b>{(cur.kbNames?.length ? cur.kbNames : [cur.kbName]).join('、')}</b></div>
              <div className="cs-kv"><span>类别</span><b>{cur.docCategory ?? '—'}</b></div>
              <div className="cs-kv"><span>谁传的</span><b>{cur.uploaderName ?? '—'}{cur.uploaderRole ? ` · ${cur.uploaderRole}` : ''}</b></div>
              <div className="cs-kv"><span>大小</span><b className="m">{fmtSize(cur.fileSize)}</b></div>
              <div className="cp-acts">
                {cur.review === 'Pending' && <button className="pbtn cp-b" onClick={() => setTab('review')}>去审核</button>}
                {cur.review === 'Approved' && (cur.parseStatus === 'NotParsed' || cur.parseStatus === 'Failed') && (
                  <button className="pbtn cp-b" onClick={() => void submitParse([cur.id])}>{cur.parseStatus === 'Failed' ? '重新解析' : '提交解析'}</button>
                )}
                {cur.parseStatus === 'Parsed' && (
                  <>
                    <button className="gbtn cp-b" onClick={() => nav(`/admin/corpus/${cur.id}/preview`, { state: { title: cur.title } })}>对照预览</button>
                    <button className="gbtn cp-b" onClick={() => void reparse(cur.id)}>重新解析</button>
                  </>
                )}
                <button className="gbtn cp-b" onClick={() => void saveOriginal(cur)}><Icon name="download" size={14} />下载原件</button>
                <button className="gbtn cp-b cp-del" onClick={() => void removeDocs([cur.id], cur.title)}>删除</button>
              </div>
              <p className="cp-tip">上传后不会自动解析：解析占算力，和在线问答共用一批资源，挑好再提交。</p>
            </aside>
          )}
        </div>
      )}

      {tab === 'review' && <CorpusReviewTab onChanged={refresh}
        extra={<button type="button" className="gbtn" style={{ height: 34 }} onClick={() => nav('/approvals')}>新增客户申请<Icon name="right" size={12} className="gi" /></button>} />}

      {tab === 'stats' && <UploadStatsTab onPick={(id) => { setParams({ by: id }); setChip('all'); setSearch(''); setKbId(''); setSelected(new Set()); setSel(null); setLimit(PAGE); }} />}

      {tab === 'queue' && (
        <>
          <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, padding: '10px 40px', background: 'var(--bg-soft)', borderBottom: '1px solid var(--line)' }}>
            <span style={{ fontSize: 11.5, color: 'var(--ink-2)', lineHeight: 1.6 }}>
              「等待中」是解析引擎暂不可用，任务进度保留、服务恢复后自动继续，什么都不用做；「失败」才需要按原因处理。两者不是一回事。
            </span>
          </div>
          <div className="sc" style={{ flexGrow: 1, minHeight: 0, background: 'var(--panel)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>{['文档', '任务', '状态', '尝试', '入队', '开始', '结束', '原因'].map((h, i) => (
                  <th key={i} style={{ ...th, width: [undefined, 110, 90, 56, 120, 120, 120, undefined][i] }}>{h}</th>
                ))}</tr>
              </thead>
              <tbody>
                {(queue.data ?? []).map((j) => (
                  <tr key={j.id}>
                    <td style={{ ...td, whiteSpace: 'normal', fontSize: 12.5, fontWeight: 500 }}>{j.docTitle}</td>
                    <td style={{ ...td, color: 'var(--ink-2)' }}>{KIND_LABEL[j.kind] ?? j.kind}</td>
                    <td style={td}><span className="pill" style={JOB_PILL[j.status] ?? JOB_PILL.Queued}>{JOB_LABEL[j.status] ?? j.status}</span></td>
                    <td className="m" style={td}>{j.attempts}</td>
                    <td className="m" style={{ ...td, fontSize: 11.5, color: 'var(--ink-3)' }}>{j.queuedAt.slice(5, 16).replace('T', ' ')}</td>
                    <td className="m" style={{ ...td, fontSize: 11.5, color: 'var(--ink-3)' }}>{j.startedAt ? j.startedAt.slice(5, 16).replace('T', ' ') : '—'}</td>
                    <td className="m" style={{ ...td, fontSize: 11.5, color: 'var(--ink-3)' }}>{j.finishedAt ? j.finishedAt.slice(5, 16).replace('T', ' ') : '—'}</td>
                    <td style={{ ...td, whiteSpace: 'normal', fontSize: 11.5, color: j.status === 'Failed' ? 'var(--cls-conf-fg)' : 'var(--ink-3)' }}>{j.lastError ?? '—'}</td>
                  </tr>
                ))}
                {(queue.data ?? []).length === 0 && (
                  <tr><td colSpan={8} style={{ ...td, color: 'var(--ink-3)', padding: '20px 12px' }}>队列为空。</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {uploading && (
        <UploadModal
          kbs={(kbs.data ?? []).filter((k) => k.isActive)}
          onClose={() => setUploading(false)}
          onUploaded={() => { setUploading(false); refresh(); }}
        />
      )}
    </>
  );
}

const th: React.CSSProperties = {
  fontSize: 11.5, fontWeight: 500, color: 'var(--ink-2)', textAlign: 'left', padding: '0 12px', height: 36,
  background: 'var(--bg-soft)', borderBottom: '1px solid var(--line)', whiteSpace: 'nowrap', position: 'sticky', top: 0,
};
const td: React.CSSProperties = { fontSize: 12.5, padding: '8px 12px', borderBottom: '1px solid var(--line-soft)', whiteSpace: 'nowrap', verticalAlign: 'top' };
