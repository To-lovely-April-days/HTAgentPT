// 回答里的执行计划（设计稿「执行计划卡 · 四个方案」A 安静清单）：每一步前面一个记号——做完是灰勾，正在做的是唯一的靛蓝圆，
// 没做的灰圈、暂缓的虚线圈；进行中头部下面一条 2 px 细进度线；正在做的那一步展开它调过的工具；最下面一行说正在干什么、这一下用了多久。
// 有没做的步骤时，底部说明为什么停、还差什么。答完收成一行（几步 · 用时 · 调用几次），点开还能看。
// 每一步调的工具是它的子节点，默认收着：正在做的那一步只露最新的一次调用，别的点「N 次调用」才展开。
// 过程里查到的资料（查文献、国家目录、读网页……的卡片）挂在带出它的那次调用下面，点「看结果」才打开——不一张张堆在回答里。
// 简单问题没有计划，照旧显示「查资料」记录（StepsCard）。
import { Fragment, useEffect, useState } from 'react';
import type { AssistantStep, PlanState, ToolArtifact } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { Btn, Tag } from '../../components/Kit';
import { ProcessCard, processSummary } from './ToolCards';

// 列计划、思考、翻看技能不挂在步骤下面给用户看
const QUIET = new Set(['plan', 'think', 'use_skill']);

/** 每秒走一下的「现在」（只在进行中走）。 */
function useNow(on: boolean) {
  const [now, set] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** 时长：00:37、03:41；满一小时写 1:40:56。 */
const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const mmss = `${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mmss}` : mmss;
};
const since = (now: number, iso: string | null | undefined, end?: string | null) => (iso ? ((end ? Date.parse(end) : now) - Date.parse(iso)) / 1000 : 0);

type Status = PlanState['items'][number]['status'];

/** 步骤前面的记号：做完是灰勾（不带底），正在做的靛蓝实心圆，还没做的灰圈，没做的虚线圈。 */
function Mark({ s, n }: { s: Status; n: number }) {
  if (s === 'done') return <span className="pl-mk done" role="img" aria-label="做完"><Icon name="check" size={14} stroke={2.4} /></span>;
  const label = s === 'now' ? '正在做' : s === 'skip' ? '没做' : '还没做';
  return <span className={'pl-mk ' + s} role="img" aria-label={label}>{n}</span>;
}

