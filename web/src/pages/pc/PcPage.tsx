// 电脑助手的小窗口。从智能体库选了「电脑助手」进来：桌面端把主窗口收成右下角一个小窗口（一直在最上面），
// 在这里说一件事，助手就在这台电脑上一步一步做。
// 谁干什么：公司服务器上的助手看着截屏决定每一步（/api/pc/run 这条流）；这一页把每一步交给桌面端去做
// （/__rtqen/pc/… 是桌面端本机才有的地址），做完把结果送回去（/api/pc/reply）。
// 每收到一件要做的事，先回一声「收到了」（/api/pc/seen）：服务器靠它分清「这台电脑联系不上了」和「这一步做得慢」。
// 发送、删除、提交这类，服务器会先发来「要问用户」，在这里点了同意才做。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, get, post, sse } from '../../lib/api';
import { Icon } from '../../components/Icons';
import '../../styles/pc.css';

type StepRow = { n: number; say: string; state: 'doing' | 'done' | 'skipped' | 'failed' };
type Prompt = { id: string; kind: 'confirm' | 'ask'; text: string };
/** checking 还在看 / ok 能用 / browser 不在桌面端里 / old 桌面端太旧，没有这个功能 / unsupported 这台电脑的系统还不支持 / off 服务器上没有或没开 */
type Ready = 'checking' | 'ok' | 'browser' | 'old' | 'unsupported' | 'off';
type LocalReply = { ok?: boolean; error?: string; image?: string; moved?: boolean; supported?: boolean };

const EXAMPLES = ['打开记事本，写一行“你好”', '打开计算器，算 128 乘 36', '打开浏览器，搜索“高压反应釜”'];

/** 叫桌面端做一件事。不在桌面端里、桌面端没回应都会抛错。 */
async function local(name: string, body?: unknown): Promise<LocalReply> {
  const r = await fetch('/__rtqen/pc/' + name, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('桌面端没有回应');
  return (await r.json()) as LocalReply;
}
/** 同上，但出错不抛，当成「没做成」。 */
const tryLocal = (name: string, body: unknown): Promise<LocalReply> =>
  local(name, body).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : '桌面端没有回应' }));

/** 回一声「收到了」。只是报个信，送不到也不管（服务器等不到会自己说联系不上）。 */
const seen = (id: string) => { void post('/api/pc/seen', { id }).catch(() => {}); };

/** 把一步的结果送回服务器；一次没送到隔一会儿再送，送了三次都不行返回 false（网络断了，或者登录过期了）。
 *  服务器说「这一步已经过了」（404）不算送不到：那头已经不等了，再送也没用。 */
