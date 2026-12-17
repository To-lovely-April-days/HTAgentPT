// 每条回答下面的一排小按钮：鼠标移到回答上才出来（最后一条一直显示）。
// 复制、重新回答、朗读、有帮助 / 没帮上（没帮上选一下哪里不对，进后台「回答质量」）、深度再答、导出（Word / PDF / PPT / Excel），最后是什么时候答的。
import { useEffect, useRef, useState } from 'react';
import { ApiError, post, postDownload } from '../../lib/api';
import { Icon } from '../../components/Icons';
import { FEEDBACK_REASONS } from './feedbackReasons';
import type { EvidenceCard } from '../../lib/types';
import { tablesOf } from './ToolCards';

// ── 朗读：浏览器自带的语音，一次只读一条；长文按句子切成小段排队读（太长的一段有的浏览器会读到一半停） ──
let speakingId: string | null = null;
const speakListeners = new Set<() => void>();
const notify = () => speakListeners.forEach((f) => f());

function plain(md: string) {
  return md
    .replace(/```[\s\S]*?```/g, '（代码略）')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+(?:[,，]\s*\d+)*\]/g, '')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, '')
    .replace(/\|/g, '，')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>#~]/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function speak(id: string, text: string) {
  const synth = window.speechSynthesis;
  synth.cancel();
  if (speakingId === id) { speakingId = null; notify(); return; }
  const parts = plain(text).split(/(?<=[。！？；!?;\n])/).reduce<string[]>((acc, s) => {
    const t = s.trim();
    if (!t) return acc;
    if (acc.length && (acc[acc.length - 1] + t).length < 160) acc[acc.length - 1] += t; else acc.push(t);
    return acc;
  }, []);
  if (parts.length === 0) return;
  speakingId = id;
  notify();
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    u.lang = /[一-鿿]/.test(p) ? 'zh-CN' : 'en-US';
    u.rate = 1.05;
    if (i === parts.length - 1) u.onend = () => { if (speakingId === id) { speakingId = null; notify(); } };
    u.onerror = () => { if (speakingId === id) { speakingId = null; notify(); } };
    synth.speak(u);
  });
}

function useSpeaking(id: string) {
  const [on, setOn] = useState(speakingId === id);
  useEffect(() => {
    const f = () => setOn(speakingId === id);
    speakListeners.add(f);
    return () => {
      speakListeners.delete(f);
      if (speakingId === id) { window.speechSynthesis?.cancel(); speakingId = null; notify(); }
    };
  }, [id]);
  return on;
}

