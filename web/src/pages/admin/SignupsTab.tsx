// 待审批注册（系统管理员）：管理岗的注册，以及部门一路往上都没设主管的注册。通过管理岗时可以顺带设为部门主管。
// 「看全部」能看到本该部门主管审的那些（主管不在时兜底）。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post } from '../../lib/api';
import type { SignupRow } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';

const when = (iso: string) => { const t = new Date(iso); return `${t.getMonth() + 1}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };

export default function SignupsTab() {
  const qc = useQueryClient();
  const [all, setAll] = useState(false);
  const rows = useQuery({ queryKey: ['signups', all], queryFn: () => get<SignupRow[]>(`/api/signups${all ? '?all=true' : ''}`) });
  const [ok, setOk] = useState<SignupRow | null>(null);
  const [setHead, setSetHead] = useState(true);
  const [no, setNo] = useState<SignupRow | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['signups'] }); void qc.invalidateQueries({ queryKey: ['positions'] }); };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); setOk(null); setNo(null); setReason(''); refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : '没办成'); } finally { setBusy(false); }
  };
  const list = rows.data ?? [];
  return (
    <div className="ps">
      <div className="ps-main">
        <div className="ps-head">
          <div><b>待审批注册</b><span>管理岗的注册、以及部门（到顶）都没设主管的注册，交到这里；其余由部门主管在资料夹里审</span></div>
          <label className="ps-chk"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />也看本该部门主管审的</label>
        </div>
        {error && <ErrorBox message={error} />}
        {rows.isLoading ? <Spinner text="载入…" /> : (
          <table className="us-tbl">
            <thead><tr><th>申请人</th><th>职位</th><th>部门</th><th>通过后的角色</th><th>说明</th><th>提交</th><th /></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td><b style={{ fontWeight: 600 }}>{r.displayName}</b><div className="hint">{r.username}{r.employeeNo ? ` · ${r.employeeNo}` : ''}</div></td>
                  <td>{r.positionName}{r.isManager && <span className="ps-mgr" style={{ marginLeft: 6 }}>管理岗</span>}</td>
                  <td>{r.departmentName}</td>
                  <td>{r.roleName}</td>
                  <td className="hint">{r.isManager ? (r.currentHeadName ? `${r.departmentName}现在的主管是 ${r.currentHeadName}` : `${r.departmentName}没有主管`) : r.forAdmin ? '一路往上都没设主管' : '部门主管也能审'}</td>
                  <td>{when(r.submittedAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <span style={{ display: 'inline-flex', gap: 6 }}>
                      <button type="button" className="gbtn sm" disabled={busy} onClick={() => { setNo(r); setReason(''); }}>驳回</button>
                      <button type="button" className="pbtn sm" disabled={busy} onClick={() => { setOk(r); setSetHead(r.isManager && !r.currentHeadName); }}>通过</button>
                    </span>
                  </td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={7} className="dash-empty" style={{ padding: '24px 0' }}>没有等审批的注册。</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      {ok && (
        <div className="modal-mask" onClick={() => setOk(null)}>
          <div className="dv-dlg" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}>
            <b className="dv-dlg-t">通过{ok.displayName}的注册？</b>
            <div className="dv-dlg-b">职位：{ok.positionName}{ok.isManager ? '（管理岗）' : ''} · {ok.departmentName}<br />通过后的角色：{ok.roleName}</div>
            {ok.isManager && (
              <label className={'ps-headchk' + (setHead ? ' on' : '')}>
                <input type="checkbox" checked={setHead} onChange={(e) => setSetHead(e.target.checked)} />
                <span><b>同时设为{ok.departmentName}主管</b>
                  <em>{ok.currentHeadName ? `会替换现在的主管 ${ok.currentHeadName}。` : `${ok.departmentName}现在没有主管。`}设了之后，{ok.departmentName}的资料和注册申请都交给他审。</em></span>
              </label>
            )}
            {error && <ErrorBox message={error} />}
            <div className="dv-dlg-a">
              <button type="button" className="gbtn dv-b" onClick={() => setOk(null)}>取消</button>
              <button type="button" className="pbtn dv-b" disabled={busy} onClick={() => void run(() => post(`/api/signups/${ok.id}/approve`, { setHead: ok.isManager && setHead }))}>通过</button>
            </div>
          </div>
        </div>
      )}
      {no && (
        <div className="modal-mask" onClick={() => setNo(null)}>
          <div className="dv-dlg" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}>
            <b className="dv-dlg-t">驳回{no.displayName}的注册</b>
            <textarea className="inp" rows={3} style={{ height: 'auto', padding: '8px 10px', font: 'inherit', fontSize: 13 }} maxLength={300}
              placeholder="写清楚原因，他登录时能看到（比如：职位选错了，你是销售内勤）" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            {error && <ErrorBox message={error} />}
            <div className="dv-dlg-a">
              <button type="button" className="gbtn dv-b" onClick={() => setNo(null)}>取消</button>
              <button type="button" className="pbtn dv-b dv-red" disabled={busy || !reason.trim()} onClick={() => void run(() => post(`/api/signups/${no.id}/reject`, { reason: reason.trim() }))}>驳回</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