async function sendReply(body: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    if (signal?.aborted) return true;
    try { await post('/api/pc/reply', body); return true; }
    catch (e) {
      if (e instanceof ApiError && e.status === 404) return true;
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  return false;
}
const LOST = '这一步的结果送不回公司服务器（网络断了，或者登录过期了），这件事先停下。重新打开 RTQEN 再试。';

const STATE_ICON: Record<StepRow['state'], string> = { doing: 'cursor', done: 'check', skipped: 'x', failed: 'warn' };
const STATE_NOTE: Record<StepRow['state'], string> = { doing: '', done: '', skipped: '没有做', failed: '没做成' };

export default function PcPage() {
  const nav = useNavigate();
  const [ready, setReady] = useState<Ready>('checking');
  const [task, setTask] = useState('');
  const [asked, setAsked] = useState('');
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [answer, setAnswer] = useState('');
  const abort = useRef<AbortController | null>(null);
  const lost = useRef(false);   // 结果送不回服务器了：停下来时说这个，不说「已经停下了」
  const logEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // 进来：是不是在桌面端里、这台电脑支不支持、服务器上开没开。都行才把主窗口收成小窗口；离开时还原
  useEffect(() => {
    let alive = true;
    let compacted = false;
    void (async () => {
      let info: LocalReply;
      try { info = await local('info'); }
      catch {
        // 问不到：是在浏览器里，还是桌面端太旧（有本机入口，但没有电脑助手这几个地址）
        const inClient = await fetch('/__rtqen/ping').then((r) => (r.ok ? r.text() : '')).then((t) => t === 'rtqen', () => false);
        if (alive) setReady(inClient ? 'old' : 'browser');
        return;
      }
      if (!info.supported) { if (alive) setReady('unsupported'); return; }
      const on = await get<{ enabled: boolean }>('/api/pc/status').then((s) => s.enabled, () => false);
      if (!alive) return;
      if (!on) { setReady('off'); return; }
      await tryLocal('compact', { on: true });
      compacted = true;
      if (alive) setReady('ok'); else void tryLocal('compact', { on: false });
    })();
    return () => {
      alive = false;
      abort.current?.abort();
      if (compacted) void tryLocal('compact', { on: false });
    };
  }, []);

  // 桌面端发来的信号：干活时按了 Esc → 停下；小窗口上点了关闭 → 停下并回主窗口（窗口桌面端已经还原了）
  useEffect(() => {
    const onStop = () => abort.current?.abort();
    const onExit = () => { abort.current?.abort(); nav('/agents'); };
    window.addEventListener('rtqen-pc-stop', onStop);
    window.addEventListener('rtqen-pc-exit', onExit);
    return () => { window.removeEventListener('rtqen-pc-stop', onStop); window.removeEventListener('rtqen-pc-exit', onExit); };
  }, [nav]);

  useEffect(() => { logEnd.current?.scrollIntoView({ block: 'end' }); }, [steps, result, prompt]);

  const run = useCallback(async (what: string) => {
    const ac = new AbortController();
    abort.current = ac;
    setRunning(true); setSteps([]); setResult(null); setPrompt(null); setAsked(what); setTask('');
    input.current?.blur();
    let ended = false;
    lost.current = false;
    // 结果送不回去：记一笔再停，收尾时照实说
    const back = async (body: Record<string, unknown>) => {
      if (await sendReply(body, ac.signal)) return;
      lost.current = true;
      ac.abort();
    };
    try {
      await tryLocal('working', { on: true });
      for await (const ev of sse('/api/pc/run', { what, ack: true }, ac.signal)) {
        const p = (ev.payload ?? {}) as Record<string, unknown>;
        if (ev.kind === 'need') {
          const id = String(p.id ?? '');
          const op = String(p.op ?? '');
          seen(id);
          if (op === 'shot') {
            const r = await tryLocal('shot', {});
            await back({ id, ok: !!r.ok, error: r.error ?? null, image: r.image ?? null });
          } else if (op === 'act') {
            const r = await tryLocal('act', { kind: p.kind, x: p.x, y: p.y, text: p.text, enter: p.enter, keys: p.keys, direction: p.direction, amount: p.amount });
            await back({ id, ok: !!r.ok, error: r.error ?? null, moved: !!r.moved });
          } else if (op === 'confirm' || op === 'ask') {
            // 要用户点同意、或回答一句话：显示出来等他，流先不往下走（服务器在等这个编号的回话）
            setAnswer('');
            setPrompt({ id, kind: op, text: String(p.text ?? '') });
          }
        } else if (ev.kind === 'step') {
          const row: StepRow = { n: Number(p.n), say: String(p.say ?? ''), state: (p.state as StepRow['state']) ?? 'doing' };
          setSteps((list) => (list.some((s) => s.n === row.n) ? list.map((s) => (s.n === row.n ? row : s)) : [...list, row]));
        } else if (ev.kind === 'end') {
          ended = true;
          setResult({ ok: !!p.ok, text: String(p.text ?? '') });
        } else if (ev.kind === 'error') {
          ended = true;
          setResult({ ok: false, text: String(p.message ?? '出错了，这件事中断了。') });
        }
      }
      if (!ended) setResult({ ok: false, text: lost.current ? LOST : '连接断了，这件事没做完。' });
    } catch (e) {
      if (lost.current) setResult({ ok: false, text: LOST });
      else if (ac.signal.aborted) setResult({ ok: false, text: '已经停下了。' });
      else setResult({ ok: false, text: e instanceof ApiError ? e.message : '连接断了，这件事没做完。' });
    } finally {
      setRunning(false);
      setPrompt(null);
      setSteps((list) => list.map((s) => (s.state === 'doing' ? { ...s, state: 'skipped' } : s)));
      void tryLocal('working', { on: false });
      if (abort.current === ac) abort.current = null;
    }
  }, []);

  const start = () => {
    const what = task.trim();
    if (what && !running) void run(what);
  };

  // 回话：同意 / 不要，或者回答的那句话。先告诉桌面端「鼠标是我自己挪的」，不然下一步它会以为我在抢鼠标
  const reply = async (ok: boolean) => {
    const pr = prompt;
    if (!pr) return;
    setPrompt(null);
    await tryLocal('resync', {});
    if (await sendReply(pr.kind === 'confirm' ? { id: pr.id, ok } : { id: pr.id, ok: true, text: answer.trim() }, abort.current?.signal)) return;
    lost.current = true;
    abort.current?.abort();
  };

  if (ready !== 'ok') {
    return (
      <div className="pcw-wait">
        {ready === 'checking' ? <p className="pcw-wait-t">正在准备…</p> : (
          <div className="pcw-wait-box">
            <span className="pcw-wait-ic"><Icon name="cursor" size={26} /></span>
            <h1>电脑助手现在用不了</h1>
            <p>
              {ready === 'browser' && '电脑助手要替你动这台电脑的鼠标和键盘，浏览器里做不到。请在 RTQEN 桌面端里打开，再从智能体库选它。'}
              {ready === 'old' && '这台电脑上的 RTQEN 桌面端版本太旧，还没有电脑助手。请装新版的桌面端（找管理员要安装包），再从智能体库选它。'}
              {ready === 'unsupported' && '这台电脑的系统还不支持。现在只有 Windows 版的 RTQEN 桌面端能用电脑助手。'}
              {ready === 'off' && '公司服务器上还没有电脑助手，或者管理员没有开。请告诉管理员。'}
            </p>
            <button type="button" className="gbtn" onClick={() => nav('/agents')}><Icon name="back" size={14} />回智能体库</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="pcw">
      <header className="pcw-hd">
        <Icon name="cursor" size={15} />
        <b>电脑助手</b>
        <span className="pcw-sp" />
        <button type="button" className="pcw-back" onClick={() => nav('/agents')} title="停下手上的事，回到 RTQEN 的主窗口">回主窗口</button>
      </header>

      <div className="pcw-log sc" aria-live="polite">
        {!asked && (
          <div className="pcw-tip">
            <p>说一件要在这台电脑上做的事，我来动鼠标和键盘。</p>
            <p className="pcw-tip-s">干活时按 <kbd>Esc</kbd> 或者动一下鼠标，我就停下。发送、删除、提交这类，做之前会先问你。</p>
            <div className="pcw-egs">
              {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => { setTask(e); input.current?.focus(); }}>{e}</button>)}
            </div>
          </div>
        )}
        {asked && <p className="pcw-ask">{asked}</p>}
        {steps.map((s) => (
          <div key={s.n} className={'pcw-step ' + s.state}>
            <Icon name={STATE_ICON[s.state]} size={13} stroke={2.2} />
            <span>{s.say}{STATE_NOTE[s.state] && <em>（{STATE_NOTE[s.state]}）</em>}</span>
          </div>
        ))}
        {running && !prompt && steps.every((s) => s.state !== 'doing') && <p className="pcw-think">正在看屏幕…</p>}
        {result && <p className={'pcw-end' + (result.ok ? ' ok' : '')}>{result.text}</p>}
        <div ref={logEnd} />
      </div>

      {prompt && (
        <div className="pcw-q" role="alertdialog" aria-label="要你决定">
          {prompt.kind === 'confirm' ? (
            <>
              <p>下一步：{prompt.text}。做了可能撤不回，同意吗？</p>
              <div className="pcw-q-b">
                <button type="button" className="pbtn" onClick={() => void reply(true)}>同意</button>
                <button type="button" className="gbtn" onClick={() => void reply(false)}>不要</button>
              </div>
            </>
          ) : (
            <>
              <p>{prompt.text}</p>
              <div className="pcw-q-b">
                <input value={answer} onChange={(e) => setAnswer(e.target.value)} autoFocus aria-label="回答"
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && answer.trim()) void reply(true); }} />
                <button type="button" className="pbtn" disabled={!answer.trim()} onClick={() => void reply(true)}>回答</button>
              </div>
            </>
          )}
        </div>
      )}

      <footer className="pcw-ft">
        <textarea ref={input} value={task} rows={2} disabled={running} placeholder={running ? '正在做…' : '要我在这台电脑上做什么'} aria-label="要做什么"
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); start(); } }} />
        {running
          ? <button type="button" className="pcw-stop" onClick={() => abort.current?.abort()}><Icon name="stop" size={13} />停下</button>
          : <button type="button" className="pbtn" disabled={!task.trim()} onClick={start}>开始</button>}
      </footer>
    </div>
  );
}
