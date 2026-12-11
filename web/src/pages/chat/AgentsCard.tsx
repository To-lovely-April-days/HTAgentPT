// 分头查：助手把任务拆给几个子任务同时做（设计稿「对话组件库 ②」AgentsCard）。
// 一行一个子任务：编号方块 · 做什么 + 交回了什么 · 右边状态（小点 / 正在做的彗星尾 + 一个词）。点一行能看它自己查了哪几步。
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../../components/Icons';
import { Btn, ResultCard, Status } from '../../components/Kit';
import type { AgentsCardData } from '../../lib/types';

type Item = AgentsCardData['items'][number];

const STATUS: Record<Item['status'], [string, 'queue' | 'run' | 'ok' | 'err']> = {
  queued: ['排队', 'queue'], running: ['在查', 'run'], done: ['完成', 'ok'], partial: ['没查完', 'err'], error: ['没做成', 'err'],
};

/** 分头查的一行（AgentsCard 和协作阶段卡共用）。 */
export function AgentRow({ n, title, note, status, label, open, onToggle, children }: {
  n: number; title: string; note?: string | null; status: 'queue' | 'run' | 'ok' | 'err' | 'wait'; label: string;
  open?: boolean; onToggle?: () => void; children?: ReactNode;
}) {
  return (
    <div className="ag-row-w">
      <button type="button" className="ag-row" aria-expanded={onToggle ? !!open : undefined} disabled={!onToggle} onClick={onToggle}>
        <span className="ag-n">{n}</span>
        <span className="ag-t">
          <b>{title}</b>
          {note && <span>{note}</span>}
        </span>
        <Status kind={status}>{label}</Status>
        {onToggle && <Icon name={open ? 'chevUp' : 'down'} size={12} className="ag-chev" />}
      </button>
      {open && children}
    </div>
  );
}

export function AgentsCard({ card, live }: { card: AgentsCardData; live: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const [shown, setShown] = useState(true);
  const done = card.items.filter((i) => i.status === 'done').length;
  const bad = card.items.filter((i) => i.status === 'partial' || i.status === 'error').length;
  const running = card.items.filter((i) => i.status === 'running').length;
  const sub = [`${done} 个完成`, running > 0 ? `${running} 个在查` : null, bad > 0 ? `${bad} 个没查完` : null].filter(Boolean).join(' · ');
  return (
    <ResultCard className="ag" icon="split" title={`分头查：${card.items.length} 个子任务`} sub={sub} flush
      right={<Btn kind="text" iconRight={shown ? 'chevUp' : 'down'} onClick={() => setShown(!shown)}>{shown ? '收起' : '展开'}</Btn>}>
      {shown && card.items.map((it) => {
        const [label, tone] = STATUS[it.status];
        const last = it.steps.length > 0 ? it.steps[it.steps.length - 1] : null;
        return (
          <AgentRow key={it.n} n={it.n} title={it.title} note={it.note ?? (it.result ? it.result : `交回：${it.deliver}`)}
            status={it.status === 'running' && !live ? 'wait' : tone} label={it.status === 'running' && last ? `${label} · ${last.label}` : label}
            open={open === it.n} onToggle={it.steps.length > 0 ? () => setOpen(open === it.n ? null : it.n) : undefined}>
            <div className="ag-steps">
              {it.steps.map((s) => (
                <div key={s.id} className={'ag-step' + (s.status === 'error' ? ' err' : '')}>
                  <b>{s.label}</b><span>{s.detail || '—'}</span><em>{s.status === 'running' ? '…' : s.result ?? ''}</em>
                </div>
              ))}
            </div>
          </AgentRow>
        );
      })}
    </ResultCard>
  );
}
