// 使用教程（只讲资料夹）：顶栏右上角一个 ? 圆按钮，点了打开站内教程窗口——
// 左边章节，中间放从真界面上取的资料夹画面（光标走过去点一下、换下一张画面、镜头推近到要看的地方），下面一句字幕和控制。
// 「在真的界面上试试」：关掉教程，把这一步要点的按钮在真界面上用一圈靛蓝框起来，旁边一句话。
// 第一次登录在按钮下面冒一张小卡片问要不要看；教程更新了按钮上一个靛蓝小点。按键盘 ? 也能打开。
import type { RefObject } from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '../Icons';
import { PixelSprite } from '../pet/PixelSprite';
import { GUIDE_VERSION, guide, useGuide } from './guideStore';
import { FULL, GROUP_LABEL, STAGE_H, STAGE_W, STEPS } from './steps';
import type { Beat, Group, Step } from './steps';
import { useInClient } from '../../lib/rtqen';

export type GuidePaths = Partial<Record<Step['tryIt']['path'], string>>;

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** 顶栏右上角的 ? 按钮（含第一次登录的小卡片、更新小点）。 */
export function HelpButton({ noFirst = false }: { noFirst?: boolean }) {
  const g = useGuide();
  // 主界面第一次进来有菜单指引（最后一步停在这个按钮上），不再冒「第一次用？」小卡片
  const first = !noFirst && g.seenVersion === 0 && !g.later && !g.open;
  const fresh = !first && g.seenVersion < GUIDE_VERSION;
  return (
    <span className="gd-help-w">
      <button type="button" className={'gd-help' + (first ? ' first' : '')} aria-label="使用教程（按 ? 也能打开）" title="使用教程"
        onClick={() => guide.open()}>
        <b aria-hidden="true">?</b>{fresh && <i className="gd-help-dot" aria-hidden="true" />}
      </button>
      {first && (
        <div className="gd-first" role="dialog" aria-label="第一次用？">
          <PixelSprite pose="cheer" width={32} />
          <div>
            <b>第一次用？</b>
            <span>跟着动画走一遍资料夹，不到 2 分钟：从哪进、怎么传、谁能查到、审核到哪了。</span>
            <span className="gd-first-a">
              <button type="button" className="kb kb-pri kb-sm" onClick={() => guide.open()}>看教程</button>
              <button type="button" className="kb kb-text kb-sm" onClick={() => guide.later()}>以后再说</button>
            </span>
            <small>以后随时点右上角的 ? 打开</small>
          </div>
        </div>
      )}
    </span>
  );
}

/** 教程窗口 + 「在真的界面上试试」的框。每个外框（主界面、资料夹、登录页）放一个。
 *  groups：这个人能看哪几章；here：现在在哪一章的页面；paths：试一试要去的页面。 */
export function GuideHost({ groups, here, paths, canTry = true, tour = false }: { groups: Group[]; here: Group; paths: GuidePaths; canTry?: boolean; tour?: boolean }) {
  const g = useGuide();
  const nav = useNavigate();
  const loc = useLocation();
  const inClient = useInClient();
  const steps = useMemo(() => STEPS.filter((s) => groups.includes(s.group) && (!s.clientOnly || inClient)), [groups, inClient]);
  const [spot, setSpot] = useState<{ sel: string[]; tip: string; path?: string } | null>(null);

  // 键盘 ?：不在输入框里时打开教程
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      guide.open();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // RTQEN 桌面客户端菜单里的「使用教程」：客户端往页面里发一个 rtqen-open-guide 事件，这里把教程打开。
  // window.__rtqenGuideInPage 是告诉客户端「这一页有教程可看」；没有这个记号时客户端自己说一句打不开。
  const any = steps.length > 0;
  useEffect(() => {
    if (!any) return;
    const w = window as unknown as { __rtqenGuideInPage?: boolean };
    const open = () => guide.open();
    w.__rtqenGuideInPage = true;
    window.addEventListener('rtqen-open-guide', open);
    return () => { w.__rtqenGuideInPage = false; window.removeEventListener('rtqen-open-guide', open); };
  }, [any]);

  const start = useMemo(() => {
    if (steps.length === 0) return 0;
    const byId = (id: string | null) => (id ? steps.findIndex((s) => s.id === id) : -1);
    const asked = byId(g.step);
    if (asked >= 0) return asked;
    const last = byId(g.at);
    if (last >= 0 && steps[last].group === here) return last;
    const todo = steps.findIndex((s) => s.group === here && !g.done.includes(s.id));
    if (todo >= 0) return todo;
    const first = steps.findIndex((s) => s.group === here);
    return first >= 0 ? first : Math.max(0, last);
  }, [steps, g.step, g.at, g.done, here]);

  const tryIt = (s: Step) => {
    guide.close();
    const path = paths[s.tryIt.path];
    setSpot({ sel: s.tryIt.sel, tip: s.tryIt.tip, path });
    const found = s.tryIt.sel.some((q) => document.querySelector(q));
    if (!found && path && loc.pathname !== path) nav(path);
  };

  const endSpot = useCallback(() => setSpot(null), []);
  return (
    <>
      {g.open && steps.length > 0 && <Player steps={steps} start={start} done={g.done} onTry={canTry ? tryIt : undefined} tour={tour} />}
      {spot && <Spotlight sel={spot.sel} tip={spot.tip} onDone={endSpot} />}
    </>
  );
}

