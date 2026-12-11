// 对话里各类意图的结果卡。全部就地展示，不跳页——
// 用户说什么，结果就在同一条对话流里长出来。
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { download } from '../../lib/api';
import { DELIVERY_LABEL, TICKET_LABEL, ledgerFilterSummary } from '../../lib/types';
import type {
  CaseDetailData, CaseRow, GenTranslated, LedgerTable, ProjectDetail, QaTemplateRec, Source,
  TextTranslationResult, TicketRow, TicketStatus,
} from '../../lib/types';
import { FileView } from '../../components/FileView';
import { Prose } from '../../components/Prose';
import { ProjectPreviewModal } from './ProjectPreviewModal';
import { ClsBadge } from '../../components/Common';
import type { Classification } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { FileGlyph } from '../../components/FileTypeIcon';
import { Btn, CardRow, FootNote, KvList, Notice, ResultCard, Seg, Status, Tag } from '../../components/Kit';

/**
 * 一轮问答中的协作步骤。服务端只应发送高层阶段（例如检索、核验、整理），
 * 不把模型的内部思考或提示词放进这里。
 */
export type AgentStepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';

export interface AgentStep {
  id: string;
  name: string;
  status: AgentStepStatus;
  summary?: string;
  detail?: string;
  elapsedMs?: number;
}

/**
 * 兼容不同编排器版本发出的 agent 事件：既可直接发一个步骤，也可发
 * { step: {...} } 或 { steps: [...] }。相同 id 的步骤会就地更新，保证
 * 流式事件不会在界面上重复堆叠。
 */
export function mergeAgentSteps(current: AgentStep[] | undefined, payload: unknown): AgentStep[] {
  const raw = payload as Record<string, unknown> | null;
  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : raw && Array.isArray(raw.steps) ? raw.steps
      : raw && raw.step && typeof raw.step === 'object' ? [raw.step]
        : [payload];
  const merged = [...(current ?? [])];
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const id = asAgentText(p.id ?? p.agentId ?? p.key ?? p.name ?? p.agent ?? p.role);
    if (!id) continue;
    const name = asAgentText(p.name ?? p.label ?? p.title ?? p.agent ?? p.role) || id;
    const status = normalizeAgentStatus(p.status ?? p.state ?? (p.done === true ? 'done' : undefined));
    const next: AgentStep = {
      id,
      name,
      status,
      ...(asAgentText(p.summary ?? p.message ?? p.detail ?? p.description) ? { summary: asAgentText(p.summary ?? p.message ?? p.detail ?? p.description) } : {}),
      ...(asAgentText(p.detail) ? { detail: asAgentText(p.detail) } : {}),
      ...(typeof p.elapsedMs === 'number' ? { elapsedMs: p.elapsedMs } : {}),
    };
    const index = merged.findIndex((x) => x.id === id);
    if (index < 0) merged.push(next);
    else merged[index] = { ...merged[index], ...next };
  }
  return merged;
}

function asAgentText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeAgentStatus(value: unknown): AgentStepStatus {
  const status = asAgentText(value).toLowerCase();
  if (status === 'done' || status === 'complete' || status === 'completed' || status === 'success' || status === 'succeeded') return 'done';
  if (status === 'error' || status === 'failed' || status === 'failure') return 'error';
  if (status === 'skipped' || status === 'cancelled' || status === 'canceled') return 'skipped';
  if (status === 'pending' || status === 'queued' || status === 'waiting') return 'pending';
  return 'running';
}

