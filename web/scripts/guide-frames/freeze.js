// 把现在屏幕上的界面变成一段不靠样式文件的 HTML：每个元素算出来的样式写回元素上，类名去掉，标签一律换成 div（图标、图片除外）。
// 放进教程以后不受 drive.css 有没有加载、界面样式以后怎么改的影响。要让教程的光标找得到的元素，事先加上 data-g。
(function () {
  const PROPS = `display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color
border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius
background-color background-image background-size background-position background-repeat box-shadow opacity
color font-size font-weight font-style line-height letter-spacing text-align text-decoration-line text-transform text-overflow white-space word-break overflow-wrap
font-variant-numeric overflow-x overflow-y flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content
justify-content justify-items justify-self column-gap row-gap grid-template-columns grid-template-rows grid-column-start grid-column-end
grid-row-start grid-row-end grid-auto-flow vertical-align object-fit visibility transform order float list-style-type
-webkit-line-clamp -webkit-box-orient aspect-ratio filter backdrop-filter text-shadow border-collapse border-spacing table-layout`.split(/\s+/);
  const SVG_PROPS = ['fill', 'stroke', 'stroke-width'];
  const INHERIT = new Set(`color font-size font-weight font-style line-height letter-spacing text-align text-transform white-space word-break overflow-wrap font-variant-numeric visibility list-style-type border-collapse border-spacing`.split(' '));
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'IFRAME']);
  let ifr, base = {}, spins = null;
  function defaults(tag) {  // 一个什么样式都没有的 div / svg / img 算出来是什么
    if (!ifr) { ifr = document.createElement('iframe'); ifr.dataset.gf = '1'; ifr.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px;height:600px;border:0'; document.body.appendChild(ifr); const d = ifr.contentDocument; d.open(); d.write('<!doctype html><body></body>'); d.close(); }
    if (!base[tag]) {
      const d = ifr.contentDocument, e = tag === 'svg' ? d.createElementNS('http://www.w3.org/2000/svg', 'svg') : d.createElement(tag);
      d.body.appendChild(e);
      const cs = ifr.contentWindow.getComputedStyle(e), o = {};
      for (const p of PROPS.concat(SVG_PROPS)) o[p] = cs.getPropertyValue(p);
      base[tag] = o; e.remove();
    }
    return base[tag];
  }
  function keyframes() {  // 主界面一直带着的样式文件里有哪些动画：这些在教程里还能动，别的（资料夹自己的）换成一样的或者不动
    if (!spins) { spins = new Set(); for (const st of document.querySelectorAll('style[data-from]')) if (/styles\/(global|guide|kit|front|home)\.css$/.test(st.dataset.from)) for (const r of st.sheet.cssRules) if (r.type === CSSRule.KEYFRAMES_RULE) spins.add(r.name); }
    return spins;
  }
  const local = (v) => v.replace(new RegExp(location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '');
  function styleOf(cs, parentCs, tag, rootFont) {
    const d = defaults(tag), out = [];
    const anim = cs.getPropertyValue('animation-name'), moving = anim !== 'none' && cs.getPropertyValue('animation-iteration-count') === 'infinite';
    for (const p of tag === 'svg' ? PROPS.concat(SVG_PROPS) : PROPS) {
      let v = cs.getPropertyValue(p);
      if (p === 'transform' && moving) continue;
      const m = /^border-(top|right|bottom|left)-(color|style)$/.exec(p);
      if (m && cs.getPropertyValue(`border-${m[1]}-width`) === '0px') continue;
      if ((p === 'overflow-x' || p === 'overflow-y') && (v === 'auto' || v === 'scroll')) v = 'hidden';  // 教程里不能滚，也不要 Windows 上那条滚动条
      if (p === 'box-sizing' ? v === 'border-box' : (p === 'min-width' || p === 'min-height') && v === 'auto') continue;  // 主界面的样式里所有元素都是 border-box；auto 写不写一样
      if (INHERIT.has(p) ? (parentCs ? v === parentCs.getPropertyValue(p) : v === d[p]) : v === d[p]) continue;
      out.push([p, p === 'background-image' ? local(v) : v]);
    }
    if (moving) {
      if (keyframes().has(anim)) out.push(['animation', `${anim} ${cs.getPropertyValue('animation-duration')} ${cs.getPropertyValue('animation-timing-function')} ${cs.getPropertyValue('animation-delay')} infinite ${cs.getPropertyValue('animation-direction')}`]);
      else if (/spin/.test(anim)) out.push(['animation', `comet-spin ${cs.getPropertyValue('animation-duration')} linear infinite`]);
    }
    const ff = cs.getPropertyValue('font-family');
    if (parentCs && ff !== parentCs.getPropertyValue('font-family')) out.push(['font-family', ff === rootFont ? 'var(--font)' : ff]);
    // 弹性布局里的一格：宽高已经是排好以后的数，不能再让它伸缩，不然和夹在中间的字重新分一遍，位置就变了
    if (parentCs && /flex/.test(parentCs.display) && !/absolute|fixed/.test(cs.position)) return out.filter(([k]) => !/^flex-(grow|shrink|basis)$/.test(k)).concat([['flex', '0 0 auto']]);
    return out;
  }
  function short(list) {  // 四边一样的并成一条
    const m = new Map(list);
    const fold = (name, keys) => {
      if (!keys.every((k) => m.has(k))) return;
      const vs = keys.map((k) => m.get(k));
      if (!vs.every((v) => v === vs[0])) return;
      keys.forEach((k) => m.delete(k)); m.set(name, vs[0]);
    };
    fold('margin', SIDES.map((s) => `margin-${s}`)); fold('padding', SIDES.map((s) => `padding-${s}`));
    fold('border-width', SIDES.map((s) => `border-${s}-width`)); fold('border-style', SIDES.map((s) => `border-${s}-style`)); fold('border-color', SIDES.map((s) => `border-${s}-color`));
    fold('border-radius', ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius']);
    if (m.get('overflow-x') && m.get('overflow-x') === m.get('overflow-y')) { m.set('overflow', m.get('overflow-x')); m.delete('overflow-x'); m.delete('overflow-y'); }
    return [...m].map(([k, v]) => `${k}:${v}`).join(';');
  }
  const drop = (st, re) => st.filter(([k]) => !re.test(k));
  function pseudo(el, which, cs, rootFont) {
    const ps = getComputedStyle(el, which), c = ps.getPropertyValue('content');
    if (!c || c === 'none' || c === 'normal' || ps.display === 'none') return null;
    const n = document.createElement('div');
    n.setAttribute('style', short(styleOf(ps, cs, 'div', rootFont)));
    if (/^"/.test(c)) n.textContent = c.slice(1, -1).replace(/\\"/g, '"');
    n.dataset.gfx = '1';  // 原来不是一段字的（样式里写的字、输入框里的字）：核对位置时跳过，存之前去掉这个记号
    return n;
  }
  const el = (style, text) => { const n = document.createElement('div'); n.setAttribute('style', style); if (text) n.textContent = text; return n; };
  function copy(node, parentCs, rootFont, images) {
    const cs = getComputedStyle(node), tag = node.tagName.toLowerCase();
    if (tag === 'svg') {
      const n = node.cloneNode(true); n.removeAttribute('class'); n.removeAttribute('aria-hidden');
      n.setAttribute('style', short(styleOf(cs, parentCs, 'svg', rootFont)));
      return n;
    }
    if (tag === 'br') return document.createElement('br');
    const pic = tag === 'img' || tag === 'canvas';
    const n = document.createElement(pic ? 'img' : 'div');
    if (tag === 'img') { const src = node.getAttribute('src') || ''; n.setAttribute('src', images.get(src) || local(src)); n.setAttribute('alt', ''); }
    if (tag === 'canvas') { n.setAttribute('src', node.toDataURL('image/png')); n.setAttribute('alt', ''); }
    let st = styleOf(cs, parentCs, pic ? 'img' : 'div', rootFont);
    if (node.dataset.g) n.dataset.g = node.dataset.g;
    if (tag === 'input' && (node.type === 'checkbox' || node.type === 'radio')) {  // 系统画的勾选框、圆点：照着画一个
      const on = node.checked, color = cs.accentColor && cs.accentColor !== 'auto' ? cs.accentColor : '#2563eb', round = node.type === 'radio';
      st = drop(st, /^(border|background|padding|display|align-items|justify-content)/).concat([['display', 'inline-flex'], ['align-items', 'center'], ['justify-content', 'center'],
        ['border', `1px solid ${on ? color : '#8E8E93'}`], ['border-radius', round ? '50%' : '3px'], ['background-color', on && !round ? color : '#fff']]);
      n.setAttribute('style', short(st));
      if (on && round) n.appendChild(el(`width:55%;height:55%;border-radius:50%;background:${color}`));
      if (on && !round) n.innerHTML = '<svg viewBox="0 0 24 24" width="80%" height="80%" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
      return n;
    }
    if (tag === 'button' && !/flex|grid/.test(cs.display)) {  // 按钮自己会把字放在正中，换成普通的块以后要明说
      const d = cs.display === 'block' ? 'flex' : 'inline-flex';
      st = drop(st, /^display$/).concat([['display', d], ['align-items', 'center'], ['justify-content', cs.textAlign === 'left' || cs.textAlign === 'start' ? 'flex-start' : 'center']]);
    }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {  // 输入框、下拉框：只留里面那行字
      const text = tag === 'select' ? (node.selectedOptions[0] ? node.selectedOptions[0].textContent : '') : node.value || node.placeholder || '';
      const color = tag !== 'select' && !node.value ? getComputedStyle(node, '::placeholder').color : cs.color;
      st = drop(st, /^(display|align-items|justify-content)$/).concat([['display', /^inline/.test(cs.display) ? 'inline-flex' : 'flex'], ['align-items', tag === 'textarea' ? 'flex-start' : 'center']]);
      n.setAttribute('style', short(st));
      n.appendChild(el(`color:${color};white-space:${tag === 'textarea' ? 'pre-wrap' : 'nowrap'};overflow:hidden;flex:1;min-width:0`, text)).dataset.gfx = '1';
      if (tag === 'select' && cs.appearance !== 'none') n.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;opacity:.7"><path d="m6 9 6 6 6-6"/></svg>');
      return n;
    }
    n.setAttribute('style', short(st));
    if (pic) return n;
    const before = pseudo(node, '::before', cs, rootFont); if (before) n.appendChild(before);
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { if (c.nodeValue) n.appendChild(document.createTextNode(c.nodeValue)); continue; }
      if (c.nodeType !== 1 || SKIP.has(c.tagName) || c.dataset.gf || getComputedStyle(c).display === 'none') continue;
      n.appendChild(copy(c, cs, rootFont, images));
    }
    const after = pseudo(node, '::after', cs, rootFont); if (after) n.appendChild(after);
    if (node.scrollTop || node.scrollLeft) {  // 滚过的地方：教程里不能滚，把里面的东西整体挪上去，看着和滚过一样
      for (const c of n.children) {
        if (/(?:^|;)position:fixed/.test(c.getAttribute('style') || '')) continue;  // 盖在整屏上的（确认框的底）不跟着滚
        const was = /(?:^|;)transform:([^;]+)/.exec(c.getAttribute('style') || ''); c.setAttribute('style', (c.getAttribute('style') || '') + `;transform:translate(${-node.scrollLeft}px,${-node.scrollTop}px)${was ? ' ' + was[1] : ''}`);
      }
    }
    return n;
  }
  const dataUrl = (blob) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  /** 现在这一屏 → HTML。屏幕要正好 1440 × 900。 */
  window.__freeze = async function () {
    const images = new Map();
    for (const img of document.querySelectorAll('img')) {  // 不是从 public 里来的图（打进包里的、现取的头像）：直接写进画面
      const src = img.getAttribute('src') || '';
      if (/^(blob:|\/__file|\/api\/)/.test(src) && !images.has(src)) images.set(src, await fetch(img.src).then((r) => r.blob()).then(dataUrl).catch(() => ''));
    }
    const body = document.body, cs = getComputedStyle(body), font = cs.getPropertyValue('font-family');
    const root = copy(body, null, font, images);
    const bg = cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.documentElement).backgroundColor : cs.backgroundColor;
    root.setAttribute('style', root.getAttribute('style') + `;width:1440px;height:900px;position:relative;overflow:hidden;margin:0;background-color:${bg};font-family:var(--font)`);
    return root;
  };
  /** 写回样式以后，每一段字的位置要和原来一样（差不到 1 像素）。回差得多的那些。 */
  window.__compare = function (root) {
    const box = document.createElement('div'); box.dataset.gf = '1';
    box.style.cssText = 'position:fixed;left:0;top:0;width:1440px;height:900px;transform:translateZ(0);opacity:0;pointer-events:none;z-index:-1;--font:' + getComputedStyle(document.body).getPropertyValue('font-family');
    box.appendChild(root); document.body.appendChild(box);
    const texts = (start, made) => {
      const w = document.createTreeWalker(start, NodeFilter.SHOW_TEXT), a = [];
      for (let t; (t = w.nextNode());) {
        const p = t.parentElement;
        if (!t.nodeValue.trim() || p.closest(made ? 'svg,[data-gfx]' : 'svg,select,textarea,[data-gf]') || SKIP.has(p.tagName)) continue;
        const r = document.createRange(); r.selectNodeContents(t); const b = r.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) continue;
        a.push([t.nodeValue.trim(), b.left, b.top, b.width]);
      }
      return a;
    };
    const live = texts(document.body, false), made = texts(root, true), bad = [];
    if (live.length !== made.length) bad.push(`字的段数不一样 ${live.length}/${made.length}`);
    else live.forEach((x, i) => { const y = made[i], d = Math.max(Math.abs(x[1] - y[1]), Math.abs(x[2] - y[2]), Math.abs(x[3] - y[3])); if (x[0] !== y[0] || d > 1) bad.push(`「${x[0].slice(0, 12)}」差 ${d.toFixed(1)}`); });
    box.remove();
    return bad;
  };
})();
