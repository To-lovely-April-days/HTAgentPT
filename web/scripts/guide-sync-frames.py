#!/usr/bin/env python3
"""使用教程「把文件夹同步到电脑」那一章的画面（web/src/components/guide/syncFrames.ts）。

和 driveFrames.ts 一样，每张画面是一整页 1440 × 900 的静态 HTML，样式全写在元素上，要点的地方带 data-g。
不同的是这几张不是照设计稿画的，而是照真界面拼的：下面的 HTML 用的是 FilesPage.tsx / SyncView.tsx / DriveShell.tsx
里一样的结构和类名，套上真的样式文件，在浏览器里排好版，再把每个元素算出来的样式写回元素上（类名去掉），
所以放进教程里不依赖 drive.css 有没有加载，也不会被界面上的样式改动带歪。

界面改了要重新生成：
    python3 web/scripts/guide-sync-frames.py          # 在 127.0.0.1:8765 起一个只在本机能访问的小服务
然后用浏览器打开 http://127.0.0.1:8765/ ，页面自己把画面存回 syncFrames.ts，显示「存好了」就可以关掉服务。
不需要 node。HTML 是手写的：FilesPage / SyncView 的结构改了，这里要跟着改。
"""
import html, json, os, re, sys
from http.server import BaseHTTPRequestHandler, HTTPServer

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(WEB, 'src/components/guide/syncFrames.ts')
CSS = ['fonts', 'global', 'preview', 'home', 'admin-home', 'kit', 'guide', 'front', 'drive']  # main.tsx 里的顺序，drive.css 最后

# ── 图标：直接从 Icons.tsx 里取，和界面用的是同一份 ──
_src = open(os.path.join(WEB, 'src/components/Icons.tsx'), encoding='utf-8').read()
_attr = {'strokeWidth': 'stroke-width', 'strokeLinecap': 'stroke-linecap', 'strokeLinejoin': 'stroke-linejoin'}


def ic(name, size=17, stroke=1.8, style=''):
    m = re.search(r'^  ' + re.escape(name) + r': (.*?),\s*(?://.*)?$', _src, re.M)
    if not m:
        raise SystemExit(f'Icons.tsx 里没有 {name}')
    body = m.group(1).replace('<>', '').replace('</>', '')
    for a, b in _attr.items():
        body = body.replace(a, b)
    st = f' style="{style}"' if style else ''
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"{st} '
            f'stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>')


def g(key):
    return f' data-g="{key}"'


# ── FileTypeIcon.tsx 的 FileTile（size 24 → 高 28） ──
KIND = {'docx': ('#2B5FB4', 'DOC'), 'xlsx': ('#1F7A45', 'XLS'), 'pdf': ('#D93831', 'PDF')}


def tile(name, h=28):
    color, label = KIND[name.rsplit('.', 1)[-1]]
    return (f'<svg class="ft-doc" width="{round(h * 22 / 26)}" height="{h}" viewBox="0 0 22 26">'
            '<path d="M3.5 .75h10.2l6.55 6.55V23.5a1.75 1.75 0 0 1-1.75 1.75H3.5a1.75 1.75 0 0 1-1.75-1.75V2.5A1.75 1.75 0 0 1 3.5.75z" fill="#fff" stroke="#CDD2DA" stroke-width="1.2"/>'
            '<path d="M13.7.75V5.5a1.8 1.8 0 0 0 1.8 1.8h4.75" fill="#EEF0F3" stroke="#CDD2DA" stroke-width="1.2" stroke-linejoin="round"/>'
            '<path d="M5 9.5h7M5 12h10" stroke="#D9DDE3" stroke-width="1.2" stroke-linecap="round"/>'
            f'<rect x="0" y="14.2" width="17.5" height="7.8" rx="1.6" fill="{color}"/>'
            f'<text x="8.75" y="20.15" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="5.6" font-weight="700" fill="#fff" letter-spacing="0.2">{label}</text></svg>')


def mark(tone):
    icon = {'ok': 'check', 'busy': 'refresh', 'paused': 'pause', 'bad': 'x'}.get(tone, 'info')
    return f'<i class="dv-sy-mark {tone}">{ic(icon, 9, 3)}</i>'


