// 对照原文（设计稿「回答怎么展示」D）：回答一段一段排在左边，右边对着它引用的那句原文（标黄的是和这段话最相关的句子）。
// 平时按「结论先行」看；要核对、给客户出正式答复时，点「对照原文」切过来。没标出处的那段右边写「这段没有引用资料」。
import type { EvidenceCard } from '../../lib/types';
import { Prose, splitConclusion } from '../../components/Prose';
import { FileGlyph } from '../../components/FileTypeIcon';

const CITE = /\[(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\]/g;

/** 一段话里引用了哪些编号。 */
function citesOf(s: string): number[] {
  const out: number[] = [];
  for (const m of s.matchAll(CITE))
    for (const n of m[1].split(/[,，、\s]+/).filter(Boolean).map(Number)) if (!out.includes(n)) out.push(n);
  return out;
}

/** 回答拆成一段一段：空行分段；列表、多行的块按行拆（每一行对一条出处）；表格、代码块整块。 */
function pieces(md: string): string[] {
  const out: string[] = [];
  for (const block of md.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
    if (block.startsWith('|') || block.startsWith('```') || block.startsWith('$$') || block.startsWith('>')) { out.push(block); continue; }
    const lines = block.split('\n');
    if (lines.length > 1 && lines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l) || l.trim() === '')) out.push(...lines.filter((l) => l.trim()));
    else out.push(block);
  }
  return out;
}

/** 原文里和回答最相关的那句（高亮的第一段；没有就取开头一段）。 */
function quoteOf(c: EvidenceCard): string {
  const h = c.highlights[0];
  const q = h ? c.text.slice(h.start, h.start + h.length) : c.text.slice(0, 120);
  return q.length > 160 ? q.slice(0, 160) + '…' : q;
}

export function CompareView({ text, cards, onCite }: { text: string; cards: EvidenceCard[]; onCite?: (n: number) => void }) {
  const { concl, rest } = splitConclusion(text);
  const rows = [...(concl ? [`**结论：** ${concl}`] : []), ...pieces(rest)];
  return (
    <div className="cmp">
      <div className="cmp-h"><span>回答</span><span>对应的原文</span></div>
      {rows.map((row, i) => {
        const nums = citesOf(row);
        const hits = nums.map((n) => cards.find((c) => c.n === n)).filter((c): c is EvidenceCard => !!c);
        return (
          <div key={i} className="cmp-r">
            <Prose text={row} onCite={onCite} />
            <div className="cmp-src">
              {hits.length === 0 ? <span className="cmp-none">{nums.length > 0 ? '引用的资料这里没有' : '这段没有引用资料'}</span>
                : hits.slice(0, 2).map((c) => (
                  <button key={c.n} type="button" className="cmp-q" onClick={() => onCite?.(c.n)} title="看这段原文">
                    <span className="cmp-q-h">
                      <span className="refs-n">{c.n}</span>
                      {c.kind === 'doc' || c.kind === 'attachment' ? <FileGlyph name={c.fileName ?? c.title} size={14} /> : null}
                      <span className="cmp-q-t">{c.fileName ?? c.title}</span>
                      {c.pageNo != null && <span className="m">p.{c.pageNo}</span>}
                    </span>
                    <mark>{quoteOf(c)}</mark>
                  </button>
                ))}
              {hits.length > 2 && <span className="cmp-none">另有 {hits.length - 2} 条</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
