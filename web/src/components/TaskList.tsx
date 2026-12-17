// 左栏的「任务」（设计稿「首页」「技能库-项目一」）：项目在前、对话在后，一行一个名字；选中的那行浅灰底。
// 右上「批量删除」：勾几条一起删——只是从自己的列表里拿掉，问答记录留着（回答质量、审计还要用）。
// 一条都没有时写「暂无任务记录」，下面一张插图。对话页经 portal 放进来，别的页面外框自己放。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import type { QaSessionRow } from '../lib/types';
import { Icon } from './Icons';

interface ChatProject { id: string; name: string; ledgerNo: string | null; count: number }

export function TaskList({ active, activeProject, disabled, query, onOpen, onOpenProject, onHidden }: {
  /** 正打开的对话、项目：那一行浅灰底 */
  active?: string | null; activeProject?: string | null;
  /** 正在回答：先不让换 */
  disabled?: boolean;
  /** 侧栏顶上放大镜里打的字：按名字筛 */
  query?: string;
  onOpen: (id: string) => void; onOpenProject: (id: string) => void;
  /** 删掉了哪几条（正开着的那条被删了，对话页回首页） */
  onHidden?: (ids: string[]) => void;
}) {
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['qa-sessions'], queryFn: () => get<QaSessionRow[]>('/api/qa-sessions') });
  const projects = useQuery({ queryKey: ['chat-projects'], queryFn: () => get<ChatProject[]>('/api/chat-projects') });
  const [pick, setPick] = useState<string[] | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = (query ?? '').trim().toLowerCase();
  const hit = (t: string) => !q || t.toLowerCase().includes(q);
  // 项目里的对话在项目首页里列，这里只列没放进项目的
  const pjs = (projects.data ?? []).filter((p) => hit(p.name));
  const rows = (sessions.data ?? []).filter((x) => !x.projectId && hit(x.title));
  const total = pjs.length + rows.length;
  const loaded = sessions.isSuccess && projects.isSuccess;

  const remove = async () => {
    if (!pick?.length) return;
    if (!sure) { setSure(true); return; }
    setBusy(true);
    try {
      await post('/api/qa-sessions/hide', { ids: pick });
      onHidden?.(pick);
      setPick(null); setSure(false);
      void qc.invalidateQueries({ queryKey: ['qa-sessions'] });
      void qc.invalidateQueries({ queryKey: ['chat-projects'] });
    } finally { setBusy(false); }
  };

  return (
    <div className="tk">
      <div className="tk-h">
        {pick === null ? (
          <>
            <span className="tk-n">任务{loaded ? total : ''}</span>
            {rows.length > 0 && (
              <button type="button" className="tk-del" disabled={disabled} onClick={() => setPick([])}>
                <Icon name="trash" size={16} stroke={1.6} />批量删除
              </button>
            )}
          </>
        ) : (
          <>
            <span className="tk-n">已选 {pick.length}</span>
            <button type="button" className={'tk-del' + (sure ? ' danger' : '')} disabled={!pick.length || busy} onClick={() => void remove()}>
              {sure ? `确认删掉 ${pick.length} 个` : '删除'}
            </button>
            <button type="button" className="tk-del" onClick={() => { setPick(null); setSure(false); }}>取消</button>
          </>
        )}
      </div>
      {pick === null && pjs.map((p) => (
        <button key={p.id} type="button" className={'tk-row' + (p.id === activeProject ? ' on' : '')} disabled={disabled}
          title={p.ledgerNo ? `${p.name}（台账 ${p.ledgerNo}）` : p.name} onClick={() => onOpenProject(p.id)}>
          {p.name}
        </button>
      ))}
      {rows.map((x) => pick === null ? (
        <button key={x.id} type="button" className={'tk-row' + (x.id === active ? ' on' : '')} disabled={disabled}
          title={`${x.title}（${x.updatedAt.slice(0, 10)}）`} onClick={() => onOpen(x.id)}>
          {x.title}
        </button>
      ) : (
        <label key={x.id} className={'tk-row tk-pick' + (pick.includes(x.id) ? ' on' : '')} title={x.title}>
          <input type="checkbox" checked={pick.includes(x.id)}
            onChange={(e) => { setSure(false); setPick((p) => (e.target.checked ? [...(p ?? []), x.id] : (p ?? []).filter((i) => i !== x.id))); }} />
          <span>{x.title}</span>
        </label>
      ))}
      {loaded && total === 0 && (
        <>
          <div className="tk-empty">{q ? '没找到这个名字的任务' : '暂无任务记录'}</div>
          {!q && <img className="tk-art" src="/front/tasks-empty.png" alt="" width={215} height={162} />}
        </>
      )}
    </div>
  );
}
