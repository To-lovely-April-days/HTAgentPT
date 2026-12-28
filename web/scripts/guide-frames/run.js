// 一出戏一出戏地演（scenes.js），每到要的那一刻把屏幕存成一张画面，全演完交给小服务写回 *Frames.ts。
// 打开 http://127.0.0.1:<端口>/ 就从头演；想自己点着看某一出戏的数据，打开 /files?look=staff（或 head、client），那样不演也不存。
(function () {
  const post = (url, body) => { const r = new XMLHttpRequest(); r.open('POST', url, false); r.send(body || ''); return r.responseText; };
  const look = new URLSearchParams(location.search).get('look');
  let run = null;
  if (location.pathname === '/' && !look) { run = { i: 0 }; sessionStorage.setItem('gf.run', JSON.stringify(run)); post('/__start'); }
  else if (!look) { try { run = JSON.parse(sessionStorage.getItem('gf.run') || 'null'); } catch (e) { run = null; } }
  else sessionStorage.removeItem('gf.run');
  const scene = run ? window.__scenes[run.i] : null;
  post('/__scene?name=' + (scene ? scene.user : look || 'staff'));
  if (scene) history.replaceState(null, '', scene.path);
  const note = (t) => { document.getElementById('gf-note').textContent = t; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const T = {
    sleep,
    q: (sel) => document.querySelector(sel),
    /** 找一个里面有这几个字的元素（多个就取最里面、最靠前的那个） */
    has: (sel, text) => [...document.querySelectorAll(sel)].filter((e) => e.textContent.includes(text) && !e.closest('[data-gf]')).sort((a, b) => a.textContent.length - b.textContent.length)[0] || null,
    async until(fn, what, ms = 8000) { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('等不到：' + what); await sleep(40); } },
    async click(el, what) { if (!el) throw new Error('要点的东西不在：' + what); el.click(); await sleep(60); },
    /** 假装在「选文件」的窗口里选了这几个文件（名字、大小） */
    async choose(input, files) { const dt = new DataTransfer(); for (const [name, size] of files) dt.items.add(new File([new Uint8Array(size)], name)); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); await sleep(60); },
    /** 动画直接跳到放完的样子（浏览器窗口在后台时动画不走，等是等不到的；一直转的那种不动它）、字体到齐 */
    async settle() {
      await sleep(150);
      for (let i = 0; i < 3; i++) {  // 一段放完可能接着起下一段
        const going = document.getAnimations().filter((a) => { const t = a.effect && a.effect.getComputedTiming(); return a.playState !== 'finished' && t && Number.isFinite(t.endTime); });
        if (!going.length) break;
        for (const a of going) { try { a.finish(); } catch (e) { /* 放不完的不管 */ } }
        await sleep(60);
      }
      await document.fonts.ready; await sleep(120);
    },
    frames: {}, bad: [],
    /** 把现在这一屏存成一张画面；marks 是「光标要找的名字 → 元素」 */
    async shot(name, marks) {
      await T.settle();
      if (innerWidth !== 1440 || innerHeight !== 900) throw new Error(`窗口要正好 1440 × 900，现在是 ${innerWidth} × ${innerHeight}`);
      document.querySelectorAll('[data-g]').forEach((e) => e.removeAttribute('data-g'));
      for (const [g, e] of Object.entries(marks || {})) { if (!e) throw new Error(`「${name}」里找不到 ${g}`); e.dataset.g = g; }
      note(`${scene.user} · ${name}`);
      const root = await window.__freeze();
      for (const b of window.__compare(root.cloneNode(true))) T.bad.push(`${name} ${b}`);
      root.querySelectorAll('[data-gfx]').forEach((e) => e.removeAttribute('data-gfx'));
      T.frames[name] = root.outerHTML;
    },
  };
  window.__T = T;
  window.__play = async function () {
    if (!scene) { note(`自己看：${look || 'staff'}（不演也不存）`); return; }
    try {
      await T.until(() => document.querySelector('#root > *'), '界面出来');
      await scene.play(T);
      const said = post('/__frames?file=' + scene.file, JSON.stringify({ frames: T.frames, bad: T.bad }));
      if (run.i + 1 < window.__scenes.length) { sessionStorage.setItem('gf.run', JSON.stringify({ i: run.i + 1 })); location.reload(); return; }
      sessionStorage.removeItem('gf.run');
      note('存好了：' + post('/__save') + (said ? '' : ''));
      document.getElementById('gf-note').dataset.done = '1';
    } catch (e) {
      sessionStorage.removeItem('gf.run');
      note(`「${scene.user}」这出戏演不下去：${e.message}`); document.getElementById('gf-note').dataset.done = '0'; console.error(e);
    }
  };
})();
