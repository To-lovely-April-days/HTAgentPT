// 后台首页（卡片版）：白为主，黑和品牌红点缀。按这个人的权限拼——
// 有「审计与统计」的人（系统管理员、管理层）先看一张总览：第一行四个数，下面资料进度 / 今天各时段用量，再下面近 5 周每天用量 / 主要用来做什么 / 要处理；
// 别的角色（资料管理员、采购、部门主管、售后）看他该看的那几张卡：审核、该更新的价格、待我审批、没结的工单……
// 没有对应权限的块不请求（越权请求会进审计）、不显示。
import { Fragment, useState } from 'react';
import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Perm, TICKET_LABEL } from '../../lib/types';
import type { ApprovalSummary, CaseRow, ClauseRow, CustomerRequestRow, DocRow, TermRow, TicketRow } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { HEAD_REVIEW_API } from './reviewApi';

// ── 接口返回 ─────────────────────────────────────────
interface OpsAlert { kind: string; runId: string; startedAt: string; error: string | null; consecutiveFailures: number; acknowledgedAt: string | null }
interface BackupStatus { rows: { kind: string; configured: boolean; last: { startedAt: string; ok: boolean | null } | null }[] }
interface Consistency { currentModel: string; totalChunks: number; inconsistent: number }
interface ModelStatus { mode: string; online: boolean; name: string; error: string | null }
interface Daily {
  days: { date: string; total: number }[];
  totals: { calls: number; prevCalls: number; activeUsers: number; prevActiveUsers: number; totalUsers: number; hitRate: number | null; prevHitRate: number | null };
  moduleRows: { name: string; n: number; prev: number }[];
}
interface Today { hours: { hour: number; n: number }[]; questions: number; people: number; avgSeconds: number | null; avgLookups: number | null; busiestHour: number | null }
interface DeptRows { rows: { name: string; members: number; active: number; calls: number; prevCalls: number }[] }
interface Quality { answers: number; helpful: number; notHelpful: number; prevNotHelpful: number; noResult: number }
interface QualityOpen { open: number }
interface MyDept {
  isHead: boolean; name: string; members: number; active: number; calls: number; prevCalls: number; notHelpful: number;
  people: { userId: string; name: string; calls: number; lastAt: string | null }[]; modules: { name: string; n: number }[];
}
interface Prices {
  items: number; suppliers: number; staleCount: number;
  stale: { name: string; spec: string | null; group: string | null; supplier: string | null; date: string; months: number }[];
  recent: { file: string; table: string; date: string; uploadedAt: string; items: number }[];
  uploadsThisMonth: number; itemsThisMonth: number; lookupsThisMonth: number; lookupsPrevMonth: number;
}

const BACKUP_LABEL: Record<string, string> = { LocalIncremental: '本地增量', LocalFull: '本地全量', RemoteFull: '异地全量' };
const WEEKDAY = '日一二三四五六';
const DAY = 86_400_000;