# ── 画面里的人和文件夹 ──
ME, DEPT, ROLE, HEAD = '张伟', '工艺部', '员工', '王建国'
# 名字、几个文件、同步得怎么样（None 是没在同步）
TONE_TEXT = {'ok': '已同步到这台电脑', 'busy': '正在同步', 'warn': '1 个没同步上'}
BEFORE = [('技术协议', 38, 'ok'), ('报价', 12, 'busy'), ('合同', 9, 'warn'), ('标准规范', 126, None)]
AFTER = [('技术协议', 38, 'ok'), ('报价', 12, 'ok'), ('合同', 9, 'warn'), ('标准规范', 126, 'busy')]
KEY = {'技术协议': 'xieyi', '报价': 'baojia', '合同': 'hetong', '标准规范': 'guifan'}


def top():  # DriveShell.tsx
    return ('<header class="dshell-top"><a class="dshell-brand"><span class="brand-lockup rt">'
            '<img src="/front/logo-rtqen.png" alt="" width="106" height="20" class="brand-img"><span>资料夹</span></span></a>'
            '<span class="dshell-r"><span class="gd-help-w"><button class="gd-help"><b>?</b></button></span>'
            f'<a class="dshell-me"><span class="dshell-ava">{ME[0]}</span><span class="dshell-me-t"><b>{ME}</b><small>{ROLE}</small></span></a>'
            f'<button class="dshell-a">{ic("logout", 15)}退出</button></span></header>')


def tree(folders, on):  # FilesPage.tsx 的 tree
    def tr(inner, cls='', pad=None, caret='<span class="dv-caret"></span>'):
        st = f' style="padding-left:{pad}px"' if pad is not None else ''
        return f'<div class="dv-tr{cls}"{st}>{caret}{inner}</div>'
    t = '<nav class="dv-tree sc"><div class="dvx-t">个人资料库</div>'
    t += f'<button class="dvx-new">{ic("circlePlus", 20, 1.6)}新建资料夹</button><div class="dv-tl">我的创建</div>'
    t += tr(f'<button class="dv-tr-b"{g("tree-mine")}>{ic("user", 15)}<span class="dv-ell">{ME}</span><small>{DEPT}</small></button>',
            ' on' if on == 'mine' else '', caret=f'<button class="dv-caret">{ic("down", 13)}</button>')
    for name, n, _ in folders:
        t += tr(f'<button class="dv-tr-b">{ic("folder", 15)}<span class="dv-ell">{name}</span><em>{n}</em></button>', pad=22,
                caret='<button class="dv-caret" disabled></button>')
    t += '<div class="dv-tl">分享给我的</div>'
    for i, (name, icon, n) in enumerate([('全部', 'share', 3), ('全公司共享', 'globe', 2), (f'分享给{DEPT}', 'users', 1)]):
        t += tr(f'<button class="dv-tr-b">{ic(icon, 15)}<span class="dv-ell">{name}</span><em>{n}</em></button>', pad=22 if i else None)
    t += '<div class="dv-sep"></div>'
    t += tr(f'<button class="dv-tr-b">{ic("trash", 15)}<span class="dv-ell">最近删除</span></button>')
    t += tr(f'<button class="dv-tr-b"{g("tree-sync")}>{ic("refresh", 15)}<span class="dv-ell">本地同步</span><i class="dv-sy-dot warn"></i></button>',
            ' on' if on == 'sync' else '')
    t += (f'<div class="dv-hint"><b>{ic("lock", 13)}谁能查到</b>放进来的资料由<b>{HEAD}</b>（部门主管）审核，通过后只有你和主管能在助手里查到。</div></nav>')
    return t


def head(title, count, desc):
    return (f'<div class="dv-head"><img class="dvx-ic" src="/front/kb-doc.png" alt="" width="48" height="48"><div class="dv-head-t"><h1>{title}</h1>'
            f'<div class="dvx-meta"><span class="dvx-cnt">{count}</span><span class="dvx-desc">{desc}</span></div></div></div>')


def page(folders, on, hd, rest):
    return (f'<div class="dshell" style="width:1440px;height:900px">{top()}<main class="dshell-main"><div class="dv dvx"><div class="dv-body">'
            f'{tree(folders, on)}<div class="dv-rt">{hd}{rest}</div></div></div></main></div>')


