// 职位：员工注册时从这里选。一个职位 = 名称 + 部门 + 是否管理岗 + 对应角色。
// 管理岗的注册由系统管理员审，其余由部门主管审；通过后账号就是职位对应的角色。停用后注册时不再显示，已在职的人不受影响。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, post, put } from '../../lib/api';
import type { DeptRow, PositionRow, RoleRow } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';

interface Draft { id: string | null; name: string; departmentId: string; isManager: boolean; roleId: string; isActive: boolean; sortOrder: number }

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={'ps-sw' + (on ? ' on' : '')} onClick={() => onChange(!on)}><i /></button>;
}

export default function PositionsTab() {
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ['positions'], queryFn: () => get<PositionRow[]>('/api/positions') });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => get<DeptRow[]>('/api/departments') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get<RoleRow[]>('/api/roles') });
  const [filter, setFilter] = useState<'all' | 'mgr' | 'off'>('all');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const roleOpts = (roles.data ?? []).filter((r) => !['admin', 'customer', 'hq_reviewer'].includes(r.code));
  const list = (rows.data ?? []).filter((p) => (filter === 'mgr' ? p.isManager : filter === 'off' ? !p.isActive : true)
    && (!q.trim() || p.name.includes(q.trim()) || p.departmentName.includes(q.trim())));
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['positions'] }); };

  const open = (p: PositionRow | null) => {
    setError(null);
    setDraft(p ? { id: p.id, name: p.name, departmentId: p.departmentId, isManager: p.isManager, roleId: p.roleId, isActive: p.isActive, sortOrder: p.sortOrder }
      : { id: null, name: '', departmentId: depts.data?.[0]?.id ?? '', isManager: false, roleId: roleOpts[0]?.id ?? '', isActive: true, sortOrder: 0 });
  };
  const save = async () => {
    if (!draft) return;
    setBusy(true); setError(null);
    try {
      const body = { name: draft.name, departmentId: draft.departmentId, isManager: draft.isManager, roleId: draft.roleId, isActive: draft.isActive, sortOrder: draft.sortOrder };
      if (draft.id) await put(`/api/positions/${draft.id}`, body); else await post('/api/positions', body);
      setDraft(null); refresh();
    } catch (e) { setError(e instanceof ApiError ? e.message : '没保存上'); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!draft?.id || !window.confirm(`删除职位「${draft.name}」？`)) return;
    setBusy(true); setError(null);
    try { await del(`/api/positions/${draft.id}`); setDraft(null); refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : '没删成'); } finally { setBusy(false); }
  };
  const toggle = async (p: PositionRow) => {
    try { await put(`/api/positions/${p.id}`, { name: p.name, departmentId: p.departmentId, isManager: p.isManager, roleId: p.roleId, isActive: !p.isActive, sortOrder: p.sortOrder }); refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : '没改成'); }
  };

  return (
    <div className="ps">
      <div className="ps-main">
        <div className="ps-head">
          <div><b>职位</b><span>员工注册时从这里选；职位定了部门、审批人和角色</span></div>
          <button type="button" className="pbtn ps-b" onClick={() => open(null)} disabled={!depts.data?.length}><Icon name="plus" size={15} />新建职位</button>
        </div>
        {depts.data && depts.data.length === 0 && <div className="ps-note">还没有部门。先在「组织架构」里建部门、设主管，再建职位。</div>}
        <div className="ps-bar">
          {([['all', '全部', rows.data?.length ?? 0], ['mgr', '管理岗', (rows.data ?? []).filter((p) => p.isManager).length], ['off', '停用', (rows.data ?? []).filter((p) => !p.isActive).length]] as const)
            .map(([k, label, n]) => <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{label}<b>{n}</b></button>)}
          <label className="ps-search"><Icon name="search" size={15} /><input placeholder="找职位" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
        {error && !draft && <ErrorBox message={error} />}
        {rows.isLoading ? <Spinner text="载入…" /> : (
          <table className="us-tbl">
            <thead><tr><th>职位</th><th>部门</th><th /><th>对应角色（权限）</th><th>在职</th><th>启用</th></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} className={'ps-tr' + (draft?.id === p.id ? ' on' : '') + (p.isActive ? '' : ' off')} onClick={() => open(p)}>
                  <td><b style={{ fontWeight: 600 }}>{p.name}</b>{p.pending > 0 && <span className="ps-pend">{p.pending} 人等审批</span>}</td>
                  <td>{p.departmentName}</td>
                  <td>{p.isManager && <span className="ps-mgr">管理岗</span>}</td>
                  <td>{p.roleName}</td>
                  <td>{p.members} 人</td>
                  <td onClick={(e) => e.stopPropagation()}><Switch on={p.isActive} label="启用" onChange={() => void toggle(p)} /></td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={6} className="dash-empty" style={{ padding: '24px 0' }}>{(rows.data ?? []).length === 0 ? '还没有职位。点「新建职位」加一个。' : '没有符合的职位。'}</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      {draft && (
        <aside className="ps-side">
          <div className="ps-side-h"><b>{draft.id ? '编辑职位' : '新建职位'}</b><button type="button" className="dv-x" onClick={() => setDraft(null)} aria-label="关掉"><Icon name="x" size={16} /></button></div>
          <label className="ps-f"><span>职位名称</span><input className="inp" value={draft.name} maxLength={30} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus /></label>
          <label className="ps-f"><span>部门</span>
            <select className="inp" value={draft.departmentId} onChange={(e) => setDraft({ ...draft, departmentId: e.target.value })}>
              {(depts.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}{d.headName ? `（主管 ${d.headName}）` : '（没设主管）'}</option>)}
            </select>
            <em>注册时按部门分组显示；审批交给这个部门的主管（没设主管就往上找）</em>
          </label>
          <label className="ps-f"><span>对应角色</span>
            <select className="inp" value={draft.roleId} onChange={(e) => setDraft({ ...draft, roleId: e.target.value })}>
              {roleOpts.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <em>审批通过后账号就是这个角色（决定能用哪些功能、看哪些密级）</em>
          </label>
          <label className="ps-f"><span>排序（小的在前）</span><input className="inp" type="number" value={draft.sortOrder} onChange={(e) => setDraft({ ...draft, sortOrder: Number(e.target.value) || 0 })} /></label>
          <div className="ps-opt"><Switch on={draft.isManager} label="管理岗" onChange={(v) => setDraft({ ...draft, isManager: v })} />
            <div><b>管理岗</b><span>打开后，选这个职位注册的由系统管理员审批；通过时可以顺带设为部门主管。</span></div></div>
          <div className="ps-opt"><Switch on={draft.isActive} label="启用" onChange={(v) => setDraft({ ...draft, isActive: v })} />
            <div><b>启用</b><span>停用后注册时不再显示，已在职的人不受影响</span></div></div>
          {error && <ErrorBox message={error} />}
          <div className="ps-side-a">
            {draft.id && <button type="button" className="gbtn ps-b dv-danger" disabled={busy} onClick={() => void remove()}><Icon name="trash" size={15} />删除</button>}
            <button type="button" className="pbtn ps-b" style={{ flex: 1 }} disabled={busy || !draft.name.trim() || !draft.departmentId || !draft.roleId} onClick={() => void save()}>保存</button>
          </div>
        </aside>
      )}
    </div>
  );
}
