// 资料管理 · 上传统计：一共多少资料，每个人传了多少、现在各是什么状态。点名字看这个人传的文件。
import { useQuery } from '@tanstack/react-query';
import { get, ApiError } from '../../lib/api';
import type { UploadStats, UploadTally } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';

const size = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
const day = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };

/** 状态的分法和文档列表上面那排一样，六列加起来等于「份数」。 */
const COLS: [keyof UploadTally, string][] = [['done', '已入库'], ['stored', '只存档'], ['working', '还没解析完'], ['failed', '没成功'], ['pending', '等审核'], ['rejected', '已驳回']];

function Cells({ t }: { t: UploadTally }) {
  return (
    <>
      <td className="m r"><b>{t.count}</b></td>
      <td className="m r pj-mute">{size(t.size)}</td>
      {COLS.map(([k]) => <td key={k} className={'m r' + (t[k] === 0 ? ' pj-mute' : k === 'failed' ? ' cu-bad' : '')}>{t[k]}</td>)}
      <td className={'m r' + (t.recent === 0 ? ' pj-mute' : '')}>{t.recent}</td>
      <td className="m r pj-mute">{t.last ? day(t.last) : '—'}</td>
    </>
  );
}

export default function UploadStatsTab({ onPick }: { onPick: (userId: string) => void }) {
  const stats = useQuery({ queryKey: ['docs', 'stats'], queryFn: () => get<UploadStats>('/api/documents/stats') });
  if (stats.isLoading) return <div style={{ padding: 30 }}><Spinner text="正在统计…" /></div>;
  if (!stats.data) return <div style={{ padding: '16px 40px' }}><ErrorBox message={stats.error instanceof ApiError ? stats.error.message : '统计没取到，刷新再试'} /></div>;
  const { total, users } = stats.data;
  return (
    <div className="cp">
      <div className="cp-main">
        <p className="cu-sum">
          一共 <b className="m">{total.count}</b> 份资料，<b className="m">{size(total.size)}</b>，<b className="m">{users.length}</b> 个人传的；近 30 天新增 <b className="m">{total.recent}</b> 份。
          <span>点名字，看这个人传的文件。</span>
        </p>
        <div className="cp-list sc">
          <table className="pj-table cp-table">
            <thead>
              <tr><th>谁传的</th><th>部门</th><th className="r">份数</th><th className="r">大小</th>{COLS.map(([k, label]) => <th key={k} className="r">{label}</th>)}<th className="r">近 30 天</th><th className="r">最近一次</th></tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.userId} onClick={() => onPick(u.userId)}>
                  <td><button type="button" className="cu-who" onClick={(e) => { e.stopPropagation(); onPick(u.userId); }}>{u.name}</button></td>
                  <td className="pj-mute">{u.dept ?? '—'}</td>
                  <Cells t={u.tally} />
                </tr>
              ))}
              {users.length === 0 && <tr><td colSpan={12} className="pj-mute" style={{ height: 64 }}>还没有人传过资料。</td></tr>}
            </tbody>
            {users.length > 0 && <tfoot><tr><td>合计</td><td /><Cells t={total} /></tr></tfoot>}
          </table>
        </div>
      </div>
    </div>
  );
}