def mine(folders):  # 「我的资料夹」最外层，在客户端里
    bar = (f'<div class="dvx-bar"><label class="dv-search">{ic("search", 18, 1.6)}<input placeholder="请输入搜索内容"></label><span class="dvx-acts">'
           f'<span class="dv-toggle"><button class="on">{ic("list", 16)}</button><button>{ic("grid", 16)}</button></span>'
           f'<button class="dvx-btn dv-sy-mgr"{g("sy-mgr")}>{ic("refresh", 15)}同步管理<i class="dv-sy-dot warn"></i></button>'
           '<button class="dvx-btn" disabled>批量删除</button><button class="dvx-btn" disabled>批量下载</button>'
           f'<button class="dvx-btn pri">上传文件</button></span></div>')
    rows = ('<div class="dv-row dv-hd dvx-r"><span class="dvx-ck"><input type="checkbox"></span><span>文件名称</span><span>上传日期</span><span>状态</span>'
            '<span class="dvx-scope">谁能查到</span><span>操作</span></div>')
    for name, n, tone in folders:
        k = KEY[name]
        sub = f'{n} 个文件' + (f' · {TONE_TEXT[tone]}' if tone else '')
        tog = (f'<button class="dv-sy-tog"{g("off-" + k)}>取消同步</button>' if tone
               else f'<button class="dv-sy-tog go"{g("go-" + k)}>{ic("refresh", 13)}同步到电脑</button>')
        rows += (f'<div class="dv-row dvx-r"><span class="dvx-ck"></span><div class="dv-c-name"><span class="dv-fold"{g("fold-" + k)}>{ic("folder", 16)}{mark(tone) if tone else ""}</span>'
                 f'<div class="dv-c-t"><span class="dv-c-n"><span class="dv-ell">{name}</span></span><span class="dv-sub"{g("sub-" + k)}>{sub}</span></div></div><span></span><span></span>'
                 f'<span class="dvx-scope">{tog}</span><span class="dvx-ops"><button>修改名称</button><button>移动</button><button>删除</button></span></div>')
    hd = head('<span class="dv-crumbs"><span>我的资料夹</span></span>', '0个文件', '自己的资料放这里：拖进来就上传，部门主管审核通过后入库')
    return page(folders, 'mine', hd, f'{bar}<div class="dv-rt-b"><div class="dv-mid"><div class="dv-list sc">{rows}</div></div></div>')


def sync(tab):  # SyncView.tsx，已经开启以后
    tabs = ''.join(f'<button class="{"on" if k == tab else ""}"{g("tab-" + k)}>{label}{"<i class=dv-sy-n>1</i>" if k == "log" else ""}</button>'
                   for k, label in [('folders', '同步的文件夹'), ('log', '同步记录'), ('settings', '设置')])
    body = (f'<div class="dv-sy-top"><span class="dv-sy-tabs">{tabs}</span><span class="dv-sy-top-a"><span class="dv-sy-st warn"><i></i><b>正在同步</b><span>· 内网直连</span></span>'
            f'<button class="dvx-btn"{g("pause")}>{ic("pause", 14)}暂停同步</button></span></div>'
            '<div class="dv-sy-cur"><span class="dv-ell">正在下载：标准规范/GB 150.3-2024 压力容器 第 3 部分.pdf</span><small>62% · 12.6 MB</small><i class="dv-prog"><i style="width:62%"></i></i></div>')
    if tab == 'folders':
        rows = ''
        for name, n, tone in AFTER + [(None, 1, 'ok')]:
            k = KEY.get(name, 'root')
            icon = ic('folder', 16) if name else ic('file', 16)
            rows += (f'<div class="dv-sy-row"><span class="dv-fold{"" if name else " plain"}">{icon}{mark(tone)}</span>'
                     f'<span class="dv-sy-row-t"><b class="dv-ell">{name or "不在任何文件夹里的文件"}</b><small class="{"warn" if tone == "warn" else ""}">{n} 个文件 · {TONE_TEXT[tone]}</small></span>'
                     f'<span class="dv-sy-row-a"><button{g("open-" + k)}>打开本地文件夹</button><button>在网页里打开</button><button{g("unsync-" + k)}>取消同步</button></span></div>')
        body += (f'<div class="dv-sy-rows">{rows}</div><div class="dv-sy-acts"><button class="dvx-btn">{ic("folderOpen", 15)}打开本地文件夹</button></div>')
    else:
        def item(name, text, tone, cls=''):
            return (f'<div class="dv-sy-row"><span class="dv-sy-ft">{tile(name)}{mark(tone)}</span><span class="dv-sy-row-t"><b class="dv-ell">{name}</b>'
                    f'<small class="{cls}">{text}</small></span></div>')
        body += (f'<div class="dv-sy-card"{g("skipped")}><h3>没同步上的<i class="dv-sy-n">1</i><button class="dv-link">再试一次</button></h3><div class="dv-sy-rows">'
                 + item('新农化工技术方案.docx', '文件加密了 · 被加密软件加过密，没上传。先解密再放进来 · 在 合同', 'warn', 'warn') + '</div></div><div class="dv-sy-rows">'
                 + item('GB 150.1-2024 压力容器 第 1 部分.pdf', '下载到电脑 · 14:32 · 在 标准规范', 'ok')
                 + item('2L 反应釜技术协议.docx', '上传了新版本 · 14:31 · 在 技术协议', 'ok')
                 + item('连续流装置报价明细.xlsx', '上传了 · 14:05 · 在 报价', 'ok')
                 + item('旧报价单.xlsx', '电脑上删了，这边放进最近删除 · 12-27 16:20 · 在 报价', 'ok') + '</div>')
    hd = head('本地同步', '186个文件', '把「我的资料夹」放一份到这台电脑上，两边互相跟着变；只在 RTQEN 客户端里有')
    return page(AFTER, 'sync', hd, f'<div class="dv-rt-b"><div class="dv-mid"><div class="dv-sy sc">{body}</div></div></div>')


