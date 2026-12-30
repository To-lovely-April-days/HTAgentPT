// 普通对话里「交给电脑助手」的那一段：助手要在这台电脑上办事（发微信、开软件……）时，
// 先在输入框上面弹一条「允许吗」；点了允许，把要用的文件存到「下载」文件夹、主窗口收成小窗口，
// 电脑助手一步一步做（和小窗口那一页是同一套：发送、删除这类照旧再问，按 Esc、动鼠标就停），做完窗口回来，回答接着写。
// 服务器随回答的那条流发 pc_allow / pc_start / pc_need / pc_step / pc_end，这里接。
import { useCallback, useEffect, useRef, useState } from 'react';
import { post } from '../../lib/api';
import { Icon } from '../../components/Icons';
import { doNeed, pcReady, saveToDownloads, seen, sendReply, tryLocal, type Prompt, type StepRow } from '../../lib/pc';
import '../../styles/pc.css';

export type PcAllow = { id: string; text: string; files: string[] };
export type PcRun = { task: string; steps: StepRow[]; prompt: Prompt | null };

const STATE_ICON: Record<StepRow['state'], string> = { doing: 'cursor', done: 'check', skipped: 'x', failed: 'warn' };
const STATE_NOTE: Record<StepRow['state'], string> = { doing: '', done: '', skipped: '没有做', failed: '没做成' };

/** abort：结果送不回服务器时停掉整条回答。 */
export function usePcHandoff(abort: () => void) {
  const [allow, setAllow] = useState<PcAllow | null>(null);
  const [run, setRun] = useState<PcRun | null>(null);
  const [answer, setAnswer] = useState('');
  const active = useRef(false);       // 主窗口现在是不是收着
  const ready = useRef(false);
  useEffect(() => { void pcReady().then((v) => { ready.current = v; }); }, []);

  /** 窗口还原、状态清掉（做完、回答中断、用户关了小窗口都走这里）。 */
  const restore = useCallback(() => {
    setAllow(null);
    setRun(null);
    if (!active.current) return;
    active.current = false;
    void tryLocal('working', { on: false }).then(() => tryLocal('compact', { on: false }));
  }, []);

  /** 接服务器发来的一件事。 */
  const handle = useCallback(async (kind: string, p: Record<string, unknown>, signal?: AbortSignal) => {
    const id = String(p.id ?? '');
    const back = async (body: Record<string, unknown>) => { if (!(await sendReply(body, signal))) abort(); };
    if (kind === 'pc_allow') {
      seen(id);
      setAllow({ id, text: String(p.text ?? ''), files: Array.isArray(p.files) ? (p.files as unknown[]).map(String) : [] });
    } else if (kind === 'pc_start') {
      seen(id);
      setAllow(null);
      const files = Array.isArray(p.files) ? (p.files as { name: string; url?: string | null; text?: string | null }[]) : [];
      try { for (const f of files) await saveToDownloads(f); }
      catch { await back({ id, ok: false, error: '文件没能存到这台电脑上' }); return; }
      if (files.length > 0) await new Promise((r) => setTimeout(r, 800));        // 等文件落到「下载」文件夹里
      setRun({ task: String(p.task ?? ''), steps: [], prompt: null });
      active.current = true;
      await tryLocal('compact', { on: true });
      await tryLocal('working', { on: true });
      await back({ id, ok: true });
    } else if (kind === 'pc_need') {
      const op = String(p.op ?? '');
      seen(id);
      if (op === 'shot' || op === 'act') { if (!(await doNeed(op, id, p, signal))) abort(); }
      else if (op === 'confirm' || op === 'ask') {
        setAnswer('');
        setRun((r) => (r ? { ...r, prompt: { id, kind: op, text: String(p.text ?? '') } } : r));
      }
    } else if (kind === 'pc_step') {
      const row: StepRow = { n: Number(p.n), say: String(p.say ?? ''), state: (p.state as StepRow['state']) ?? 'doing' };
      setRun((r) => (r ? { ...r, steps: r.steps.some((s) => s.n === row.n) ? r.steps.map((s) => (s.n === row.n ? row : s)) : [...r.steps, row] } : r));
    } else if (kind === 'pc_end') {
      restore();
    }
  }, [abort, restore]);

  /** 用户点了允许 / 不允许。 */
  const answerAllow = useCallback(async (ok: boolean) => {
    const a = allow;
    if (!a) return;
    setAllow(null);
    if (!(await sendReply({ id: a.id, ok }))) abort();
  }, [allow, abort]);

  /** 操作中途的确认（发送、删除这类）或回答一句话。 */
  const reply = useCallback(async (ok: boolean) => {
    const pr = run?.prompt;
    if (!pr) return;
    setRun((r) => (r ? { ...r, prompt: null } : r));
    await tryLocal('resync', {});      // 鼠标是用户自己挪的，不算抢
    if (!(await sendReply(pr.kind === 'confirm' ? { id: pr.id, ok } : { id: pr.id, ok: true, text: answer.trim() }))) abort();
  }, [run, answer, abort]);

  /** 只停电脑上的这一段，回答接着写完。 */
  const stop = useCallback(() => { void post('/api/pc/stop', {}).catch(() => {}); }, []);

  // 桌面端发来的信号：操作时按了 Esc → 停下；小窗口上点了关闭 → 停下（窗口桌面端已经还原了）
  useEffect(() => {
    const onStop = () => { if (active.current) stop(); };
    window.addEventListener('rtqen-pc-stop', onStop);
    window.addEventListener('rtqen-pc-exit', onStop);
    return () => { window.removeEventListener('rtqen-pc-stop', onStop); window.removeEventListener('rtqen-pc-exit', onStop); };
  }, [stop]);
  // 离开这一页：窗口别留在收着的样子
  useEffect(() => () => { if (active.current) { active.current = false; void tryLocal('working', { on: false }).then(() => tryLocal('compact', { on: false })); } }, []);

  return { ready, allow, run, answer, setAnswer, handle, answerAllow, reply, stop, restore };
}

