// 对话右侧「这次用到的」：最上面是「条件」——你话里说的（后台摘出来、对过原话）、计算书里用的参数、你在确认卡上定的、按常见做法定的假设；
// 下面是整段对话里回答引用过的资料，按文件归在一起（公司资料、标准规范、项目、价格、网页），每份写用到了哪几页。点一下就打开那条回答的参考资料、跳到那段原文。首页没有这一栏，只在对话里出现；可以收起，收没收记在这台电脑上。
import { useMemo } from 'react';
import type { EvidenceCard, LitTaskRow } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { FileGlyph } from '../../components/FileTypeIcon';

export interface UsedSource { msgId: string; cards: EvidenceCard[] }
/** 一条条件：名称、取值；kind 说它从哪来（计算书的参数 / 你确认的 / 按常见做法定的假设）。 */
export interface UsedCond { label: string; value: string; kind: 'said' | 'param' | 'answer' | 'assume'; note?: string }
const COND_TAG: Record<UsedCond['kind'], string> = { said: '你说的', param: '计算用', answer: '你定的', assume: '假设' };

interface Row { key: string; title: string; ext: string; pages: number[]; count: number; msgId: string; n: number }
type Sec = 'doc' | 'std' | 'proj' | 'price' | 'mcp' | 'web';
const SEC_LABEL: Record<Sec, string> = { doc: '公司资料', std: '标准规范', proj: '项目', price: '价格库', mcp: '外部系统（MCP）', web: '网上查到的' };

function secOf(c: EvidenceCard): Sec {
  if (c.kind === 'ledger') return 'proj';
  if (c.kind === 'price') return 'price';
  if (c.kind === 'web') return 'web';
  if (c.kind === 'mcp') return 'mcp';
  if (c.kind === 'doc' && c.docCategory === '标准规范') return 'std';
  return 'doc';
}

function keyOf(c: EvidenceCard): string {
  if (c.kind === 'doc') return `d:${c.docId}`;
  if (c.kind === 'ledger') return `l:${c.projectNo ?? c.title}`;
  if (c.kind === 'web') return `w:${c.url}`;
  if (c.kind === 'price') return `p:${c.title.split(' · ')[0]}`;
  if (c.kind === 'mcp') return `m:${c.title}`;
  return `a:${c.fileName ?? c.title}`;
}

function hostOf(url: string | null | undefined): string {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
}

export function UsedPanel({ sources, conds, lit, onOpen, onClose }: {
  sources: UsedSource[];
  conds: UsedCond[];
  /** 这条对话里开过的文献任务（后台跑的） */
  lit: LitTaskRow[];
  /** 打开某条回答的参考资料，跳到第 n 段 */
  onOpen: (msgId: string, n: number) => void;
  onClose: () => void;
}) {
  const secs = useMemo(() => {
    const by = new Map<Sec, Map<string, Row>>();
    for (const s of sources) {
      for (const c of s.cards) {
        const sec = secOf(c);
        let m = by.get(sec);
        if (!m) { m = new Map(); by.set(sec, m); }
        const k = keyOf(c);
        let r = m.get(k);
        if (!r) {
          const title = c.kind === 'price' ? c.title.split(' · ')[0] : c.kind === 'web' ? (c.title || hostOf(c.url)) : c.title;
          const ext = c.kind === 'web' ? 'web' : c.fileName ?? '';
          r = { key: k, title, ext, pages: [], count: 0, msgId: s.msgId, n: c.n };
          m.set(k, r);
        }
        r.count++;
        if (c.pageNo != null && !r.pages.includes(c.pageNo)) r.pages.push(c.pageNo);
        // 点开时去最近那条回答
        r.msgId = s.msgId; r.n = c.n;
      }
    }
    return (['doc', 'std', 'proj', 'price', 'mcp', 'web'] as Sec[])
      .filter((k) => by.has(k))
      .map((k) => ({ k, rows: [...by.get(k)!.values()] }));
  }, [sources]);

  return (
    <aside className="used" aria-label="这次用到的">
      <div className="used-hd">
        <b>这次用到的</b>
        <small>随对话更新</small>
        <button type="button" className="used-x" title="收起右边" aria-label="收起右边" onClick={onClose}><Icon name="panelR" size={16} /></button>
      </div>
      <div className="used-body sc">
        {lit.length > 0 && (
          <section>
            <div className="used-sec">文献任务<span>{lit.length}</span></div>
            {lit.map((t) => (
              <div key={t.id} className={'used-lit ' + t.status.toLowerCase()}>
                <b>{t.title}</b>
                <small>{LIT_STATUS(t)}</small>
              </div>
            ))}
          </section>
        )}
        <section>
          <div className="used-sec">条件{conds.length > 0 && <span>{conds.length}</span>}</div>
          {conds.length === 0 && <div className="used-empty">你话里给的参数、计算用的参数、你确认过的、按常见做法定的假设会列在这里。</div>}
          {conds.map((c, i) => (
            <div key={i} className={'used-cond ' + c.kind} title={c.note ? `${c.label}：${c.value}（${c.note}）` : `${c.label}：${c.value}`}>
              {c.kind === 'assume'
                ? <span className="used-cond-a">{c.value}</span>
                : <><span className="used-cond-k">{c.label}</span><b className="used-cond-v">{c.value}</b></>}
              <em>{COND_TAG[c.kind]}</em>
            </div>
          ))}
        </section>
        {secs.length === 0 && <div className="used-empty" style={{ marginTop: 10 }}>回答引用的资料会列在这里，带页码。点一下跳到原文。</div>}
        {secs.map(({ k, rows }) => (
          <section key={k}>
            <div className="used-sec">{SEC_LABEL[k]}<span>{rows.length}</span></div>
            {rows.map((r) => (
              <button key={r.key} type="button" className="used-row" title={r.title} onClick={() => onOpen(r.msgId, r.n)}>
                {k === 'proj' ? <span className="used-ic"><Icon name="box" size={14} /></span>
                  : k === 'price' ? <span className="used-ic"><Icon name="ticket" size={14} /></span>
                  : <FileGlyph name={r.ext || r.title} size={20} />}
                <span className="used-n">{r.title}</span>
                <span className="used-p">
                  {r.pages.length > 0
                    ? 'p.' + [...r.pages].sort((a, b) => a - b).slice(0, 3).join(',') + (r.pages.length > 3 ? '…' : '')
                    : `${r.count} 段`}
                </span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}

/** 右侧列表里一个文献任务的一句话状态。 */
function LIT_STATUS(t: LitTaskRow): string {
  const p = t.progress;
  switch (t.status) {
    case 'Queued': return '排着，前面的做完就开始';
    case 'Running': return p.stage === 'read' ? `读全文 ${p.read} / ${Math.max(p.downloaded, p.read)}` : p.stage === 'download' ? `下全文 ${p.downloaded} / ${p.fullWanted}`
      : p.stage === 'screen' ? `筛选 · 检索到 ${p.found} 篇` : p.stage === 'organize' ? '整理对比表和报告' : `检索 · ${p.found} 篇`;
    case 'Stopping': return '在停：先整理已读的';
    case 'Done': return `做完了 · 读全文 ${p.read} 篇`;
    default: return `没做成${t.error ? '：' + t.error : ''}`;
  }
}