// ── 什么时候答的 ──
function ago(at: Date, now: number) {
  const s = Math.max(0, (now - at.getTime()) / 1000);
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)}分钟前`;
  const d = new Date(now);
  if (at.toDateString() === d.toDateString()) return hm;
  d.setDate(d.getDate() - 1);
  if (at.toDateString() === d.toDateString()) return `昨天 ${hm}`;
  return at.getFullYear() === new Date(now).getFullYear() ? `${at.getMonth() + 1}月${at.getDate()}日 ${hm}` : `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日`;
}

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export function MsgActions({ id, text, title, sources, messageId, helpful: initHelpful, reason: initReason, at, keep, onRetry, onDeep }: {
  id: string; text: string; title: string;
  /** 导出时附在最后的参考资料 */
  sources: EvidenceCard[];
  messageId?: string; helpful?: boolean | null; reason?: string | null;
  /** 什么时候答的（ISO）；刚答完、还没存下的用第一次显示的时间 */
  at?: string;
  /** 最后一条回答：这排按钮一直显示 */
  keep: boolean;
  onRetry?: () => void; onDeep?: () => void;
}) {
  const seen = useRef(new Date());
  const when = at ? new Date(at) : seen.current;
  const now = useNow(30_000);
  const speaking = useSpeaking(id);
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [helpful, setHelpful] = useState<boolean | null>(initHelpful ?? null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>(initReason ?? 'no_docs');
  const [comment, setComment] = useState('');
  const [notifyMe, setNotifyMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { setMsg('复制失败，请手动选中复制'); }
  };
  const send = async (h: boolean) => {
    if (!messageId) return;
    setBusy(true); setMsg(null);
    try {
      await post(`/api/qa-sessions/messages/${messageId}/feedback`,
        h ? { helpful: true } : { helpful: false, reason, comment: comment.trim() || null, notify: notifyMe });
      setHelpful(h); setOpen(false);
      setMsg(h ? '谢谢' : '已记下，管理员会看');
      setTimeout(() => setMsg(null), 2500);
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '没记上，稍后再试');
    } finally { setBusy(false); }
  };

  const srcLines = sources.map((c) => `[${c.n}] ${c.title}${c.pageNo != null ? ` 第 ${c.pageNo} 页` : ''}${c.url ? ` ${c.url}` : ''}`);
  const tables = tablesOf(text);
  const exp = async (kind: 'docx' | 'pdf' | 'pptx' | 'xlsx') => {
    setMenu(false);
    setMsg(kind === 'pdf' ? '正在生成 PDF…' : null);
    try {
      if (kind === 'docx' || kind === 'pdf') await postDownload(`/api/export/${kind}`, { title, markdown: text, sources: srcLines }, `${title}.${kind}`);
      else if (kind === 'pptx') { const { buildPpt } = await import('./pptExport'); await buildPpt(title, text, srcLines); }
      else {
        const XLSX = await import('xlsx');
        const wb = XLSX.utils.book_new();
        tables.forEach((t, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(t), `表${i + 1}`));
        if (srcLines.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['参考资料'], ...srcLines.map((s) => [s])]), '参考资料');
        XLSX.writeFile(wb, `${title}.xlsx`);
      }
      setMsg(null);
    } catch (e) { setMsg(e instanceof ApiError ? e.message : '导出失败'); }
  };

  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const B = ({ icon, tip, on, onClick, disabled, size = 16 }: { icon: string; tip: string; on?: boolean; onClick: () => void; disabled?: boolean; size?: number }) => (
    <button type="button" className={'ma-b' + (on ? ' on' : '')} title={tip} aria-label={tip} aria-pressed={on} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={size} stroke={1.8} />
    </button>
  );

  return (
    <div className={'ma' + (keep || menu || open || msg ? ' keep' : '')}>
      <div className="ma-row">
        {text && <B icon={copied ? 'check' : 'copy'} tip={copied ? '已复制' : '复制'} onClick={() => void copy()} />}
        {onRetry && <B icon="refresh" tip="重新回答（同一个问题再问一遍）" onClick={onRetry} />}
        {text && canSpeak && <B icon={speaking ? 'stop' : 'volume'} size={speaking ? 12 : 16} tip={speaking ? '停止朗读' : '朗读'} on={speaking} onClick={() => speak(id, text)} />}
        {messageId && <>
          <B icon="thumbUp" tip="有帮助" on={helpful === true} disabled={busy} onClick={() => void send(true)} />
          <B icon="thumbDown" tip="没帮上（选一下哪里不对，管理员会看）" on={helpful === false || open} disabled={busy} onClick={() => setOpen(!open)} />
        </>}
        {onDeep && <B icon="layers" tip="深度再答：同一个问题，多想、多查几轮再答一遍" onClick={onDeep} />}
        {text && (
          <div className="ma-menu" ref={menuRef}>
            <B icon="download" tip="导出成 Word、PDF、PPT 或 Excel" on={menu} onClick={() => setMenu(!menu)} />
            {menu && (
              <div className="ma-pop" role="menu">
                <button type="button" role="menuitem" onClick={() => void exp('docx')}>导出 Word</button>
                <button type="button" role="menuitem" onClick={() => void exp('pdf')}>导出 PDF</button>
                <button type="button" role="menuitem" onClick={() => void exp('pptx')}>导出 PPT</button>
                {tables.length > 0 && <button type="button" role="menuitem" onClick={() => void exp('xlsx')}>导出 Excel（{tables.length} 个表）</button>}
              </div>
            )}
          </div>
        )}
        <span className="ma-time" title={when.toLocaleString('zh-CN', { hour12: false })}>{ago(when, now)}</span>
        {msg && <span className="ma-msg">{msg.endsWith('…') && <span className="comet" style={{ width: 10, height: 10 }} aria-hidden="true" />}{msg}</span>}
      </div>
      {open && (
        <div className="fb-panel" role="group" aria-label="哪里不对">
          <b>哪里不对？</b>
          <div className="fb-chips">
            {FEEDBACK_REASONS.map((r) => (
              <button key={r.code} type="button" className={'fb-chip' + (reason === r.code ? ' on' : '')}
                aria-pressed={reason === r.code} onClick={() => setReason(r.code)}>{r.label}</button>
            ))}
          </div>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} rows={2}
            placeholder="正确答案是什么、应该在哪份资料里（可不填）" />
          <div className="fb-foot">
            <label className="fb-check">
              <input type="checkbox" checked={notifyMe} onChange={(e) => setNotifyMe(e.target.checked)} />
              <Icon name={notifyMe ? 'boxOn' : 'boxOff'} size={15} />处理完告诉我
            </label>
            <button type="button" className="fb-cancel" onClick={() => setOpen(false)}>取消</button>
            <button type="button" className="fb-send" disabled={busy} onClick={() => void send(false)}>{busy ? '正在发…' : '发送'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