/** 输入框上面的那一条：助手要操作这台电脑，允许吗。 */
export function PcAllowBar({ allow, onAnswer }: { allow: PcAllow; onAnswer: (ok: boolean) => void }) {
  return (
    <section className="pc-allow" role="alertdialog" aria-label="要操作这台电脑，允许吗">
      <span className="pc-allow-ic"><Icon name="cursor" size={16} /></span>
      <div className="pc-allow-t">
        <b>要操作这台电脑，允许吗？</b>
        <p>{allow.text}</p>
        {allow.files.length > 0 && <p className="pc-allow-s">会先把这些文件存到「下载」文件夹：{allow.files.join('、')}</p>}
        <p className="pc-allow-s">允许后主窗口会收成右下角的小窗口，我来动鼠标和键盘。发送、删除、提交这类，做之前还会再问你一遍；按 Esc 或动一下鼠标我就停下。</p>
      </div>
      <div className="pc-allow-b">
        <button type="button" className="pbtn" onClick={() => onAnswer(true)}>允许</button>
        <button type="button" className="gbtn" onClick={() => onAnswer(false)}>不允许</button>
      </div>
    </section>
  );
}

/** 操作的时候盖住整个（已经收小的）窗口：在干什么、每一步、要你点头的地方、停下。 */
export function PcTakeover({ run, answer, setAnswer, onReply, onStop }: {
  run: PcRun; answer: string; setAnswer: (v: string) => void; onReply: (ok: boolean) => void; onStop: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [run.steps, run.prompt]);
  const prompt = run.prompt;
  return (
    <div className="pc-over">
      <div className="pcw">
        <header className="pcw-hd">
          <Icon name="cursor" size={15} />
          <b>正在操作这台电脑</b>
          <span className="pcw-sp" />
          <button type="button" className="pcw-stop" onClick={onStop} title="停下电脑上的操作，回到主窗口（回答会接着写完）"><Icon name="stop" size={13} />停下</button>
        </header>
        <div className="pcw-log sc" aria-live="polite">
          <p className="pcw-ask">{run.task}</p>
          {run.steps.map((s) => (
            <div key={s.n} className={'pcw-step ' + s.state}>
              <Icon name={STATE_ICON[s.state]} size={13} stroke={2.2} />
              <span>{s.say}{STATE_NOTE[s.state] && <em>（{STATE_NOTE[s.state]}）</em>}</span>
            </div>
          ))}
          {!prompt && run.steps.every((s) => s.state !== 'doing') && <p className="pcw-think">正在看屏幕…</p>}
          <div ref={end} />
        </div>
        {prompt && (
          <div className="pcw-q" role="alertdialog" aria-label="要你决定">
            {prompt.kind === 'confirm' ? (
              <>
                <p>下一步：{prompt.text}。做了可能撤不回，同意吗？</p>
                <div className="pcw-q-b">
                  <button type="button" className="pbtn" onClick={() => onReply(true)}>同意</button>
                  <button type="button" className="gbtn" onClick={() => onReply(false)}>不要</button>
                </div>
              </>
            ) : (
              <>
                <p>{prompt.text}</p>
                <div className="pcw-q-b">
                  <input value={answer} onChange={(e) => setAnswer(e.target.value)} autoFocus aria-label="回答"
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && answer.trim()) onReply(true); }} />
                  <button type="button" className="pbtn" disabled={!answer.trim()} onClick={() => onReply(true)}>回答</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