// 画面：打开教程时才下载（一个单独的包）；下载过就留在内存里。
// 「同步到电脑」那一章的画面另是一个包，只在 RTQEN 客户端里（有这一章时）才下载。
let FRAMES: Record<string, string> | null = null;
let hasSync = false;
function useFrames(withSync: boolean) {
  const [f, setF] = useState(FRAMES && (hasSync || !withSync) ? FRAMES : null);
  useEffect(() => {
    if (FRAMES && (hasSync || !withSync)) { setF(FRAMES); return; }
    let live = true;
    void Promise.all([import('./driveFrames'), withSync ? import('./syncFrames') : null]).then(([d, s]) => {
      FRAMES = { ...d.FRAMES, ...(s ? s.FRAMES : {}) }; hasSync = hasSync || !!s;
      if (live) setF(FRAMES);
    });
    return () => { live = false; };
  }, [withSync]);
  return f;
}

/** 这一步用到的几张画面叠在一起，现在这张不透明，换的时候淡入淡出。 */
const FrameStack = memo(function FrameStack({ keys, cur, frames, box }: { keys: string[]; cur: string; frames: Record<string, string>; box: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={box}>
      {keys.map((k) => <div key={k} className={'gd-fr' + (k === cur ? ' on' : '')} data-fr={k} dangerouslySetInnerHTML={{ __html: frames[k] ?? '' }} />)}
    </div>
  );
});

/** 量出每张画面里 data-g 的中心（画面坐标，和缩放无关）。 */
function measure(box: HTMLDivElement | null) {
  const out: Record<string, Record<string, [number, number]>> = {};
  if (!box) return out;
  box.querySelectorAll<HTMLElement>('.gd-fr').forEach((fr) => {
    const root = fr.firstElementChild as HTMLElement | null;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const k = r.width / STAGE_W || 1;
    const m: Record<string, [number, number]> = {};
    root.querySelectorAll<HTMLElement>('[data-g]').forEach((el) => {
      const b = el.getBoundingClientRect();
      m[el.dataset.g!] = [(b.left + b.width / 2 - r.left) / k, (b.top + b.height / 2 - r.top) / k];
    });
    out[fr.dataset.fr!] = m;
  });
  return out;
}