function startOfWeek(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));   // 周一为一周开始，与服务端统计口径一致
  return x;
}
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const now = new Date();
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  if (t.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (t.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return `${t.getMonth() + 1}/${t.getDate()}`;
}

const mb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// ── 小零件 ───────────────────────────────────────────
type Tone = 'mute' | 'ink' | 'dark' | 'red';
const Pill = ({ tone = 'mute', children }: { tone?: Tone; children: ReactNode }) => <span className={'ac-pill ' + tone}>{children}</span>;
const B = ({ children }: { children: ReactNode }) => <b className="ac-b">{children}</b>;

function change(cur: number, prev: number, unit = '%'): string | null {
  if (unit === '%' && prev === 0) return null;
  const v = unit === '%' ? Math.round(((cur - prev) / prev) * 100) : Math.round((cur - prev) * 10) / 10;
  if (v === 0) return '持平';
  return `${v > 0 ? '↑' : '↓'} ${Math.abs(v)}${unit}`;
}

function More({ to, children }: { to: string; children: ReactNode }) {
  return <NavLink to={to} className="ac-more">{children}<Icon name="right" size={13} /></NavLink>;
}

/** 卡片：左上角浅灰图标块 + 标题 + 条数 + 一句说明，右边放「全部 / 管理」。 */
function Card({ icon, title, count, sub, right, className, children }: {
  icon: string; title: string; count?: number; sub?: ReactNode; right?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <section className={'ac-card' + (className ? ' ' + className : '')}>
      <div className="ac-card-hd">
        <span className="ac-tile"><Icon name={icon} size={16} /></span>
        <h2>{title}</h2>
        {count !== undefined && <span className="ac-count">{count.toLocaleString()}</span>}
        {sub && <span className="ac-sub">{sub}</span>}
        {right && <span className="ac-hd-r">{right}</span>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="ac-empty">{children}</div>;
}

const Avatar = ({ name }: { name: string | null | undefined }) => <span className="ac-ava">{(name ?? '系').slice(0, 1)}</span>;

/** 横向条：名称、数、占比。 */
function Bars({ rows }: { rows: { name: string; n: number; note?: ReactNode }[] }) {
  const hi = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div className="ac-bars">
      {rows.map((r) => (
        <div key={r.name} className="ac-bar-r">
          <div className="ac-bar-t"><span>{r.name}</span><b>{r.n.toLocaleString()}</b><span className="ac-bar-note">{r.note}</span></div>
          <i className="ac-bar-track"><i style={{ width: `${(r.n / hi) * 100}%` }} /></i>
        </div>
      ))}
    </div>
  );
}

/** 右栏「名称 …… 数」。 */
function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return <div className="ac-kv">{rows.map(([a, b], i) => <div key={i} className="ac-kv-r"><span className="ac-kv-a">{a}</span><span className="ac-kv-b">{b}</span></div>)}</div>;
}

// ── 总览里的几张卡 ────────────────────────────────────
function KpiStrip({ items }: { items: { icon: string; label: string; value: string; unit?: string; pill?: ReactNode }[] }) {
  return (
    <section className="ac-card ac-kpis">
      {items.map((k) => (
        <div key={k.label} className="ac-kpi">
          <span className="ac-tile lg"><Icon name={k.icon} size={17} /></span>
          <div className="ac-kpi-t"><span>{k.label}</span><div><b>{k.value}</b>{k.unit && <small>{k.unit}</small>}</div></div>
          {k.pill && <span className="ac-kpi-p">{k.pill}</span>}
        </div>
      ))}
    </section>
  );
}

/** 今天各钟点用量：上面三个小数，下面按钟点的柱子，最忙的那个钟点红色。 */
function HoursCard({ t }: { t: Today | undefined }) {
  const hours = t?.hours ?? [];
  const hi = Math.max(1, ...hours.map((h) => h.n));
  const stats: [string, string][] = [
    [t?.avgSeconds != null ? `${Math.round(t.avgSeconds)} 秒` : '—', '平均回答用时'],
    [t ? `${t.questions} / ${t.people} 人` : '—', '今天提问 / 在问的人'],
    [t?.avgLookups != null ? `${t.avgLookups} 次` : '—', '每问平均查资料'],
  ];
  return (
    <Card icon="clock" title="今天各时段用量">
      <div className="ac-hours">
        <div className="ac-stats">{stats.map(([v, l], i) => <div key={l}><b className={i === 0 ? 'red' : ''}>{v}</b><span>{l}</span></div>)}</div>
        <div className="ac-hbars">
          {hours.map((h) => (
            <div key={h.hour} className={'ac-hbar' + (h.hour === t?.busiestHour ? ' on' : '')} title={`${h.hour} 点 · ${h.n} 次`}>
              <i style={{ height: `${Math.max(4, (h.n / hi) * 100)}%` }} />
              <span>{h.hour % 2 === 0 ? (h.hour === hours[0]?.hour ? `${h.hour} 点` : h.hour) : ''}</span>
            </div>
          ))}
        </div>
        <div className="ac-busy" />
        <div className="ac-busy-l"><span>闲</span><span>忙{t?.busiestHour != null ? `（${t.busiestHour} 点最忙）` : ''}</span></div>
      </div>
    </Card>
  );
}

/** 近 5 周每天用量：圆里是当天调用次数，越多颜色越深；周末浅灰；今天红色；还没到的日子虚线圈。 */
function CalendarCard({ days }: { days: { date: string; total: number }[] }) {
  const byDate = new Map(days.map((d) => [d.date, d.total]));
  const now = new Date();
  const today = ymd(now);
  const start = startOfWeek(now); start.setDate(start.getDate() - 28);
  const cells = Array.from({ length: 35 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const hi = Math.max(1, ...cells.filter((d) => d.getDay() % 6 !== 0).map((d) => byDate.get(ymd(d)) ?? 0));
  const level = (n: number) => (n === 0 ? 0 : n / hi < 0.35 ? 1 : n / hi < 0.6 ? 2 : n / hi < 0.85 ? 3 : 4);
  return (
    <Card icon="calendar" title="近 5 周每天用量">
      <div className="ac-cal">
        {'一二三四五六日'.split('').map((w) => <span key={w} className="ac-cal-w">{w}</span>)}
        {cells.map((d) => {
          const key = ymd(d);
          const n = byDate.get(key) ?? 0;
          const cls = key === today ? 'today' : key > today ? 'future' : d.getDay() % 6 === 0 ? 'weekend' : `l${level(n)}`;
          return <span key={key} className="ac-cal-c"><i className={cls} title={`${d.getMonth() + 1}/${d.getDate()} · ${n} 次`}>{key > today ? '' : n || ''}</i></span>;
        })}
      </div>
      <div className="ac-cal-l">少<i className="l1" /><i className="l2" /><i className="l3" /><i className="l4" />多<span><i className="today" />今天</span></div>
    </Card>
  );
}

/** 主要用来做什么：气泡越大占比越高，最大的那个浅红。 */
function BubbleCard({ rows }: { rows: { name: string; n: number }[] }) {
  const top = rows.filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, 4);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const pos = [[36, 50], [72, 30], [68, 74], [90, 56]];   // 圆心位置（%）
  const max = Math.sqrt(top[0]?.n ?? 1);
  return (
    <Card icon="pie" title="主要用来做什么" sub="近 5 周">
      {top.length === 0 ? <Empty>近 5 周还没有人用。</Empty> : (
        <>
          <div className="ac-bubbles">
            {top.map((r, i) => {
              const d = Math.max(38, Math.round((Math.sqrt(r.n) / max) * 128));
              return <span key={r.name} className={`ac-bub b${i}`} style={{ width: d, height: d, left: `calc(${pos[i][0]}% - ${d / 2}px)`, top: `calc(${pos[i][1]}% - ${d / 2}px)` }}>{Math.round((r.n / Math.max(1, total)) * 100)}%</span>;
            })}
          </div>
          <div className="ac-legend">{top.map((r, i) => <span key={r.name}><i className={`b${i}`} />{r.name}</span>)}</div>
        </>
      )}
    </Card>
  );
}

interface TodoItem { icon: string; title: string; sub: string; action: string; to?: string; onClick?: () => void }

function TodoCard({ items }: { items: TodoItem[] }) {
  const nav = useNavigate();
  return (
    <Card icon="inbox" title="今天要处理的" count={items.length}>
      {items.length === 0 ? <Empty>今天没有要处理的事。</Empty> : (
        <div className="ac-todo">
          {items.map((t, i) => (
            <div key={t.title} className="ac-todo-r">
              <span className="ac-todo-i"><Icon name={t.icon} size={15} /></span>
              <div className="ac-todo-t"><b>{t.title}</b><span>{t.sub}</span></div>
              <button type="button" className={'ac-btn' + (i === 0 ? ' dark' : '')} onClick={() => (t.onClick ? t.onClick() : t.to && nav(t.to))}>{t.action}</button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function AdminHome() {
  const { profile } = useAuth();
  const has = (p: string) => profile?.permissions.includes(p) ?? false;
  const nav = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  const canOps = has(Perm.SystemConfig);
  const canStats = has(Perm.AuditRead);
  const canCorpus = has(Perm.CorpusManage);
  const canUsers = has(Perm.UserManage);
  const canPrices = has(Perm.PriceManage);
  const canTickets = has(Perm.TicketHandle);
  const canCases = has(Perm.CaseReview);
  const canTerms = has(Perm.MetaManage);
  const canClauses = has(Perm.TemplateManage);

  const approvals = useQuery({ queryKey: ['approvals-summary'], retry: false, queryFn: () => get<ApprovalSummary>('/api/approvals/summary') });
  const isHead = !!approvals.data?.isHead && !canCorpus;   // 能管全部资料的人审批走「资料管理」

  const alerts = useQuery({ queryKey: ['ops-alerts'], enabled: canOps, queryFn: () => get<OpsAlert[]>('/api/ops/alerts') });
  const backup = useQuery({ queryKey: ['ops-backup'], enabled: canOps, queryFn: () => get<BackupStatus>('/api/ops/backup/status') });
  const consistency = useQuery({ queryKey: ['ops-consistency'], enabled: canOps, queryFn: () => get<Consistency>('/api/ops/embedding-consistency') });
  const model = useQuery({ queryKey: ['ops-model'], enabled: canOps, refetchInterval: 60_000, queryFn: () => get<ModelStatus>('/api/ops/model-status') });
  const daily = useQuery({ queryKey: ['stats-daily', 35], enabled: canStats, queryFn: () => get<Daily>('/api/stats/daily?days=35') });
  const today = useQuery({ queryKey: ['ah-today'], enabled: canStats, refetchInterval: 300_000, queryFn: () => get<Today>('/api/admin-home/today') });
  const depts = useQuery({ queryKey: ['ah-depts'], enabled: canStats, queryFn: () => get<DeptRows>('/api/admin-home/departments?days=30') });
  const quality = useQuery({ queryKey: ['ah-quality'], enabled: canStats, queryFn: () => get<Quality>('/api/admin-home/quality?days=30') });
  const docs = useQuery({ queryKey: ['docs-all'], enabled: canCorpus, queryFn: () => get<DocRow[]>('/api/documents') });
  const qOpen = useQuery({ queryKey: ['quality-summary', 7], enabled: canCorpus, queryFn: () => get<QualityOpen>('/api/quality/summary?days=7') });
  const terms = useQuery({ queryKey: ['terms-pending'], enabled: canTerms, queryFn: () => get<TermRow[]>('/api/terms?status=Pending') });
  const clauses = useQuery({ queryKey: ['clauses-pending'], enabled: canClauses, queryFn: () => get<ClauseRow[]>('/api/clauses?status=Pending') });
  const myDept = useQuery({ queryKey: ['ah-my-dept'], enabled: isHead, queryFn: () => get<MyDept>('/api/admin-home/my-dept?days=30') });
  const headFiles = useQuery({ queryKey: [HEAD_REVIEW_API.key], enabled: isHead, queryFn: () => get<DocRow[]>(HEAD_REVIEW_API.list) });
  const headCustomers = useQuery({ queryKey: ['approvals-customers'], enabled: isHead, queryFn: () => get<CustomerRequestRow[]>('/api/approvals/customers') });
  const prices = useQuery({ queryKey: ['ah-prices'], enabled: canPrices, queryFn: () => get<Prices>('/api/admin-home/prices') });
  const tickets = useQuery({ queryKey: ['tickets'], enabled: canTickets, queryFn: () => get<TicketRow[]>('/api/tickets') });
  const cases = useQuery({ queryKey: ['review-pending'], enabled: canCases, queryFn: () => get<CaseRow[]>('/api/review/cases') });

  const run = async (fn: () => Promise<unknown>, keys: string[][]) => {
    setBusy(true);
    try { await fn(); keys.forEach((k) => void qc.invalidateQueries({ queryKey: k })); } finally { setBusy(false); }
  };

  if (!profile) return null;
  const now = new Date();

  // ── 要处理（别处没单独列的待办，最急的排前面）──────────
  const docRows = docs.data ?? [];
  const pending = docRows.filter((d) => d.review === 'Pending').sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt));
  const failed = docRows.filter((d) => d.parseStatus === 'Failed');
  const parsing = docRows.filter((d) => ['Queued', 'Parsing', 'Reparsing', 'Waiting'].includes(d.parseStatus));
  const todo: TodoItem[] = [];
  const m = model.data;
  if (canOps && m && m.mode !== 'stub' && !m.online) todo.push({ icon: 'warn', title: '对话模型不在线', sub: '同事现在问不了问题', action: '去看', to: '/admin/settings' });
  if (canCorpus && failed.length > 0) todo.push({ icon: 'warn', title: `${failed.length} 份文件解析失败`, sub: failed[0].parseError ?? (failed[0].title || failed[0].fileName), action: '处理', to: '/admin/corpus' });
  const remote = backup.data?.rows.find((r) => r.kind === 'RemoteFull');
  if (canOps && remote && !remote.configured) todo.push({ icon: 'database', title: '异地备份还没配置', sub: '服务器硬盘坏了，数据只有本机这一份', action: '去配置', to: '/admin/settings' });
  if (canOps && (consistency.data?.inconsistent ?? 0) > 0) todo.push({ icon: 'database', title: `${consistency.data!.inconsistent} 个分块要重建向量`, sub: `模型 ${consistency.data!.currentModel}`, action: '去看', to: '/admin/settings' });
  if (canCorpus && pending.length > 0) {
    const days = Math.floor((now.getTime() - new Date(pending[0].uploadedAt).getTime()) / DAY);
    todo.push({ icon: 'upload', title: `${pending.length} 份上传等审核`, sub: days >= 1 ? `最早的等了 ${days} 天` : '今天传的', action: '审核', to: '/admin/corpus?tab=review' });
  }
  if (canCorpus && (qOpen.data?.open ?? 0) > 0) todo.push({ icon: 'thumbDown', title: `${qOpen.data!.open} 条回答没帮上`, sub: '看看是缺资料还是答错了', action: '查看', to: '/admin/quality' });
  if (canTerms && (terms.data?.length ?? 0) > 0) todo.push({ icon: 'list', title: `${terms.data!.length} 个术语待确认`, sub: '翻译里新出现的', action: '查看', to: '/admin/meta' });
  if (canClauses && (clauses.data?.length ?? 0) > 0) todo.push({ icon: 'file', title: `${clauses.data!.length} 条合同条款待审定`, sub: '条款库的新版本', action: '查看', to: '/admin/templates' });

  // ── 页头一句话（没有总览的角色才写）────────────────────
  const facts: ReactNode[] = [];
  const cards: { key: string; wide: boolean; node: ReactNode }[] = [];

  // 部门主管：待我审批 + 本部门
  if (isHead) {
    const files = headFiles.data ?? [];
    const custs = headCustomers.data ?? [];
    const d = myDept.data;
    if (files.length + custs.length > 0) facts.push(<>有 <B>{files.length + custs.length} 件</B>等你审批</>);
    cards.push({
      key: 'approvals', wide: true, node: (
        <Card icon="inbox" title="待我审批" count={files.length + custs.length} sub="通过后文件才会入库，新客户才会进名单" right={<More to="/approvals">全部审批</More>}>
          {files.length + custs.length === 0 ? <Empty>没有等你审批的。</Empty> : (
            <table className="ac-table">
              <thead><tr><th>内容</th><th>类型</th><th>谁提的</th><th className="r">提交</th><th /></tr></thead>
              <tbody>
                {files.slice(0, 6).map((f) => (
                  <tr key={f.id}>
                    <td className="ac-ell">{f.title || f.fileName}</td><td><Pill>文件</Pill></td>
                    <td><span className="ac-who"><Avatar name={f.uploaderName} />{f.uploaderName}</span></td><td className="r ac-mute">{when(f.uploadedAt)}</td>
                    <td className="r ac-acts">
                      <button type="button" className="ac-btn dark" disabled={busy} onClick={() => void run(() => post(HEAD_REVIEW_API.approve, { docIds: [f.id] }), [[HEAD_REVIEW_API.key], ['approvals-summary']])}>通过</button>
                      <button type="button" className="ac-btn" onClick={() => nav('/approvals')}>退回</button>
                    </td>
                  </tr>
                ))}
                {custs.slice(0, 4).map((c) => (
                  <tr key={c.id}>
                    <td className="ac-ell">{c.name}</td><td><Pill tone="ink">新客户</Pill></td>
                    <td><span className="ac-who"><Avatar name={c.requesterName} />{c.requesterName}</span></td><td className="r ac-mute">{when(c.requestedAt)}</td>
                    <td className="r ac-acts">
                      <button type="button" className="ac-btn dark" disabled={busy} onClick={() => void run(() => post(`/api/approvals/customers/${c.id}/approve`, { name: null }), [['approvals-customers'], ['approvals-summary']])}>通过</button>
                      <button type="button" className="ac-btn" onClick={() => nav('/approvals')}>退回</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ),
    });
    if (d) {
      const hi = Math.max(1, ...d.people.map((p) => p.calls));
      facts.push(<>部门 {d.members} 个人里 {d.active} 个在用，近 30 天用了 {d.calls.toLocaleString()} 次</>);
      cards.push({
        key: 'people', wide: true, node: (
          <Card icon="users" title={d.name || '本部门'} sub={`${d.members} 人 · 近 30 天在用 ${d.active} 人 · 只算本部门`}>
            <table className="ac-table">
              <thead><tr><th>姓名</th><th className="r">用了几次</th><th className="r">最近</th></tr></thead>
              <tbody>
                {d.people.map((p) => (
                  <tr key={p.userId}>
                    <td><span className="ac-who"><Avatar name={p.name} />{p.name}</span></td>
                    <td className="r"><span className="ac-inbar"><i><i style={{ width: `${(p.calls / hi) * 100}%` }} /></i><span>{p.calls}</span></span></td>
                    <td className="r">{p.lastAt ? <span className="ac-mute">{when(p.lastAt)}</span> : <Pill tone="red">没用过</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ),
      });
      const total = d.modules.reduce((s, x) => s + x.n, 0);
      if (total > 0) cards.push({ key: 'dept-use', wide: false, node: <Card icon="pie" title="本部门主要用来做什么"><Bars rows={d.modules.map((x) => ({ name: x.name, n: x.n, note: `${Math.round((x.n / total) * 100)}%` }))} /></Card> });
    }
  }

  // 资料进度：最近上传的文件走到哪一步
  const docsCard = canCorpus ? (() => {
    const recent = [...docRows].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)).slice(0, 6);
    const status = (d: DocRow): [string, Tone] => d.review === 'Pending' ? ['等审核', 'dark'] : d.parseStatus === 'Failed' ? ['失败', 'red']
      : ['Queued', 'Parsing', 'Reparsing', 'Waiting'].includes(d.parseStatus) ? ['解析中', 'ink'] : d.parseStatus === 'NotParsed' ? ['未解析', 'mute'] : d.parseStatus === 'StoredOnly' ? ['只存档', 'mute'] : ['已完成', 'mute'];
    return (
      <Card icon="inbox" title="资料进度" count={pending.length + parsing.length + failed.length}
        sub={`${pending.length} 份等审核 · ${parsing.length} 份解析中 · ${failed.length} 份失败`} right={<More to="/admin/corpus">资料管理</More>}>
        {recent.length === 0 ? <Empty>还没有资料。</Empty> : (
          <table className="ac-table">
            <thead><tr><th>文件</th><th>谁传的</th><th>知识库</th><th>状态</th><th className="r">大小</th></tr></thead>
            <tbody>
              {recent.map((d) => {
                const [label, tone] = status(d);
                return (
                  <tr key={d.id}>
                    <td className="ac-ell"><span className="ac-file"><span className="ac-file-i"><Icon name="file" size={14} /></span><span>{d.title || d.fileName}</span></span></td>
                    <td><span className="ac-who"><Avatar name={d.uploaderName} />{d.uploaderName ?? '系统'}</span></td>
                    <td className="ac-mute">{d.kbName}</td><td><Pill tone={tone}>{label}</Pill></td><td className="r ac-mono">{mb(d.fileSize)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    );
  })() : null;

  // 资料管理员（没有统计权限）：资料进度 + 要处理
  if (canCorpus && !canStats) {
    if (pending.length > 0) facts.push(<>有 <B>{pending.length} 份</B>上传等你审核</>);
    if (failed.length > 0) facts.push(<><B>{failed.length} 份</B>文件解析失败</>);
    cards.push({ key: 'docs', wide: true, node: docsCard });
  }

  // 售后：没结的工单、待审定案例
  if (canTickets) {
    const all = tickets.data ?? [];
    const open = all.filter((t) => t.status !== 'Resolved' && t.status !== 'Closed');
    const late = open.filter((t) => now.getTime() - new Date(t.createdAt).getTime() > 2 * DAY);
    const sorted = [...late, ...open.filter((t) => !late.includes(t)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))];
    if (open.length > 0) facts.push(<><B>{open.length} 张</B>工单没结{late.length > 0 && <>，其中 <B>{late.length} 张</B>超过 48 小时</>}</>);
    cards.push({
      key: 'tickets', wide: true, node: (
        <Card icon="ticket" title="没结的工单" count={open.length} sub={late.length > 0 ? `${late.length} 张超过 48 小时` : undefined} right={<More to="/tickets">全部工单</More>}>
          {sorted.length === 0 ? <Empty>没有没结的工单。</Empty> : (
            <table className="ac-table">
              <thead><tr><th>单号</th><th>客户</th><th>问题</th><th>状态</th><th>处理人</th><th className="r">报修</th></tr></thead>
              <tbody>
                {sorted.slice(0, 6).map((t) => (
                  <tr key={t.id}>
                    <td className="ac-mono">{t.ticketNo}</td><td>{t.customerNo}</td><td className="ac-ell ac-mute">{t.description}</td>
                    <td>{late.includes(t) ? <Pill tone="red">超 48 小时</Pill> : <Pill tone={t.status === 'Submitted' ? 'dark' : 'mute'}>{TICKET_LABEL[t.status]}</Pill>}</td>
                    <td className="ac-mute">{t.assigneeName ?? '未分配'}</td><td className="r ac-mute">{when(t.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ),
    });
  }
  if (canCases) {
    const list = cases.data ?? [];
    if (list.length > 0) facts.push(<><B>{list.length} 条</B>故障案例等你审定</>);
    cards.push({
      key: 'cases', wide: false, node: (
        <Card icon="wrench" title="等你审定的故障案例" count={list.length} right={<More to="/review">全部</More>}>
          {list.length === 0 ? <Empty>没有等审定的案例。</Empty> : (
            <div className="ac-todo">
              {list.slice(0, 5).map((c) => (
                <div key={c.id} className="ac-todo-r">
                  <span className="ac-todo-i"><Icon name="wrench" size={15} /></span>
                  <div className="ac-todo-t"><b>{c.phenomenon}</b><span>{c.deviceModel} · {when(c.createdAt)}</span></div>
                  <button type="button" className="ac-btn" onClick={() => nav('/review')}>审定</button>
                </div>
              ))}
            </div>
          )}
        </Card>
      ),
    });
  }

  // 采购：该更新的价格
  if (canPrices) {
    const p = prices.data;
    if (p && p.staleCount > 0) facts.push(<><B>{p.staleCount} 种</B>材料的价格超过 6 个月没更新</>);
    cards.push({
      key: 'prices', wide: true, node: (
        <Card icon="ticket" title="该更新的价格" count={p?.staleCount} sub="同一种材料看最新的价；最旧的在前" right={<More to="/admin/prices">价格库</More>}>
          {!p || p.stale.length === 0 ? <Empty>{p ? '价格都在 6 个月以内。' : '读取中…'}</Empty> : (
            <table className="ac-table">
              <thead><tr><th>材料</th><th>类别</th><th>供应商</th><th className="r">价格日期</th><th className="r">多久没更新</th></tr></thead>
              <tbody>
                {p.stale.map((s, i) => (
                  <tr key={i}>
                    <td className="ac-ell">{s.name}{s.spec ? <span className="ac-mute"> {s.spec}</span> : null}</td>
                    <td className="ac-mute">{s.group ?? ''}</td><td className="ac-mute">{s.supplier ?? ''}</td>
                    <td className="r ac-mono">{s.date.slice(0, 7)}</td><td className="r"><Pill tone={s.months >= 9 ? 'red' : 'mute'}>{s.months} 个月</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ),
    });
    if (p) cards.push({
      key: 'prices-month', wide: false, node: (
        <Card icon="activity" title="这个月">
          <Rows rows={[['助手查价格', <>{p.lookupsThisMonth} 次 <span className="ac-mute">{change(p.lookupsThisMonth, p.lookupsPrevMonth) ?? ''}</span></>],
            ['上传价格表', `${p.uploadsThisMonth} 份 · ${p.itemsThisMonth.toLocaleString()} 条`], ['现行价格', `${p.items.toLocaleString()} 条`], ['供应商', `${p.suppliers} 家`]]} />
        </Card>
      ),
    });
  }

  // 没有总览的角色，零碎待办放一张「要处理」
  if (!canStats && todo.length > 0) cards.push({ key: 'todo', wide: false, node: <TodoCard items={todo} /> });

  // ── 总览（审计与统计）────────────────────────────────
  const t = daily.data?.totals;
  const q = quality.data;
  const kpis = canStats ? [
    { icon: 'activity', label: '近 5 周调用', value: t ? t.calls.toLocaleString() : '—', pill: t && change(t.calls, t.prevCalls) && <Pill>{change(t.calls, t.prevCalls)}</Pill> },
    { icon: 'users', label: '在用的人', value: t ? String(t.activeUsers) : '—', unit: t ? `/${t.totalUsers}` : '', pill: t && t.totalUsers > 0 && <Pill>使用率 {Math.round((t.activeUsers / t.totalUsers) * 100)}%</Pill> },
    { icon: 'target', label: '资料命中率', value: t?.hitRate != null ? t.hitRate.toFixed(1) : '—', unit: t?.hitRate != null ? '%' : '', pill: t?.hitRate != null && t.prevHitRate != null && <Pill>{change(t.hitRate, t.prevHitRate, '')}</Pill> },
    { icon: 'thumbDown', label: '回答没帮上', value: q ? String(q.notHelpful) : '—', unit: '条', pill: (qOpen.data?.open ?? 0) > 0 ? <Pill tone="red">待处理 {qOpen.data!.open}</Pill> : q && change(q.notHelpful, q.prevNotHelpful) && <Pill>{change(q.notHelpful, q.prevNotHelpful)}</Pill> },
  ] : [];
  // 右栏「谁在用」：各部门近 30 天，在用的人 / 部门人数、调用次数
  const deptCard = canStats && (depts.data?.rows.length ?? 0) > 0 ? (
    <Card icon="users" title="谁在用" sub="近 30 天 · 按部门" right={<More to="/admin/audit">按人看</More>}>
      <table className="ac-table">
        <thead><tr><th>部门</th><th className="r">在用 / 人数</th><th className="r">调用</th></tr></thead>
        <tbody>{depts.data!.rows.map((r) => <tr key={r.name}><td className="ac-ell">{r.name}</td><td className="r ac-mono">{r.active} / {r.members}</td><td className="r ac-mono" title={change(r.calls, r.prevCalls) ?? undefined}>{r.calls.toLocaleString()}</td></tr>)}</tbody>
      </table>
    </Card>
  ) : null;
  // 右栏「系统」：对话模型、向量、备份，名字 — 值
  const sysCard = canOps ? (
    <Card icon="settings" title="系统" right={<More to="/admin/settings">系统设置</More>}>
      <Rows rows={[
        ['对话模型', m ? <><i className={'ac-dot ' + (m.online || m.mode === 'stub' ? 'ok' : 'bad')} />{m.name || '—'}{!m.online && m.mode !== 'stub' ? ' · 不在线' : ''}</> : '—'],
        ['向量', consistency.data ? <>{consistency.data.currentModel} · <span className="ac-mono">{consistency.data.totalChunks.toLocaleString()}</span> 块{consistency.data.inconsistent > 0 ? <span className="ac-bad"> · {consistency.data.inconsistent} 块要重建</span> : ''}</> : '—'],
        ...(backup.data?.rows ?? []).map((r): [ReactNode, ReactNode] => [
          BACKUP_LABEL[r.kind] ?? r.kind,
          !r.configured ? <span className="ac-mute">没配置</span>
            : !r.last ? <span className="ac-mute">还没跑过</span>
            : <><i className={'ac-dot ' + (r.last.ok === false ? 'bad' : 'ok')} />{r.last.ok === false ? '失败' : r.last.ok ? '成功' : '进行中'} · {when(r.last.startedAt)}</>,
        ]),
      ]} />
    </Card>
  ) : null;
  const qualityCard = q ? (
    <Card icon="target" title="回答质量" sub="近 30 天">
      <Rows rows={[['回答', `${q.answers.toLocaleString()} 次`], ['点了「有帮助」', q.helpful], ['点了「没帮上」', <>{q.notHelpful} <span className="ac-mute">{change(q.notHelpful, q.prevNotHelpful) ?? ''}</span></>], ['资料里找不到答案', `${q.noResult} 个问题`]]} />
    </Card>
  ) : null;

  const alertRows = (alerts.data ?? []).filter((a) => !a.acknowledgedAt);
  const dateTitle = `${now.getMonth() + 1} 月 ${now.getDate()} 日 周${WEEKDAY[now.getDay()]}`;

  return (
    <div className="sc ac" style={{ flexGrow: 1, minHeight: 0 }}>
      <div className="ac-in">
        <header className="ac-head">
          <div className="ac-head-t">
            <h1>{dateTitle}</h1>
            {!canStats && facts.length > 0 && <p>{facts.slice(0, 3).map((f, i) => <Fragment key={i}>{f}{i < Math.min(facts.length, 3) - 1 ? '；' : '。'}</Fragment>)}</p>}
            {!canStats && facts.length === 0 && <p>今天没有要处理的事。</p>}
          </div>
          <div className="ac-head-a">
            {canUsers && <button className="ac-hbtn" onClick={() => nav('/admin/users')}><Icon name="user" size={15} />新建用户</button>}
            {canPrices && !canCorpus && <button className="ac-hbtn dark" onClick={() => nav('/admin/prices')}><Icon name="upload" size={15} />上传价格表</button>}
            {canCorpus && <button className="ac-hbtn dark" onClick={() => nav('/admin/corpus')}><Icon name="plus" size={15} />上传资料</button>}
          </div>
        </header>

        {isHead && myDept.data?.name && <div className="ac-scope"><Icon name="eye" size={14} />这一页本部门的数字只算「{myDept.data.name}」，别的部门看不到。</div>}

        {/* 告警（FR-9.3：任务失败须告警，不得仅写日志）：知悉不撤，同类型成功一次才消 */}
        {alertRows.map((a) => (
          <div key={a.runId} className="ac-alert">
            <Icon name="warn" size={15} />
            <span><b>{BACKUP_LABEL[a.kind] ?? a.kind}备份失败{a.consecutiveFailures > 1 ? `（连续 ${a.consecutiveFailures} 次）` : ''}。</b>{a.error ?? '未记录具体原因'} · {when(a.startedAt)}</span>
            <button type="button" className="ac-btn" disabled={busy} onClick={() => void run(() => post(`/api/ops/backup/${a.runId}/ack`), [['ops-alerts']])}>我已知悉</button>
          </div>
        ))}

        {canStats && (
          <>
            <KpiStrip items={kpis} />
            {/* 左：今天要处理的、资料进度、用量；右：谁在用、系统、回答质量 */}
            <div className="ac-grid">
              <div className="ac-col">
                <TodoCard items={todo} />
                {docsCard}
                <HoursCard t={today.data} />
                <div className="ac-row r2">
                  <CalendarCard days={daily.data?.days ?? []} />
                  <BubbleCard rows={daily.data?.moduleRows ?? []} />
                </div>
              </div>
              <div className="ac-col ac-rail">
                {deptCard}
                {sysCard}
                {qualityCard}
              </div>
            </div>
          </>
        )}

        {cards.length > 0 && (
          <div className="ac-grid">
            <div className="ac-col">{cards.filter((c) => c.wide).map((c) => <Fragment key={c.key}>{c.node}</Fragment>)}</div>
            {cards.some((c) => !c.wide) && <div className="ac-col ac-rail">{cards.filter((c) => !c.wide).map((c) => <Fragment key={c.key}>{c.node}</Fragment>)}</div>}
          </div>
        )}
        {!canStats && cards.length === 0 && <Empty>你的账号还没有后台里能看的内容。</Empty>}
      </div>
    </div>
  );
}