export function PlanCard({ plan, steps, streaming, seconds, tokens, cards = [] }: {
  plan: PlanState; steps: AssistantStep[]; streaming: boolean; seconds?: number | null; tokens?: number | null;
  /** 过程里查到的资料（查文献、国家目录、读网页……）：按 step 挂在那次调用下面 */
  cards?: ToolArtifact[];
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [peek, setPeek] = useState<Record<number, boolean>>({});
  // 哪几次调用的结果卡片点开了；对不上调用的那几张（老对话、计划之外查的）是不是展开了
  const [seen, setSeen] = useState<Record<string, boolean>>({});
  const [loose, setLoose] = useState(false);
  const live = streaming && !plan.finished;
  const now = useNow(live);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const done = plan.items.filter((i) => i.status === 'done').length;
  const skipped = plan.items.filter((i) => i.status === 'skip');
  const total = seconds ?? since(now, plan.started);
  const calls = steps.filter((s) => !QUIET.has(s.tool) && s.tool !== 'retry').length;
  const expanded = open ?? live;
  const running = [...steps].reverse().find((s) => s.status === 'running' && !QUIET.has(s.tool));
  // 当前这个工具从什么时候开始（网页这边记，给最下面一行计时）
  const rid = running?.id ?? null;
  const [mark, setMark] = useState<{ id: string | null; at: number }>({ id: rid, at: now });
  if (mark.id !== rid) setMark({ id: rid, at: now });
  const lastReason = plan.reasons.length > 0 ? plan.reasons[plan.reasons.length - 1] : null;
  const allDone = done === plan.items.length;
  // 做完以后头部那一行：几步做完 · 调了几次工具 · 计划改了几次
  const summary = [
    allDone ? `${plan.items.length} 步做完` : `做完 ${done} / ${plan.items.length} 步`,
    skipped.length > 0 ? `暂缓 ${skipped.length} 步` : '',
    calls > 0 ? `调用工具 ${calls} 次` : '',
    plan.revisions > 0 ? `计划调整 ${plan.revisions} 次` : '',
  ].filter(Boolean).join(' · ');
  const nowAt = plan.items.findIndex((i) => i.status === 'now');
  // 卡片挂到带出它的那次调用下面；那次调用不在哪一步里的（老对话没记、列计划之前查的），归到最下面一行
  const listed = new Set(plan.items.flatMap((i) => i.steps).filter((id) => { const s = byId.get(id); return !!s && !QUIET.has(s.tool); }));
  const cardsOf = new Map<string, ToolArtifact[]>();
  const rest: ToolArtifact[] = [];
  for (const c of cards) {
    if (c.step && listed.has(c.step)) cardsOf.set(c.step, [...(cardsOf.get(c.step) ?? []), c]);
    else rest.push(c);
  }

  if (!expanded) {
    return (
      <button type="button" className="pl-one" aria-expanded={false} onClick={() => setOpen(true)}>
        <Icon name="checks" size={15} className="pl-ic" />
        <b>执行计划</b>
        <span className="hint tn">{summary}</span>
        {!allDone && <Tag kind="warn">{skipped.length > 0 ? '有步骤暂缓' : '没做完'}</Tag>}
        <span className="m pl-clock">{clock(total)}{tokens ? ` · ${tokens.toLocaleString()} 个 token` : ''}</span>
        <span className="pl-r">展开<Icon name="down" size={12} /></span>
      </button>
    );
  }

  return (
    <section className="pl" aria-label="执行计划">
      <div className={'pl-hd' + (live ? ' live' : '')}>
        {live ? <span className="comet sm pl-ic" aria-hidden="true" /> : <Icon name="checks" size={15} className="pl-ic" />}
        <b>执行计划</b>
        <span className="hint tn">
          {live
            ? [nowAt >= 0 ? `第 ${nowAt + 1} 步 / 共 ${plan.items.length} 步` : `做完 ${done} / ${plan.items.length} 步`, plan.revisions > 0 ? `计划调整 ${plan.revisions} 次` : ''].filter(Boolean).join(' · ')
            : summary}
        </span>
        {!live && !allDone && <span className="pl-state"><Tag kind="warn">{skipped.length > 0 ? '有步骤暂缓' : '没做完'}</Tag></span>}
        <span className="m pl-clock">{clock(total)}{tokens ? ` · ${tokens.toLocaleString()} 个 token` : ''}</span>
        {!live && <Btn kind="text" iconRight="chevUp" onClick={() => setOpen(false)}>收起</Btn>}
      </div>
      {live && <div className="pl-track" aria-hidden="true"><i style={{ width: `${(done / Math.max(1, plan.items.length)) * 100}%` }} /></div>}
      {lastReason && live && <div className="pl-note">调整了计划：{lastReason}</div>}
      <ol className="pl-list">
        {plan.items.map((it, i) => {
          const sub = it.steps.map((id) => byId.get(id)).filter((s): s is AssistantStep => !!s && !QUIET.has(s.tool));
          // 默认收着：正在做的那一步只露最新的一次调用；点「N 次调用」看全部
          const show = peek[i] ?? false;
          const rows = show ? sub : it.status === 'now' ? sub.slice(-1) : [];
          const secs = it.started ? since(now, it.started, it.ended) : 0;
          return (
            <li key={i} className={'pl-it ' + it.status}>
              <Mark s={it.status} n={i + 1} />
              <div className="pl-body">
                <span className="pl-t">{it.title}</span>
                {it.note && <span className="pl-sub-note">{it.status === 'skip' ? '暂缓：' : ''}{it.note}</span>}
                {rows.length > 0 && (
                  <div className="pl-calls">
                    {rows.map((s) => {
                      const got = cardsOf.get(s.id);
                      return (
                        <Fragment key={s.id}>
                          <div className={s.status === 'error' ? 'err' : undefined}>
                            <span className="k">{s.label}</span>
                            <span className="v">{s.detail || '—'}</span>
                            <span className={'r tn' + (got ? ' has' : '')}>
                              <span>{s.status === 'running' ? (live ? '进行中…' : '没做完') : s.result ?? ''}</span>
                              {got && <Btn kind="text" className="pl-see" aria-expanded={!!seen[s.id]} iconRight={seen[s.id] ? 'chevUp' : 'down'} onClick={() => setSeen({ ...seen, [s.id]: !seen[s.id] })}>{seen[s.id] ? '收起' : '看结果'}</Btn>}
                            </span>
                          </div>
                          {got && seen[s.id] && <div className="pl-card">{got.map((c, k) => <ProcessCard key={k} a={c} />)}</div>}
                        </Fragment>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="pl-meta">
                {sub.length > 0 && (
                  <button type="button" className="pl-n" aria-expanded={show} onClick={() => setPeek({ ...peek, [i]: !show })}>
                    {sub.length} 次调用<Icon name={show ? 'chevUp' : 'down'} size={12} />
                  </button>
                )}
                <span className="tn">{(it.status === 'done' || it.status === 'now') && secs >= 0.5 ? clock(secs) : ''}</span>
              </div>
            </li>
          );
        })}
      </ol>
      {rest.length > 0 && (
        <div className="pl-rest">
          <div className="pl-rest-hd">
            <Icon name="book" size={14} className="pl-ic" />
            <span>查到的资料</span>
            <span className="hint tn">{processSummary(rest)}</span>
            <Btn kind="text" aria-expanded={loose} iconRight={loose ? 'chevUp' : 'down'} onClick={() => setLoose(!loose)}>{loose ? '收起' : '展开'}</Btn>
          </div>
          {loose && <div className="pl-card">{rest.map((c, k) => <ProcessCard key={k} a={c} />)}</div>}
        </div>
      )}
      {live && (
        <div className="pl-live">
          <span className="comet sm" aria-hidden="true" />
          <span>{running ? `正在${running.label}${running.detail ? ' · ' + running.detail : ''}` : '正在想下一步'}</span>
          {running && <span className="pl-tm tn">{clock((now - mark.at) / 1000)}</span>}
        </div>
      )}
      {!live && skipped.length > 0 && (
        <div className="pl-pause">
          <Icon name="clock" size={16} />
          <div>
            <b>{skipped.length === plan.items.length - done ? `后面 ${skipped.length} 步没做` : `有 ${skipped.length} 步没做`}</b>
            <span>{skipped[0].note ? `原因：${skipped[0].note}` : '缺的信息补上后，说「接着做」就从这里继续。'}</span>
          </div>
        </div>
      )}
    </section>
  );
}