/** 协作阶段卡：只展示各角色做到了哪一步，最终答案仍由正文流式输出。 */
export function AgentProgressCard({ steps, streaming }: { steps: AgentStep[]; streaming?: boolean }) {
  const [open, setOpen] = useState(true);
  if (steps.length === 0) return null;
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const active = steps.filter((s) => s.status === 'running');
  const statusLabel: Record<AgentStepStatus, string> = {
    pending: '等待中', running: '处理中', done: '已完成', error: '失败', skipped: '跳过',
  };
  const statusClass: Record<AgentStepStatus, string> = {
    pending: 'pill-neutral', running: 'pill-pending', done: 'pill-ok', error: 'pill-conf', skipped: 'pill-neutral',
  };
  return (
    <div className="card" style={{ marginBottom: 9, padding: '8px 11px', background: 'var(--bg-soft)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span className="pill pill-accent">多Agent协作</span>
        <span className="hint">{done}/{steps.length} 个角色已完成</span>
        {streaming && active.length > 0 && <span className="hint" style={{ marginLeft: 'auto' }}>{active.length > 1 ? `${active.length} 个角色并行处理中` : `当前：${active[0].name}`}</span>}
        {streaming && active.length === 0 && <span className="hint" style={{ marginLeft: 'auto' }}>正在整理回答…</span>}
        <button className="gbtn" style={{ height: 22, fontSize: 11, padding: '0 8px', marginLeft: streaming && active.length > 0 ? 0 : 'auto' }}
          onClick={() => setOpen((v) => !v)}>{open ? '收起过程' : '查看过程'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 5 }}>
          {steps.map((step) => (
            <div key={step.id} style={{ display: 'flex', alignItems: 'baseline', gap: 7, minWidth: 0 }}>
              <span className={`pill ${statusClass[step.status]}`} style={{ flexShrink: 0 }}>{statusLabel[step.status]}</span>
              <span style={{ fontSize: 12, fontWeight: 500, flexShrink: 0 }}>{step.name}</span>
              {(step.summary || step.detail) && <span className="hint" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{step.summary || step.detail}</span>}
              {typeof step.elapsedMs === 'number' && <span className="hint m" style={{ marginLeft: 'auto', flexShrink: 0 }}>{step.elapsedMs}ms</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 台账查询：结构化结果，不经模型生成（FR-3.4/4.1）。点行看项目档案。 */
export function LedgerCard({ table, onCorrect }: { table: LedgerTable; onCorrect: () => void }) {
  const nav = useNavigate();
  const [peek, setPeek] = useState<string | null>(null);
  if (table.detail && !table.isCandidate) return <ProjectCard detail={table.detail} amountVisible={table.amountVisible} />;
  if (table.detail && table.isCandidate) {
    return <>
      <div className="rc-mt"><Notice tone="warn" title="待核实项目" detail={table.note || '地点条件只产生候选匹配，实施地尚未核实。'} /></div>
      <ProjectCard detail={table.detail} amountVisible={table.amountVisible} />
    </>;
  }
  const f = table.filters;
  const cond = ledgerFilterSummary(f);
  const candidate = table.isCandidate || table.rows.some((r) => r.isCandidate);
  const displayedRows = table.rows.length;
  const columnCount = table.amountVisible ? 7 : 6;
  return (
    <ResultCard className="rc-mt" icon="table" title={candidate ? '待核实项目' : '项目台账'} sub={`本轮理解：${cond}`} flush
      right={<Tag>{displayedRows} 条{table.truncated ? '（部分结果）' : ''}</Tag>}
      foot={<>
        <FootNote>{table.note || (candidate ? '结果含待核实候选，请打开项目档案确认；不代表全部匹配项目。' : '点「预览」就地看原件，点行打开完整档案')}</FootNote>
        <Btn onClick={onCorrect}>不是查台账？按知识问答回答</Btn>
      </>}>
      <div className="rc-scroll">
        <table className="ltable">
          <thead><tr>
            {['项目编号', '客户', '年份', '设备型号', ...(table.amountVisible ? ['合同金额'] : []), '交付状态', ''].map((h, i) => (
              <th key={h || `x${i}`} className={h === '合同金额' || h === '年份' ? 'num' : undefined}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.projectNo} onClick={() => nav(`/projects/${encodeURIComponent(r.projectNo)}`, { state: { from: 'chat' } })}
                title="打开项目档案">
                <td className="no">
                  {r.projectNo}
                  {(r.isCandidate || table.isCandidate) && <> <Tag kind="warn">待核实</Tag></>}
                </td>
                <td>{r.customerName}</td>
                <td className="num">{r.year}</td>
                <td className="m">{r.deviceModel ?? '—'}</td>
                {table.amountVisible && <td className="num">{r.contractAmount != null ? `¥ ${r.contractAmount.toLocaleString()}` : '—'}</td>}
                <td>{r.deliveryStatus ? (DELIVERY_LABEL[r.deliveryStatus] ?? r.deliveryStatus) : '—'}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <Btn kind="text" onClick={() => setPeek(r.projectNo)}>预览</Btn>
                </td>
              </tr>
            ))}
            {table.rows.length === 0 && <tr><td colSpan={columnCount} className="empty">
              {candidate
                ? '暂未找到可确认的项目记录；可以继续查看回答中的企业资料线索。'
                : '暂未找到项目记录；可以换一种说法继续提问。'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      {peek && <ProjectPreviewModal projectNo={peek} onClose={() => setPeek(null)} />}
    </ResultCard>
  );
}

/** 就地翻译：默认对照，术语命中标出来（FR-6.1/6.5）。 */
export function TranslationCard({ data }: {
  data: TextTranslationResult & { direction: string; source: string | null; sourceText: string };
}) {
  const [side, setSide] = useState<'pair' | 'target'>('pair');
  const zh2en = data.direction === 'zh2en';
  const [copied, setCopied] = useState(false);
  return (
    <ResultCard className="rc-mt" icon="lang" title={zh2en ? '中译英' : '英译中'} sub={data.source ? `译自${data.source}` : undefined} flush
      right={<>
        {data.termsApplied.length > 0 && <Tag>{data.termsApplied.length} 条术语已套用</Tag>}
        {data.pairs.length > 0 && <Seg label="怎么看" value={side} onChange={setSide} items={[{ value: 'pair', label: '对照' }, { value: 'target', label: '只看译文' }]} />}
        <Btn icon="copy" onClick={() => void navigator.clipboard?.writeText(data.translation).then(() => setCopied(true))}>{copied ? '已复制' : '复制译文'}</Btn>
      </>}
      foot={data.termsApplied.length > 0 && <>
        <span className="rc-note" style={{ flex: '0 0 auto' }}>已套用术语</span>
        {data.termsApplied.slice(0, 8).map((t) => (
          <Tag key={t.zh + t.en}>{t.zh}<Icon name="forward" size={11} />{t.en}</Tag>
        ))}
      </>}>
      {data.contractNotice && <div style={{ padding: '10px 14px 0' }}><Notice tone="warn" title="合同类文字" detail={data.contractNotice} /></div>}
      {side === 'target' || data.pairs.length === 0 ? (
        <div className="rc-text" style={{ padding: '10px 14px', fontSize: 13, color: 'var(--ink)' }}>{data.translation}</div>
      ) : (
        data.pairs.map((p, i) => (
          <div key={i} className="tpair">
            <div className="tpair-s">{p.source}</div>
            <div className="tpair-t">{p.target}</div>
          </div>
        ))
      )}
    </ResultCard>
  );
}

/** 故障案例：命中一条直接摊开，多条给列表。 */
export function CasesCard({ rows, detail, keyword, note }: {
  rows: CaseRow[]; detail: CaseDetailData | null; keyword: string; note: string;
}) {
  const nav = useNavigate();
  const [open, setOpen] = useState<CaseDetailData | null>(detail);
  return (
    <ResultCard className="rc-mt" icon="wrench" title={open ? open.caseNo : '故障案例'}
      sub={open ? [open.deviceModel, open.alarmCode].filter(Boolean).join(' · ') : `检索词：${keyword || '（全部）'}`} flush={!open}
      right={open ? <>
        {rows.length > 1 && <Btn kind="text" icon="back" onClick={() => setOpen(null)}>回到列表</Btn>}
        <Btn iconRight="right" onClick={() => nav(`/cases/${open.id}`, { state: { from: 'chat' } })}>打开完整档案</Btn>
      </> : <Tag>{rows.length} 条</Tag>}
      foot={note ? <FootNote>{note}</FootNote> : undefined}>
      {open ? (
        <>
          <CaseSection title="故障现象" text={open.phenomenon} />
          <CaseSection title="原因判断" text={open.causeAnalysis} />
          <CaseSection title="处理步骤" text={open.steps} />
          {open.spareParts && <CaseSection title="所用备件" text={open.spareParts} />}
          <CaseSection title="处理结果" text={open.result} />
        </>
      ) : (
        rows.map((r) => (
          <CardRow key={r.id} lead={r.caseNo} onClick={() => void openCase(r.id, setOpen)}
            right={r.sourceCompany && <Tag>来自{r.sourceCompany}</Tag>}>
            <b>{r.deviceModel}</b>{r.alarmCode ? ` · ${r.alarmCode}` : ''} — {r.phenomenon}
          </CardRow>
        ))
      )}
    </ResultCard>
  );
}

async function openCase(id: string, set: (d: CaseDetailData) => void) {
  const { get } = await import('../../lib/api');
  try { set(await get<CaseDetailData>(`/api/cases/${id}`)); } catch { /* 详情打不开就留在列表 */ }
}

function CaseSection({ title, text }: { title: string; text: string }) {
  return (
    <div className="case-sec">
      <div className="case-sec-t">{title}</div>
      <div className="rc-text" style={{ color: 'var(--ink)' }}>{text}</div>
    </div>
  );
}

/** 生成意图：把匹配的模板递到对话里，点一个就在这儿开始填。 */
export function TemplatePicker({ templates, onPick, busy }: {
  templates: QaTemplateRec[]; onPick: (t: QaTemplateRec) => void; busy: boolean;
}) {
  return (
    <ResultCard className="rc-mt" icon="file" title="可用模板" sub="挑一个就在这儿开始填，不换页" flush right={<Tag>{templates.length} 个</Tag>}>
      {templates.map((t) => (
        <CardRow key={t.id} disabled={busy} onClick={() => onPick(t)}
          right={<>
            <Tag>{t.docType}</Tag>
            <span className="m">{t.slotCount} 项</span>
            <Btn kind="text" iconRight="right" disabled={busy} onClick={() => onPick(t)}>用这个</Btn>
          </>}>
          <b>{t.name}</b>
        </CardRow>
      ))}
    </ResultCard>
  );
}

/** 回答的依据：折起来，点开看每条出处与原文片段。 */
export function SourcesCard({ sources, focus }: { sources: Source[]; focus: number | null }) {
  const [open, setOpen] = useState(false);
  const show = open || focus != null;
  return (
    <div style={{ marginTop: 8 }}>
      <button className="gbtn" style={{ height: 24, fontSize: 11.5 }} onClick={() => setOpen(!open)}>
        {show ? '收起依据' : `查看 ${sources.length} 条依据`}
      </button>
      {show && (
        <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {sources.map((s) => (
            <div key={s.index} className="card"
              ref={s.index === focus ? (el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) : undefined}
              style={{
                padding: '8px 11px',
                ...(s.index === focus ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 3px var(--accent-bg)' } : {}),
              }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                <span className="pill pill-accent m">{s.index}</span>
                <ClsBadge cls={s.classification as Classification} />
                <span style={{ fontSize: 12, fontWeight: 500 }}>{s.docTitle}</span>
                <span className="m" style={{ fontSize: 10.5, color: 'var(--ink-3)', marginLeft: 'auto' }}>{s.score.toFixed(2)}</span>
              </div>
              <div className="hint" style={{ marginBottom: 3 }}>
                {s.section ?? '—'}{s.pageNo != null ? ` · 第 ${s.pageNo} 页` : ''}
              </div>
              <div style={{ fontSize: 11.5, lineHeight: 1.7, color: 'var(--ink-2)' }}>{s.excerpt}…</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 没有检索到依据时：说清楚为什么，不硬答（FR-4.8）。 */
export function NoResultCard({ message, docs }: { message: string; docs: string[] }) {
  return (
    <div style={{ marginTop: 8, padding: '9px 12px', borderRadius: 6, background: 'var(--cls-int-bg)',
      border: '1px solid var(--cls-int-line)', fontSize: 12, lineHeight: 1.8, color: 'var(--cls-int)' }}>
      <Prose text={message} style={{ fontSize: 12, color: 'inherit' }} />
      {docs.length > 0 && <div style={{ marginTop: 4 }}>可能相关的文档：{docs.map((d) => `《${d}》`).join('、')}</div>}
    </div>
  );
}

/** 项目档案：台账只命中一条时直接摊开，省掉再点一次。 */
export function ProjectCard({ detail, amountVisible }: { detail: ProjectDetail; amountVisible: boolean }) {
  const nav = useNavigate();
  const r = detail.row;
  const fields: [string, string][] = [
    ['客户', r.customerName],
    ['年份', String(r.year)],
    ['设备类型', r.deviceType],
    ['设备型号', r.deviceModel ?? '—'],
    ['规格参数', r.specParams ?? '—'],
    ...(amountVisible && r.contractAmount != null
      ? ([['合同金额', r.contractAmount.toLocaleString()]] as [string, string][]) : []),
    ['交付状态', r.deliveryStatus ? (DELIVERY_LABEL[r.deliveryStatus] ?? r.deliveryStatus) : '—'],
    ['负责人', r.ownerName ?? '—'],
  ];
  return (
    <ResultCard className="rc-mt" icon="layers" title={<span className="m">{r.projectNo}</span>} sub={`${r.customerName} · 台账只命中这一条，档案直接摊开`} flush
      foot={<>
        <FootNote>点资料看原件</FootNote>
        <Btn iconRight="right" onClick={() => nav(`/projects/${encodeURIComponent(r.projectNo)}`, { state: { from: 'chat' } })}>打开完整档案</Btn>
      </>}>
      <KvList items={fields.map(([k, v]) => ({ name: k, value: v }))} />
      {detail.documents.length > 0 && (
        <>
          <div className="rc-sec" style={{ borderTop: '1px solid var(--line-soft)' }}>项目资料<em>{detail.documents.length}</em></div>
          {detail.documents.map((d) => (
            <CardRow key={d.docId} lead={<FileGlyph name={d.title} size={14} />}
              onClick={() => nav(`/admin/corpus/${d.docId}/preview`, { state: { from: 'chat' } })}
              right={<><ClsBadge cls={d.classification} /><span>{d.docCategory}</span></>}>
              {d.title}
            </CardRow>
          ))}
        </>
      )}
    </ResultCard>
  );
}

/** 工单状态 → 小点：刚提交等人派（琥珀）、处理中（彗星尾）、解决了（绿）、关了（灰）。 */
const TICKET_STATUS: Record<TicketStatus, 'run' | 'ok' | 'wait' | 'queue'> = {
  Submitted: 'wait', Assigned: 'run', InProgress: 'run',
  Resolved: 'ok', Closed: 'queue',
};

/** 报修工单：一行一单，点开看流转记录（FR-8.8）。 */
export function TicketsCard({ rows, status, note }: {
  rows: TicketRow[]; status: string | null; note: string;
}) {
  const nav = useNavigate();
  const [open, setOpen] = useState<string | null>(rows.length === 1 ? rows[0].id : null);
  return (
    <ResultCard className="rc-mt" icon="ticket" title="报修工单" sub="点一条看流转记录" flush
      right={<>
        {status && <Tag>{TICKET_LABEL[status as TicketStatus] ?? status}</Tag>}
        <Tag>{rows.length} 条</Tag>
      </>}
      foot={<>
        <FootNote>{note}</FootNote>
        <Btn iconRight="right" onClick={() => nav('/tickets', { state: { from: 'chat' } })}>去工单台改状态或派工</Btn>
      </>}>
      {rows.map((t) => (
        <div key={t.id}>
          <CardRow lead={t.ticketNo} open={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}
            right={<>
              <Status kind={TICKET_STATUS[t.status] ?? 'queue'}>{TICKET_LABEL[t.status] ?? t.status}</Status>
              {t.assigneeName && <span>{t.assigneeName}</span>}
            </>}>
            <b>{t.deviceNo}</b> — {t.description}
          </CardRow>
          {open === t.id && (
            <div className="rc-row-more">
              <div style={{ marginBottom: 5 }}>联系方式：{t.contact}　·　客户号：<span className="m">{t.customerNo}</span></div>
              {t.trail.length === 0 ? <div className="hint">还没有流转记录。</div> : t.trail.map((e, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                  <span className="m" style={{ flex: '0 0 auto', color: 'var(--ink-3)' }}>{e.at.slice(0, 16).replace('T', ' ')}</span>
                  <Tag>{TICKET_LABEL[e.status as TicketStatus] ?? e.status}</Tag>
                  <span style={{ minWidth: 0 }}>{e.by}{e.note ? `：${e.note}` : ''}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </ResultCard>
  );
}

/** 基准候选：查到历史项目后递出来，点一张就按它的配置继承。 */
export function BaseCards({ items, active, onPick }: {
  items: { projectNo: string; customerName: string; year: number; deviceType: string; deviceModel: string | null; inheritableSlots: number }[];
  active: boolean; onPick: (projectNo: string | null) => void;
}) {
  // 拿它当基准之前先看一眼这单当时是怎么做的——光有编号和型号决定不了
  const [peek, setPeek] = useState<string | null>(null);
  return (
    <ResultCard className="rc-mt" icon="versions" title="可作基准的历史项目" sub="选一条就按它的配置往当前单子里填，逐项可改" flush
      right={<Tag>{items.length} 条</Tag>}
      foot={active && <>
        <FootNote>没有合适的也可以不用基准</FootNote>
        <Btn onClick={() => onPick(null)}>不用基准，逐项填</Btn>
      </>}>
      {items.map((c) => (
        <CardRow key={c.projectNo} lead={c.projectNo} disabled={!active} onClick={() => onPick(c.projectNo)}
          right={<>
            <span>可继承 <span className="m">{c.inheritableSlots}</span> 项</span>
            <Btn kind="text" onClick={() => setPeek(c.projectNo)}>预览</Btn>
            {active && <Btn kind="text" iconRight="right" onClick={() => onPick(c.projectNo)}>用这个</Btn>}
          </>}>
          {c.customerName} · {c.year} · {c.deviceType}{c.deviceModel ? ` ${c.deviceModel}` : ''}
        </CardRow>
      ))}
      {peek && (
        <ProjectPreviewModal projectNo={peek} onClose={() => setPeek(null)}
          onPick={active ? onPick : undefined} />
      )}
    </ResultCard>
  );
}

/** 一份文件的版式预览：不进语料库也能看，比如刚译出来的那一版。 */
export function DocPreviewModal({ src, fileName, onClose, page, find, note }: {
  src: string; fileName: string; onClose: () => void; page?: number | null; find?: string | null; note?: string;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box pv" onClick={(e) => e.stopPropagation()}>
        <div className="pv-hd">
          <span style={{ fontSize: 13, fontWeight: 600 }}>{fileName}</span>
          {note && <span className="hint">{note}</span>}
          <div style={{ flexGrow: 1 }} />
          <button className="pbtn" style={{ height: 26, fontSize: 12, padding: '0 12px' }}
            onClick={() => void download(src, fileName)}>下载<Icon name="download" size={13} className="gi" /></button>
          <button className="gbtn" style={{ height: 26, fontSize: 12 }} onClick={onClose}>关闭</button>
        </div>
        <div className="pv-body">
          <div className="pv-main"><FileView src={src} fileName={fileName} page={page} find={find} /></div>
        </div>
      </div>
    </div>
  );
}

/** 整篇译文（FR-6.3）：译出来的是一份排好版的文件，所以这里给的是「看原件版式」和「下载」，
    不是一段贴在对话里的文字。回填不了的地方、套用了哪些已审定术语，都摆在明处——
    译文能不能对外，得由人看着这两样决定（FR-6.6）。 */
export function TranslatedCard({ data }: { data: GenTranslated }) {
  const [peek, setPeek] = useState(false);
  const [more, setMore] = useState(false);
  const zh2en = data.direction === 'zh2en';
  const src = `/api/generate/translated/${data.taskId}.docx`;
  const hasBody = !!data.notice || data.draftBlank > 0 || more;
  return (<>
    <ResultCard className="rc-mt" icon={<FileGlyph name={data.fileName} size={16} />} title={data.fileName}
      sub={zh2en ? '英文版' : '中文版'}
      right={<>
        <Tag>{data.translated}/{data.paragraphs} 段</Tag>
        {data.unfillable.length > 0 && <Tag kind="warn">{data.unfillable.length} 处未回填</Tag>}
      </>}
      foot={<>
        <FootNote>{data.terms.length > 0 ? `${data.terms.length} 条术语按已审定译法统一` : '译文能不能对外，请先看一遍版式'}</FootNote>
        {(data.terms.length > 0 || data.unfillable.length > 0) && (
          <Btn kind="text" iconRight={more ? 'chevUp' : 'down'} onClick={() => setMore(!more)}>{more ? '收起明细' : '看术语与未回填明细'}</Btn>
        )}
        <Btn icon="eye" onClick={() => setPeek(true)}>看版式</Btn>
        <Btn kind="pri" icon="download" onClick={() => void download(src, data.fileName)}>下载</Btn>
      </>}>
      {hasBody && <>
        {data.notice && <Notice tone="warn" title="请先核对" detail={data.notice} />}
        {data.draftBlank > 0 && (
          <Notice title={`中文稿里还有 ${data.draftBlank} 项留空`} detail="译文里同样是空的。补齐后说一声「再出一版英文的」即可。" />
        )}
        {more && (
          <div style={{ marginTop: data.notice || data.draftBlank > 0 ? 10 : 0 }}>
            {data.terms.length > 0 && (
              <>
                <div className="case-sec-t">按已审定译法统一</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: data.unfillable.length ? 10 : 0 }}>
                  {data.terms.map((t) => (
                    <Tag key={t.zh + t.en}>{t.zh}<Icon name="forward" size={11} />{t.en}</Tag>
                  ))}
                </div>
              </>
            )}
            {data.unfillable.length > 0 && (
              <>
                <div className="case-sec-t">没能回填，仍是原文</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.8, color: 'var(--ink-2)' }}>
                  {data.unfillable.map((u, i) => <li key={i}>{u}</li>)}
                </ul>
              </>
            )}
          </div>
        )}
      </>}
    </ResultCard>
    {peek && <DocPreviewModal src={src} fileName={data.fileName} onClose={() => setPeek(false)} />}
  </>);
}
