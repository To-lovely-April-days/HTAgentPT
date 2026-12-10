// 对话右侧「这次用到的」：整段对话里回答引用过的资料，按文件归在一起（公司资料、标准规范、项目、价格、网页），
// 每份写用到了哪几页。点一下就打开那条回答的参考资料、跳到那段原文。首页没有这一栏，只在对话里出现；可以收起，收没收记在这台电脑上。
import { useMemo } from 'react';
import type { EvidenceCard } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { FileGlyph } from '../../components/FileTypeIcon';

export interface UsedSource { msgId: string; cards: EvidenceCard[] }

interface Row { key: string; title: string; ext: string; pages: number[]; count: number; msgId: string; n: number }
type Sec = 'doc' | 'std' | 'proj' | 'price' | 'web';
const SEC_LABEL: Record<Sec, string> = { doc: '公司资料', std: '标准规范', proj: '项目', price: '价格库', web: '网上查到的' };

function secOf(c: EvidenceCard): Sec {
  if (c.kind === 'ledger') return 'proj';
  if (c.kind === 'price') return 'price';
  if (c.kind === 'web') return 'web';
  if (c.kind === 'doc' && c.docCategory === '标准规范') return 'std';
  return 'doc';
}

function keyOf(c: EvidenceCard): string {
  if (c.kind === 'doc') return `d:${c.docId}`;
  if (c.kind === 'ledger') return `l:${c.projectNo ?? c.title}`;
  if (c.kind === 'web') return `w:${c.url}`;
  if (c.kind === 'price') return `p:${c.title.split(' · ')[0]}`;
  return `a:${c.fileName ?? c.title}`;
}

function hostOf(url: string | null | undefined): string {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
}

export function UsedPanel({ sources, onOpen, onClose }: {
  sources: UsedSource[];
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
    return (['doc', 'std', 'proj', 'price', 'web'] as Sec[])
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
        {secs.length === 0 && <div className="used-empty">回答引用的资料会列在这里，带页码。点一下跳到原文。</div>}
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