function Player({ steps, start, done, onTry, tour }: { steps: Step[]; start: number; done: string[]; onTry?: (s: Step) => void; tour?: boolean }) {
  const [i, setI] = useState(start);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [auto, setAuto] = useState(true);
  const step = steps[i];
  const frames = useFrames(steps.some((s) => s.clientOnly));
  const stageBox = useRef<HTMLDivElement>(null);
  const frBox = useRef<HTMLDivElement>(null);
  const [base, setBase] = useState(0.5);
  const [spots, setSpots] = useState<Record<string, Record<string, [number, number]>>>({});

  const go = (n: number) => { setI(Math.max(0, Math.min(steps.length - 1, n))); setT(0); setPlaying(true); };
  useEffect(() => { guide.at(steps[i].id); }, [i, steps]);

  // 时间线：一秒走二十来下就够顺；画面没下载好先不走
  useEffect(() => {
    if (!playing || !frames) return;
    let last = performance.now(), shown = last, raf = 0;
    const tick = (now: number) => {
      if (now - shown >= 45) { const d = (now - last) / 1000; last = now; shown = now; setT((x) => Math.min(step.dur, x + d)); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, step, frames]);

  // 放完：记一下看过了；开着「自动放下一步」就停一下接着放下一步
  const ended = t >= step.dur;
  useEffect(() => {
    if (!ended) return;
    guide.done(step.id);
    if (auto && i < steps.length - 1) { const h = setTimeout(() => go(i + 1), 900); return () => clearTimeout(h); }
    setPlaying(false);
  }, [ended]);

  // 舞台按窗口大小缩放：宽度铺满，窗口矮的时候按高度收一点，下面的字幕和按钮不被挤出去
  useLayoutEffect(() => {
    const el = stageBox.current;
    if (!el) return;
    const fit = () => setBase(Math.min(el.clientWidth / STAGE_W, Math.max(240, window.innerHeight - 330) / STAGE_H));
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener('resize', fit);
    return () => { ro.disconnect(); window.removeEventListener('resize', fit); };
  }, []);

  // 这一步用到的画面；画面放进去以后量一遍按钮位置
  const keys = useMemo(() => [...new Set(step.beats.flatMap((b) => (b.frame ? [b.frame] : [])))], [step]);
  useLayoutEffect(() => { if (frames) setSpots(measure(frBox.current)); }, [frames, keys]);

  // Esc 关；← → 上一步下一步；空格暂停
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') guide.close();
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [i]);

  const last = <K extends keyof Beat>(k: K, until = t) => [...step.beats].reverse().find((b) => b.at <= until && b[k] !== undefined);
  const frameAt = (at: number) => last('frame', at)?.frame ?? keys[0];
  const curFrame = frameAt(t);
  const mv = last('cur') && (!last('to') || last('cur')!.at >= last('to')!.at) ? last('cur') : last('to');
  const cur: [number, number] = mv?.cur ?? (mv?.to ? spots[frameAt(mv.at)]?.[mv.to] : undefined) ?? [STAGE_W / 2, STAGE_H / 2];
  const say = last('say')?.say ?? '';
  const [cx, cy, z] = last('cam')?.cam ?? FULL;
  const s = base * z;
  const camX = Math.max(0, Math.min(STAGE_W - STAGE_W / z, cx - STAGE_W / z / 2));
  const camY = Math.max(0, Math.min(STAGE_H - STAGE_H / z, cy - STAGE_H / z / 2));
  const clicks = step.beats.filter((b) => b.click && t >= b.at && t - b.at < 0.7);
  const total = steps.reduce((n, x) => n + x.dur, 0);
  const groups = steps.reduce<Group[]>((out, x) => {
    if (!out.some((g) => GROUP_LABEL[g] === GROUP_LABEL[x.group])) out.push(x.group);
    return out;
  }, []);

  return (
    <div className="gd-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) guide.close(); }}>
      <section className="gd" role="dialog" aria-modal="true" aria-label="使用教程">
        <header className="gd-hd">
          <Icon name="help" size={16} />
          <b>使用教程</b>
          <span className="gd-sub">{steps.length} 步 · 大约 {Math.max(1, Math.ceil(total / 60))} 分钟 · 看完 {steps.filter((s) => done.includes(s.id)).length} 步</span>
          {tour && <button type="button" className="kb kb-text kb-sm gd-tour" onClick={() => guide.startTour()}>重看菜单指引</button>}
          <label className="gd-auto"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /><span className={'gd-sw' + (auto ? ' on' : '')}><i /></span>自动放下一步</label>
          <button type="button" className="gd-x" aria-label="关闭教程" onClick={() => guide.close()}><Icon name="x" size={16} /></button>
        </header>
        <div className="gd-body">
          <nav className="gd-toc sc" aria-label="章节">
            {groups.map((gr) => (
              <div key={gr}>
                <div className="gd-grp">{GROUP_LABEL[gr]}<em>{steps.filter((s) => GROUP_LABEL[s.group] === GROUP_LABEL[gr]).length}</em></div>
                {steps.map((s, n) => GROUP_LABEL[s.group] !== GROUP_LABEL[gr] ? null : (
                  <button key={s.id} type="button" className={'gd-it' + (n === i ? ' on' : '')} aria-current={n === i ? 'step' : undefined} onClick={() => go(n)}>
                    <span className={'gd-mk ' + (n === i ? 'now' : done.includes(s.id) ? 'done' : 'todo')}>{n !== i && done.includes(s.id) ? <Icon name="check" size={10} stroke={3} /> : n + 1}</span>
                    <span className="gd-it-t">{s.title}</span>
                    <span className="gd-it-d">{fmt(s.dur)}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="gd-main">
            <div className="gd-title"><span className="gd-m">第 {i + 1} 步 / {steps.length}</span><b>{step.title}</b><span className="gd-sub" style={{ marginLeft: 'auto' }}>{GROUP_LABEL[step.group]}</span></div>
            <div className="gd-stage-w" ref={stageBox} style={{ height: STAGE_H * base }}>
              <div className="gd-stage" style={{ width: STAGE_W * base, height: STAGE_H * base }} aria-hidden="true">
                {!frames ? <span className="gd-load"><span className="comet sm" />正在载入动画…</span> : (
                  <div className="gd-cam" style={{ width: STAGE_W, height: STAGE_H, transform: `translate(${-camX * s}px, ${-camY * s}px) scale(${s})` }}>
                    <FrameStack keys={keys} cur={curFrame} frames={frames} box={frBox} />
                    {clicks.map((b) => <i key={b.at} className="gd-rip-w" style={{ left: cur[0], top: cur[1], transform: `scale(${1 / s})` }}><i className="gd-ripple" /></i>)}
                    <svg className="gd-cur" viewBox="0 0 18 18" style={{ transform: `translate(${cur[0] - 2 / s}px, ${cur[1] - 1.5 / s}px) scale(${1 / s})` }}>
                      <path d="M2 1.5 L2 15 L5.6 11.6 L8.2 17 L10.4 16 L7.9 10.7 L13 10.7 Z" fill="#16181D" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
                    </svg>
                  </div>
                )}
              </div>
            </div>
            <p className="gd-say" aria-live="polite" key={say}>{say}</p>
            <div className="gd-prog"><span className="gd-bar"><i style={{ width: `${(t / step.dur) * 100}%` }} /></span><span className="gd-m">{fmt(t)} / {fmt(step.dur)}</span></div>
            <div className="gd-ctl">
              <button type="button" className="kb kb-ghost kb-sm" disabled={i === 0} onClick={() => go(i - 1)}><Icon name="left" size={13} />上一步</button>
              <button type="button" className="gd-play" aria-label={playing ? '暂停' : '播放'} onClick={() => { if (ended) setT(0); setPlaying(!playing || ended); }}>
                <Icon name={playing && !ended ? 'pause' : 'play'} size={14} />
              </button>
              <button type="button" className="kb kb-ghost kb-sm" disabled={i === steps.length - 1} onClick={() => go(i + 1)}>下一步<Icon name="right" size={13} /></button>
              <button type="button" className="kb kb-text kb-sm" onClick={() => { setT(0); setPlaying(true); }}><Icon name="refresh" size={13} />重放这一步</button>
              {onTry && (
                <span className="gd-ctl-r">
                  <span className="gd-sub">看完了？</span>
                  <button type="button" className="kb kb-ghost kb-sm" onClick={() => onTry(step)}>在真的界面上试试<Icon name="right" size={12} /></button>
                </span>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/** 在真界面上框出要点的东西：一圈靛蓝 + 旁边一句话；点哪儿都消失。找不到就等它出现（最多 4 秒）。 */
function Spotlight({ sel, tip, onDone }: { sel: string[]; tip: string; onDone: () => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const find = () => {
      const el = sel.map((q) => document.querySelector(q)).find((x): x is Element => !!x);
      if (el) {
        setRect(el.getBoundingClientRect());
      } else if (performance.now() - t0 > 4000) { onDone(); return; }
      raf = requestAnimationFrame(find);
    };
    raf = requestAnimationFrame(find);
    const off = () => onDone();
    const h = setTimeout(() => window.addEventListener('mousedown', off, { once: true }), 300);
    return () => { cancelAnimationFrame(raf); clearTimeout(h); window.removeEventListener('mousedown', off); };
  }, [sel, onDone]);
  if (!rect) return null;
  const below = rect.bottom + 120 < window.innerHeight;
  return (
    <div className="gd-spot" aria-live="polite">
      <i className="gd-spot-ring" style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }} />
      <div className="gd-spot-tip" style={{ left: Math.max(12, Math.min(window.innerWidth - 292, rect.left)), top: below ? rect.bottom + 14 : rect.top - 70 }}>
        {tip}<button type="button" className="kb kb-text kb-sm" onClick={onDone}>知道了</button>
      </div>
    </div>
  );
}
