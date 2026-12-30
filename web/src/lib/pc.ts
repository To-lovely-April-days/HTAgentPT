// 电脑助手和桌面端打交道的那几样：叫桌面端截屏、动手，把结果送回服务器，把文件存到这台电脑上。
// 小窗口的那一页（PcPage）和普通对话里「交给电脑助手」的那一段（chat/PcHandoff）都用这里的。
import { useEffect, useState } from 'react';
import { ApiError, api, get, post } from './api';

export type StepRow = { n: number; say: string; state: 'doing' | 'done' | 'skipped' | 'failed' };
export type Prompt = { id: string; kind: 'confirm' | 'ask'; text: string };
export type LocalReply = { ok?: boolean; error?: string; image?: string; moved?: boolean; supported?: boolean };

/** 叫桌面端做一件事（/__rtqen/pc/… 是桌面端本机才有的地址）。不在桌面端里、桌面端没回应都会抛错。 */
export async function local(name: string, body?: unknown): Promise<LocalReply> {
  const r = await fetch('/__rtqen/pc/' + name, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('桌面端没有回应');
  return (await r.json()) as LocalReply;
}
/** 同上，但出错不抛，当成「没做成」。 */
export const tryLocal = (name: string, body: unknown): Promise<LocalReply> =>
  local(name, body).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : '桌面端没有回应' }));

/** 回一声「收到了」。只是报个信，送不到也不管（服务器等不到会自己说联系不上）。 */
export const seen = (id: string) => { void post('/api/pc/seen', { id }).catch(() => {}); };

/** 把一步的结果送回服务器；一次没送到隔一会儿再送，送了三次都不行返回 false（网络断了，或者登录过期了）。
 *  服务器说「这一步已经过了」（404）不算送不到：那头已经不等了，再送也没用。 */
export async function sendReply(body: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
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
export const LOST = '这一步的结果送不回公司服务器（网络断了，或者登录过期了），这件事先停下。重新打开 RTQEN 再试。';

/** 照服务器说的做一步：截屏或动手，做完把结果送回去。送不回去返回 false。 */
export async function doNeed(op: string, id: string, p: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
  if (op === 'shot') {
    const r = await tryLocal('shot', {});
    return sendReply({ id, ok: !!r.ok, error: r.error ?? null, image: r.image ?? null }, signal);
  }
  const r = await tryLocal('act', { kind: p.kind, x: p.x, y: p.y, text: p.text, enter: p.enter, keys: p.keys, direction: p.direction, amount: p.amount });
  return sendReply({ id, ok: !!r.ok, error: r.error ?? null, moved: !!r.moved }, signal);
}

let ready: boolean | null = null;
let asking: Promise<boolean> | null = null;
/** 这台电脑能不能让助手操作：开在桌面端里、系统支持（现在只有 Windows）、服务器上开着。问一次就记住。 */
export function pcReady(): Promise<boolean> {
  if (ready !== null) return Promise.resolve(ready);
  asking ??= local('info').then((i) => (i.supported ? get<{ enabled: boolean }>('/api/pc/status').then((s) => !!s.enabled) : false))
    .catch(() => false).then((v) => { ready = v; asking = null; return v; });
  return asking;
}
export function usePcReady(): boolean {
  const [yes, setYes] = useState(ready === true);
  useEffect(() => { let alive = true; void pcReady().then((v) => { if (alive) setYes(v); }); return () => { alive = false; }; }, []);
  return yes;
}

/** 把一个文件存到这台电脑的「下载」文件夹：url 是助手做的文件的下载地址，text 是助手直接写的内容，两个给一个。 */
export async function saveToDownloads(f: { name: string; url?: string | null; text?: string | null }): Promise<void> {
  const blob = f.url
    ? await (await api<Response>(f.url, { raw: true })).blob()
    : new Blob([f.text ?? ''], { type: 'text/plain;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = f.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
