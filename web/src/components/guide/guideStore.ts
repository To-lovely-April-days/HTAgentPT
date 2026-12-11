// 使用教程的全局状态：开没开、从哪一步开始、看过哪几步、看没看过这一版、第一次登录的小卡片关没关。
// 这些都是这台电脑上的个人便利（记在浏览器里），存不了也不影响用：教程照常能打开、能看。
import { useSyncExternalStore } from 'react';

/** 教程内容改了就把这个数加一：右上角 ? 按钮出一个小点，看过就消失。 */
export const GUIDE_VERSION = 3;

const K = { seen: 'ht.guide.seen', done: 'ht.guide.done', at: 'ht.guide.at', later: 'ht.guide.later' };
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 存不了就只在本页有效 */ } };

interface State { open: boolean; step: string | null; done: string[]; seenVersion: number; later: boolean; at: string | null; tour: boolean }

let state: State = {
  open: false, step: null,
  done: (() => { try { return JSON.parse(read(K.done) ?? '[]') as string[]; } catch { return []; } })(),
  seenVersion: Number(read(K.seen) ?? 0) || 0,
  later: read(K.later) === '1',
  at: read(K.at),
  tour: false,
};
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };

export const guide = {
  /** 打开教程；step 不给就从上次那一步（或调用方给的章节第一步）开始。 */
  open(step?: string | null) {
    write(K.seen, String(GUIDE_VERSION));
    set({ open: true, step: step ?? null, seenVersion: GUIDE_VERSION });
  },
  close() { set({ open: false }); },
  /** 放到哪一步了（关掉再开从这里接着放）。 */
  at(id: string) { write(K.at, id); set({ at: id }); },
  /** 这一步看完了。 */
  done(id: string) {
    if (state.done.includes(id)) return;
    const done = [...state.done, id];
    write(K.done, JSON.stringify(done));
    set({ done });
  },
  /** 第一次登录的小卡片点了「以后再说」：不再自己冒出来。 */
  later() { write(K.later, '1'); write(K.seen, String(GUIDE_VERSION)); set({ later: true, seenVersion: GUIDE_VERSION }); },
  /** 菜单指引：开始（第一次进来自动开、教程窗口里「重看菜单指引」）和结束。 */
  startTour() { set({ open: false, tour: true }); },
  endTour(uid: string) { write(tourKey(uid), '1'); set({ tour: false }); },
  /** 这个账号在这台电脑上看过（或跳过）菜单指引没有。 */
  tourSeen(uid: string) { return read(tourKey(uid)) === '1'; },
};

const tourKey = (uid: string) => `ht.tour.menu.${uid}`;

export function useGuide(): State {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
}