FRAMES = {'sy-mine': mine(BEFORE), 'sy-mine2': mine(AFTER), 'sy-folders': sync('folders'), 'sy-log': sync('log')}

# ── 在浏览器里把算出来的样式写回元素上 ──
FREEZE = r"""
const PROPS = `display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-color border-right-color border-bottom-color border-left-color
border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius
background-color background-image background-size background-position background-repeat box-shadow opacity
color font-size font-weight font-style line-height letter-spacing text-align text-decoration-line text-transform text-overflow white-space word-break
font-variant-numeric overflow-x overflow-y flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content
justify-content justify-items justify-self column-gap row-gap grid-template-columns grid-template-rows grid-column-start grid-column-end
grid-row-start grid-row-end grid-auto-flow vertical-align object-fit visibility transform order`.split(/\s+/);
const INHERIT = new Set(`color font-size font-weight font-style line-height letter-spacing text-align text-transform white-space word-break font-variant-numeric visibility`.split(' '));
const SIDES = ['top', 'right', 'bottom', 'left'];
const ifr = document.createElement('iframe'); ifr.style.cssText = 'position:absolute;left:-9999px;width:800px;height:600px'; document.body.appendChild(ifr);
const idoc = ifr.contentDocument; idoc.open(); idoc.write('<!doctype html><body></body>'); idoc.close();
const base = {};
function defaults(tag) {  // 一个什么样式都没有的 div / svg / img 算出来是什么
  if (!base[tag]) {
    const e = tag === 'svg' ? idoc.createElementNS('http://www.w3.org/2000/svg', 'svg') : idoc.createElement(tag);
    idoc.body.appendChild(e);
    const cs = ifr.contentWindow.getComputedStyle(e), o = {};
    for (const p of PROPS) o[p] = cs.getPropertyValue(p);
    base[tag] = o; e.remove();
  }
  return base[tag];
}
function styleOf(cs, parentCs, tag, rootFont) {
  const d = defaults(tag), out = [];
  const spin = cs.getPropertyValue('animation-name') !== 'none';
  for (const p of PROPS) {
    const v = cs.getPropertyValue(p);
    if (p === 'transform' && spin) continue;
    const m = /^border-(top|right|bottom|left)-(color|style)$/.exec(p);
    if (m && cs.getPropertyValue(`border-${m[1]}-width`) === '0px') continue;
    if (INHERIT.has(p) ? (parentCs ? v === parentCs.getPropertyValue(p) : v === d[p]) : v === d[p]) continue;
    out.push([p, v]);
  }
  if (spin) out.push(['animation', 'comet-spin 1.4s linear infinite']);  // 界面上转的那个小箭头：教程里也转（global.css 里的转圈）
  const ff = cs.getPropertyValue('font-family');
  if (parentCs ? ff !== parentCs.getPropertyValue('font-family') : false) out.push(['font-family', ff === rootFont ? 'var(--font)' : ff]);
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
function pseudo(el, which, cs, rootFont) {
  const ps = getComputedStyle(el, which), c = ps.getPropertyValue('content');
  if (!c || c === 'none' || c === 'normal') return null;
  const n = document.createElement('div');
  n.setAttribute('style', short(styleOf(ps, cs, 'div', rootFont)));
  n.textContent = c.replace(/^"|"$/g, '');
  return n;
}
function copy(el, parentCs, rootFont) {
  const cs = getComputedStyle(el), tag = el.tagName.toLowerCase();
  if (tag === 'svg') {
    const n = el.cloneNode(true); n.removeAttribute('class');
    n.setAttribute('style', short(styleOf(cs, parentCs, 'svg', rootFont)));
    return n;
  }
  const n = document.createElement(tag === 'img' ? 'img' : 'div');
  if (tag === 'img') for (const a of ['src', 'width', 'height', 'alt']) if (el.hasAttribute(a)) n.setAttribute(a, el.getAttribute(a));
  const st = styleOf(cs, parentCs, tag === 'img' ? 'img' : 'div', rootFont);
  if (!parentCs) st.push(['font-family', 'var(--font)']);
  if (el.dataset.g) n.dataset.g = el.dataset.g;
  if (tag === 'input' && el.type === 'checkbox') {  // 系统画的勾选框：照着画一个空的
    n.setAttribute('style', short(st.filter(([k]) => !/^(border|background|padding)/.test(k)).concat([['border', '1px solid #8E8E93'], ['border-radius', '3px'], ['background-color', '#fff']])));
    return n;
  }
  if (tag === 'button' && !/flex|grid/.test(cs.display)) {  // 按钮自己会把字放在正中，换成普通的块以后要明说
    const i = st.findIndex(([k]) => k === 'display'), d = cs.display === 'block' ? 'flex' : 'inline-flex';
    if (i >= 0) st[i] = ['display', d]; else st.push(['display', d]);
    st.push(['align-items', 'center'], ['justify-content', cs.textAlign === 'left' || cs.textAlign === 'start' ? 'flex-start' : 'center']);
  }
  n.setAttribute('style', short(st));
  if (tag === 'input') {  // 没填字的搜索框：只剩那句灰色的提示
    const t = document.createElement('div');
    t.setAttribute('style', `color:${getComputedStyle(el, '::placeholder').color};white-space:nowrap;overflow:hidden`);
    t.textContent = el.placeholder; n.appendChild(t);
    return n;
  }
  const before = pseudo(el, '::before', cs, rootFont); if (before) n.appendChild(before);
  for (const c of el.childNodes) {
    if (c.nodeType === 3) { if (c.nodeValue.trim() || /\S/.test(c.nodeValue)) n.appendChild(document.createTextNode(c.nodeValue)); else if (c.nodeValue && cs.display.includes('inline')) n.appendChild(document.createTextNode(' ')); }
    else if (c.nodeType === 1) n.appendChild(copy(c, cs, rootFont));
  }
  const after = pseudo(el, '::after', cs, rootFont); if (after) n.appendChild(after);
  return n;
}
(async () => {
  const note = document.getElementById('note');
  try {
    await document.fonts.ready; await new Promise((r) => setTimeout(r, 600)); await document.fonts.ready;
    const out = {}, bad = [];
    for (const fr of document.querySelectorAll('.gfr')) {
      const root = fr.firstElementChild, r = root.getBoundingClientRect();
      if (Math.round(r.width) !== 1440 || Math.round(r.height) !== 900) bad.push(`${fr.dataset.frame} ${r.width}×${r.height}`);
      out[fr.dataset.frame] = copy(root, null, getComputedStyle(root).getPropertyValue('font-family')).outerHTML;
    }
    // 存之前先把写回样式后的画面并排摆出来，和上面带类名的原样对得上才算数
    const chk = document.getElementById('check');
    for (const [k, h] of Object.entries(out)) { const d = document.createElement('div'); d.className = 'gfr2'; d.dataset.frame = k; d.innerHTML = h; chk.appendChild(d); }
    // 每一段字在两边的位置要一样（差不到 1 像素）
    const texts = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), a = []; for (let t; (t = w.nextNode());) if (t.nodeValue.trim() && !t.parentElement.closest('svg')) { const r = document.createRange(); r.selectNodeContents(t); const b = r.getBoundingClientRect(), o = el.getBoundingClientRect(); a.push([t.nodeValue.trim(), b.left - o.left, b.top - o.top, b.width]); } return a; };
    for (const fr of document.querySelectorAll('.gfr')) {
      const a = texts(fr), b = texts(chk.querySelector(`[data-frame="${fr.dataset.frame}"]`)).filter(([t]) => !fr.querySelector(`input[placeholder="${t}"]`));
      if (a.length !== b.length) { bad.push(`${fr.dataset.frame} 字的段数不一样 ${a.length}/${b.length}`); continue; }
      a.forEach((x, i) => { const y = b[i], d = Math.max(Math.abs(x[1] - y[1]), Math.abs(x[2] - y[2]), Math.abs(x[3] - y[3])); if (x[0] !== y[0] || d > 1) bad.push(`${fr.dataset.frame}「${x[0]}」差 ${d.toFixed(1)}`); });
    }
    const res = await fetch('/save', { method: 'POST', body: JSON.stringify(out) });
    note.textContent = (res.ok ? '存好了：' + (await res.text()) : '没存上') + (bad.length ? '；要看一下：' + bad.join('、') : '');
    note.dataset.done = res.ok ? '1' : '0';
  } catch (e) { note.textContent = '出错了：' + e.message; note.dataset.done = '0'; }
})();
"""


def source():
    css = '\n'.join(open(os.path.join(WEB, 'src/styles', n + '.css'), encoding='utf-8').read() for n in CSS)
    frames = ''.join(f'<h2>{k}</h2><div class="gfr" data-frame="{k}">{v}</div>' for k, v in FRAMES.items())
    return ('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>教程画面：本地同步</title><style>' + css + '</style>'
            # 页面本身可以滚（界面的 html, body 是定高的）；每张画面占自己的 1440 × 900
            '<style>html,body{height:auto;overflow:auto}body{padding:16px;background:#888}h2{font:600 14px sans-serif;color:#fff;margin:18px 0 8px}'
            '.gfr,.gfr2{width:1440px;height:900px;position:relative;overflow:hidden}#note{position:sticky;top:0;z-index:9;background:#111;color:#fff;padding:8px 12px;font:14px sans-serif}'
            ':root{--font:"Inter","Noto Sans SC",-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}</style></head>'
            f'<body><div id="note">正在生成…</div>{frames}<h2>写回样式以后（存进 syncFrames.ts 的就是这些）</h2><div id="check"></div><script>{FREEZE}</script></body></html>')


def write(frames):
    lines = [
        '// 使用教程「把文件夹同步到电脑」那一章的画面：照真界面（FilesPage / SyncView / DriveShell）的结构和样式生成的 1440 × 900 静态画面。',
        '// 生成器是 web/scripts/guide-sync-frames.py，这里不手改；界面改了重新生成。只在 RTQEN 桌面客户端里看得到这一章，所以单独一个包。',
        '/* eslint-disable */',
        'export const FRAMES: Record<string, string> = {',
    ] + [f'  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},' for k, v in frames.items()] + ['};', '']
    open(OUT, 'w', encoding='utf-8').write('\n'.join(lines))
    return f'{len(frames)} 张，{os.path.getsize(OUT) // 1024} KB'


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, kind='text/plain; charset=utf-8'):
        self.send_response(code); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/':
            return self.send(200, source().encode('utf-8'), 'text/html; charset=utf-8')
        full = os.path.normpath(os.path.join(WEB, 'public', path.lstrip('/')))
        if (path.startswith('/fonts/') or path.startswith('/front/')) and full.startswith(os.path.join(WEB, 'public') + os.sep) and os.path.isfile(full):
            kind = {'.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css'}.get(os.path.splitext(full)[1], 'application/octet-stream')
            return self.send(200, open(full, 'rb').read(), kind)
        self.send(404, b'')

    def do_POST(self):
        if self.path != '/save':
            return self.send(404, b'')
        got = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
        if set(got) != set(FRAMES):
            return self.send(400, '画面不全'.encode('utf-8'))
        self.send(200, write({k: got[k] for k in FRAMES}).encode('utf-8'))


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f'用浏览器打开 http://127.0.0.1:{port}/ ，页面显示「存好了」以后按 Ctrl+C 停掉')
    HTTPServer(('127.0.0.1', port), H).serve_forever()
