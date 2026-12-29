"""逐页设计的 PPT（「做 PPT」工具的「自由设计」用）：模型把每一页画成 SVG，这里检查、统一加标题和页脚、导出成可编辑的 PPT。

    import htslides
    r = htslides.run(spec, 'out/方案.pptx')               # 只检查；全部通过就顺手导出
    r = htslides.run(spec, 'out/方案.pptx', final=True)   # 最后一次：没通过的页换成固定版式，一定导出
    htslides.sample('out/样页.pptx')                      # 模板库里的缩略图用
    htslides.preview(spec, 3, 12)                         # 做的过程中给人看的一页（spec 里只放这一页）：返回加好标题页脚的 SVG

检查和导出用的是 PPT Master（MIT 许可，Copyright (c) 2025-2026 Hugo He，https://github.com/hugohe3/ppt-master），
原样放在 /opt/ppt-master/skills/ppt-master：它的检查程序量每行字有没有超出卡片和画布，转换程序把 SVG 转成 PowerPoint 里的文本框和形状。

这里自己加的三件事：
1. 标题、页脚、页码由这里统一画（封面、过渡页、结尾除外），模型只画中间的内容区，全篇写法一致；
2. 查模型有没有自己编内容：页面上出现了给定文字里没有的数字、句子、邮箱网址，算问题，要改掉；
3. 改了几轮还不过的页，用固定版式排出来（_fallback），内容不丢。

spec：
    {"design": {"bg": "#F8FAFC", "dark": ..., "primary": ..., "accent": ..., "text": ..., "muted": ..., "soft": ..., "line": ...},
     "deck": "页脚左边写的名字",
     "pages": [{"type": "cover", "title": "...", "subtitle": "...", ...和 htdeck 的 pages 一样..., "svg": "<svg ...>...</svg>"}, ...]}
返回：{"built": 导出了没有, "slides": 页数, "problems": {"3": ["第 3 页要改的问题", ...]}, "fallback": [用了固定版式的页码]}
"""
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

# 目录要照它仓库的层级放（…/skills/ppt-master）：它把这个目录往上两级当成自己的仓库，运行目录在那下面时会把项目建到「仓库」的 projects/ 里。
# 直接放在 /opt/ppt-master 的话往上两级是根目录，项目就建到了 /projects（只读，而且每次同名）。
ROOT = "/opt/ppt-master/skills/ppt-master"
SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)

W, H = 1280, 720
X0, X1 = 80, 1200             # 左右边界
TOP, BOTTOM = 150, 640        # 内容区上下沿（上面是标题，下面是页脚）
FONT = "Microsoft YaHei"
DEFAULT = {"bg": "#F8FAFC", "dark": "#1E293B", "primary": "#0F4C81", "accent": "#F59E0B",
           "text": "#334155", "muted": "#64748B", "soft": "#E8EEF4", "line": "#D5DEE8"}
ROLES = {"cover": "cover", "toc": "toc", "section": "section", "end": "ending"}
FREE = ("cover", "section", "end")       # 这几种整页由模型画，不加标题和页脚
MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp"}


def _q(tag):
    return "{%s}%s" % (SVG_NS, tag)


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


# ───────────────────────── 量字 ─────────────────────────

def _cw(ch):
    """一个字占几个字号宽（和检查程序的算法接近，略偏大，留余量）。"""
    o = ord(ch)
    if o >= 0x2E80 or ch in "，。；：、！？（）《》「」“”‘’—…℃":
        return 1.0
    if ch == " " or ch in "il.,:;'|!":
        return 0.32
    if ch.isupper() or ch in "mwMW%@":
        return 0.72
    return 0.6


def _width(text, size):
    return sum(_cw(c) for c in str(text)) * size


def _wrap(text, size, width, max_lines=99):
    """按宽度折行；超过 max_lines 的截掉，末尾加省略号。"""
    lines, cur, cur_w = [], "", 0.0
    for ch in str(text).replace("\n", " "):
        w = _cw(ch) * size
        if cur and cur_w + w > width:
            lines.append(cur)
            cur, cur_w = "", 0.0
        cur += ch
        cur_w += w
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        last = lines[-1]
        while last and _width(last + "…", size) > width:
            last = last[:-1]
        lines[-1] = last + "…"
    return lines or [""]


def _fit_size(text, width, big, small):
    """一行写得下的最大字号（big 到 small 之间）。"""
    size = big
    while size > small and _width(text, size) > width:
        size -= 1
    return size


# ───────────────────────── 读模型画的页 ─────────────────────────

def _load(svg):
    """返回 (根元素, None)，或 (None, 问题)。"""
    s = str(svg or "").strip()
    m = re.search(r"<svg\b.*</svg>", s, re.S)
    if not m:
        return None, "没有画出完整的 SVG（要以 <svg 开头、</svg> 结尾）"
    s = m.group(0)
    head = s[:s.find(">") + 1]
    if "xmlns=" not in head:
        s = s.replace("<svg", '<svg xmlns="%s"' % SVG_NS, 1)
    try:
        root = ET.fromstring(s)
    except ET.ParseError as e:
        return None, "不是合法的 XML：%s（检查标签有没有闭合，文字里的 & 要写成 &amp;，< 要写成 &lt;）" % e
    if root.tag != _q("svg"):
        return None, "根元素不是 <svg>"
    return root, None


def _texts(root):
    """页面上每个 <text> 的 (文字, y)。"""
    out = []
    for t in root.iter(_q("text")):
        s = "".join(t.itertext()).strip()
        if s:
            try:
                y = float(t.get("y") or 0)
            except ValueError:
                y = 0.0
            out.append((s, y))
    return out


NUM = re.compile(r"\d+(?:[.,]\d+)*")
LINK = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+|https?://\S+|www\.\S+", re.I)


def _nums(s):
    return {x.replace(",", "") for x in NUM.findall(str(s))}


def _cjk(s):
    return [c for c in str(s) if "\u4e00" <= c <= "\u9fff"]


def _bigrams(s):
    c = _cjk(s)
    return {c[i] + c[i + 1] for i in range(len(c) - 1)}


def given_texts(page):
    """这一页给了哪些文字（标题、副标题、要点、每栏、数字、表格的每一格）。"""
    out = [page.get("title") or "", page.get("subtitle") or ""]
    out += [str(b) for b in page.get("bullets") or []]
    for it in page.get("items") or []:
        out += [str(it.get("title") or ""), str(it.get("text") or "")] if isinstance(it, dict) else [str(it)]
    for it in page.get("numbers") or []:
        if isinstance(it, dict):
            out += [str(it.get("value") or ""), str(it.get("label") or "")]
    for row in page.get("rows") or []:
        out += [str(c) for c in row]
    return [x for x in out if x.strip()]


def _own_problems(root, page):
    """PPT Master 的检查程序不管的几件事：编内容、画进了标题区和页脚区、照片的位置。"""
    probs = []
    given = " ".join(given_texts(page))
    ok_nums = _nums(given) | {str(i) for i in range(0, 21)} | {"%02d" % i for i in range(0, 21)}
    ok_grams = _bigrams(given)
    texts = _texts(root)
    bad_nums, bad_lines, bad_links = [], [], []
    for s, _ in texts:
        for n in sorted(_nums(s) - ok_nums):
            if n not in bad_nums:
                bad_nums.append(n)
        for m in LINK.findall(s):
            if m.lower() not in given.lower():
                bad_links.append(m)
        grams = _bigrams(s)
        if len(_cjk(s)) >= 6 and grams and len(grams & ok_grams) / len(grams) < 0.5:
            bad_lines.append(s[:24])
    if bad_nums:
        probs.append("页面上出现了给定文字里没有的数字：%s。只能用给定的文字，数字不能改、不能自己加：删掉，或改回原文" % "、".join(bad_nums[:8]))
    if bad_lines:
        probs.append("这几行字不是给定的文字（不能自己编内容）：%s。删掉，或换成给定的文字" % "；".join("「%s」" % x for x in bad_lines[:5]))
    if bad_links:
        probs.append("页面上出现了给定文字里没有的邮箱或网址：%s。删掉" % "、".join(bad_links[:4]))
    if page.get("type") not in FREE:
        high = [s[:16] for s, y in texts if 0 < y < TOP - 10]
        low = [s[:16] for s, y in texts if y > BOTTOM + 12]
        if high:
            probs.append("标题区（y 小于 %d）由系统画，不要在那里写字：%s。把内容放到 y=%d 到 y=%d 之间" % (TOP, "；".join("「%s」" % x for x in high[:3]), TOP, BOTTOM))
        if low:
            probs.append("页脚区（y 大于 %d）由系统画页码，不要在那里写字：%s。把内容放到 y=%d 到 y=%d 之间" % (BOTTOM, "；".join("「%s」" % x for x in low[:3]), TOP, BOTTOM))
    if page.get("image") and _photo_slot(root) is None:
        probs.append('这一页有一张照片：要画一个 <rect id="photo" x="" y="" width="" height="" .../> 留出照片的位置（系统会把照片放进去），宽和高都不小于 200')
    return probs


def _photo_slot(root):
    for el in root.iter(_q("rect")):
        if el.get("id") == "photo":
            try:
                if float(el.get("width") or 0) >= 200 and float(el.get("height") or 0) >= 200:
                    return el
            except ValueError:
                return None
    return None


# ───────────────────────── 统一的标题、页脚、照片 ─────────────────────────

def _sub(parent, tag, text=None, **attrs):
    el = ET.SubElement(parent, _q(tag))
    for k, v in attrs.items():
        el.set(k.replace("__", ":").replace("_", "-"), str(v))
    if text is not None:
        el.text = str(text)
    return el


def _dress(root, page, n, total, design, deck):
    """把模型画的页整理成最后的样子：根元素写对、放照片、加标题和页脚。"""
    ptype = page.get("type") or "list"
    root.set("viewBox", "0 0 %d %d" % (W, H))
    root.attrib.pop("width", None)
    root.attrib.pop("height", None)
    root.set("lang", "zh-CN")
    root.set("data-pptx-page-role", ROLES.get(ptype, "content"))
    root.set("font-family", FONT)

    if page.get("image"):
        slot = _photo_slot(root)
        path = str(page["image"])
        mime = MIME.get(os.path.splitext(path)[1].lower())
        if slot is not None and mime and os.path.isfile(path):
            with open(path, "rb") as f:
                data = base64.b64encode(f.read()).decode()
            keep = {k: slot.get(k) for k in ("x", "y", "width", "height")}
            slot.attrib.clear()
            slot.tag = _q("image")
            slot.set("id", "photo")
            for k, v in keep.items():
                slot.set(k, v)
            slot.set("href", "data:%s;base64,%s" % (mime, data))
            slot.set("preserveAspectRatio", "xMidYMid slice")

    if ptype in FREE:
        return root
    title = (page.get("title") or "").strip()
    sub = (page.get("subtitle") or "").strip()
    if title:
        size = _fit_size(title, X1 - X0 - 30, 34, 22)
        if _width(title, size) > X1 - X0 - 30:
            title = _wrap(title, size, X1 - X0 - 30, 1)[0]
        g = _sub(root, "g", id="sys-title", data_pptx_bounds="%d 56 %d %d" % (X0, X1 - X0, 82 if sub else 58))
        _sub(g, "rect", x=X0, y=64, width=6, height=42, fill=design["primary"])
        _sub(g, "text", title, x=X0 + 22, y=98, font_size=size, font_weight="bold", fill=design["dark"])
        if sub:
            s2 = _wrap(sub, 16, X1 - X0 - 30, 1)[0]
            _sub(g, "text", s2, x=X0 + 22, y=128, font_size=16, fill=design["muted"])
    g = _sub(root, "g", id="sys-footer", data_pptx_bounds="%d 662 %d 40" % (X0, X1 - X0))
    _sub(g, "rect", x=X0, y=664, width=X1 - X0, height=1, fill=design["line"])
    # 页脚用 16 像素（12 磅）：检查程序要求一页里小于 12 磅的字不能过半，字少的页不能被页脚拖下去
    if deck:
        _sub(g, "text", _wrap(deck, 16, 720, 1)[0], x=X0, y=692, font_size=16, fill=design["muted"])
    _sub(g, "text", "%d / %d" % (n, total), x=X1, y=692, font_size=16, fill=design["muted"], text_anchor="end")
    return root


def _tostring(root):
    return ET.tostring(root, encoding="unicode")


# ───────────────────────── 固定版式（模型画不出来时用） ─────────────────────────

def _fallback(page, design):
    """按页面类型排一页最朴素但不会出错的版式。只画内容区，标题和页脚照旧由 _dress 加。"""
    d = design
    ptype = page.get("type") or "list"
    out = ['<svg xmlns="%s" viewBox="0 0 %d %d">' % (SVG_NS, W, H)]

    def text(x, y, lines, size, fill, bold=False, anchor=None):
        attr = ' font-weight="bold"' if bold else ""
        if anchor:
            attr += ' text-anchor="%s"' % anchor
        body = _esc(lines[0]) + "".join('<tspan x="%d" dy="%d">%s</tspan>' % (x, round(size * 1.5), _esc(l)) for l in lines[1:])
        return '<text x="%d" y="%d" font-size="%d" fill="%s"%s>%s</text>' % (x, y, size, fill, attr, body)

    if ptype in FREE:
        dark = ptype != "section"
        bg = d["dark"] if dark else d["primary"]
        out.append('<rect x="0" y="0" width="%d" height="%d" fill="%s"/>' % (W, H, bg))
        out.append('<rect id="deco-bar" data-pptx-role="decoration" x="%d" y="250" width="72" height="8" fill="%s"/>' % (X0, d["accent"]))
        title = (page.get("title") or ("谢谢" if ptype == "end" else "")).strip()
        size = 56
        lines = _wrap(title, size, 1000, 2)
        if len(lines) > 1:
            size = 44
            lines = _wrap(title, size, 1000, 2)
        h = round(size * 1.5 * len(lines))
        out.append('<g id="title" data-pptx-bounds="%d 280 1040 %d">%s</g>' % (X0, h + 20, text(X0, 280 + size, lines, size, "#FFFFFF", True)))
        sub = (page.get("subtitle") or "").strip()
        if sub:
            y = 280 + h + 40
            sl = _wrap(sub, 24, 1000, 2)
            out.append('<g id="subtitle" data-pptx-bounds="%d %d 1040 %d">%s</g>' % (X0, y, 36 * len(sl) + 10, text(X0, y + 26, sl, 24, d["soft"])))
        out.append("</svg>")
        return "".join(out)

    out.append('<rect x="0" y="0" width="%d" height="%d" fill="%s"/>' % (W, H, d["bg"]))
    room_h = BOTTOM - TOP

    if ptype == "table" and page.get("rows"):
        rows = [[str(c) for c in r] for r in page["rows"]]
        cols = max(len(r) for r in rows)
        rows = [r + [""] * (cols - len(r)) for r in rows]
        cw = (X1 - X0) / cols
        size = 18
        while size > 16 and any(_width(c, size) > cw - 28 for r in rows for c in r):
            size -= 1                                  # 检查程序要求正文不小于 12 磅（16 像素）
        lh = round(size * 1.5)
        per = 2 if len(rows) * (2 * lh + 16) <= room_h else 1         # 每格最多写几行，写不下的截断加省略号
        rows = rows[:max(2, room_h // (lh + 12))]
        wrapped = [[_wrap(c, size, cw - 28, per) for c in r] for r in rows]
        heights = [max(len(c) for c in r) * lh + 16 for r in wrapped]
        scale = min(1.5, room_h / sum(heights))       # 行少就把行拉高一些
        heights = [int(h * scale) if scale > 1 else h for h in heights]
        y = TOP
        for ri, r in enumerate(wrapped):
            if y + heights[ri] > BOTTOM + 2:
                break
            fill = d["primary"] if ri == 0 else (d["soft"] if ri % 2 == 0 else "#FFFFFF")
            color = "#FFFFFF" if ri == 0 else d["text"]
            cells = "".join(text(round(X0 + ci * cw + 14), y + (heights[ri] - len(c) * lh) // 2 + size, c, size, color, ri == 0 or ci == 0)
                            for ci, c in enumerate(r))
            out.append('<g id="row-%d" data-pptx-bounds="%d %d %d %d"><rect x="%d" y="%d" width="%d" height="%d" fill="%s"/>%s</g>'
                       % (ri + 1, X0, y, X1 - X0, heights[ri], X0, y, X1 - X0, heights[ri], fill, cells))
            y += heights[ri]
        out.append("</svg>")
        return "".join(out)

    if ptype in ("items", "num"):
        cards = []
        for it in (page.get("numbers") if ptype == "num" else page.get("items")) or []:
            if isinstance(it, dict):
                cards.append((str(it.get("value") or it.get("title") or ""), str(it.get("label") or it.get("text") or "")))
        cards = cards[:6]
        if cards:
            per = len(cards) if len(cards) <= 3 else (len(cards) + 1) // 2
            nrows = (len(cards) + per - 1) // per
            gap = 24
            cw = (X1 - X0 - gap * (per - 1)) / per
            big = 44 if ptype == "num" else 24
            ch = 200 if nrows == 1 else 190
            y0 = TOP + (room_h - (ch * nrows + gap * (nrows - 1))) // 2
            for i, (head, body) in enumerate(cards):
                x = round(X0 + (i % per) * (cw + gap))
                y = y0 + (i // per) * (ch + gap)
                hs = _fit_size(head, cw - 48, big, 18)
                hl = _wrap(head, hs, cw - 48, 1)
                bl = _wrap(body, 17, cw - 48, 3) if body else []
                parts = ['<rect x="%d" y="%d" width="%d" height="%d" rx="10" fill="%s"/>' % (x, y, round(cw), ch, d["soft"]),
                         '<rect x="%d" y="%d" width="%d" height="5" fill="%s"/>' % (x, y, round(cw), d["primary"]),
                         text(x + 24, y + 36 + hs, hl, hs, d["primary"], True)]
                if bl:
                    parts.append(text(x + 24, y + 36 + hs + 40, bl, 17, d["text"]))
                out.append('<g id="card-%d" data-pptx-bounds="%d %d %d %d">%s</g>' % (i + 1, x, y, round(cw), ch, "".join(parts)))
            out.append("</svg>")
            return "".join(out)

    # 要点、目录、图文，以及上面排不了的
    lines = [str(b) for b in page.get("bullets") or []]
    for it in page.get("items") or []:
        if isinstance(it, dict):
            lines.append(" ".join(x for x in (str(it.get("title") or ""), str(it.get("text") or "")) if x))
    for it in page.get("numbers") or []:
        if isinstance(it, dict):
            lines.append("%s　%s" % (it.get("label") or "", it.get("value") or ""))
    lines = [l for l in lines if l.strip()][:8]
    photo = bool(page.get("image"))
    tw = 560 if photo else X1 - X0
    size = 24
    while True:
        blocks = [_wrap(l, size, tw - 40, 3) for l in lines]
        total = sum(len(b) * round(size * 1.5) + 22 for b in blocks)
        if total <= room_h or size <= 16:
            break
        size -= 1
    y = TOP + max(0, (room_h - total) // 2) if lines else TOP
    for i, b in enumerate(blocks):
        h = len(b) * round(size * 1.5)
        if y + h > BOTTOM + 2:
            break
        out.append('<g id="line-%d" data-pptx-bounds="%d %d %d %d"><rect x="%d" y="%d" width="10" height="10" fill="%s"/>%s</g>'
                   % (i + 1, X0, y, tw, h + 6, X0, y + round(size * 0.55), d["accent"], text(X0 + 34, y + size, b, size, d["text"])))
        y += h + 22
    if photo:
        out.append('<g id="photo-box" data-pptx-bounds="680 %d 520 %d"><rect id="photo" x="680" y="%d" width="520" height="%d" fill="%s"/></g>'
                   % (TOP + 20, room_h - 40, TOP + 20, room_h - 40, d["soft"]))
    out.append("</svg>")
    return "".join(out)


# ───────────────────────── PPT Master ─────────────────────────

def _pm(script, *args, cwd=None):
    p = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", script), *args], cwd=cwd, capture_output=True, text=True, timeout=100)
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def _file_name(i, page):
    return "%02d_%s.svg" % (i, ROLES.get(page.get("type") or "", "content"))


def _write(project, pages, svgs):
    d = os.path.join(project, "svg_output")
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    names = {}
    for i, pg in enumerate(pages, 1):
        if i in svgs:
            names[_file_name(i, pg)] = i
            with open(os.path.join(d, _file_name(i, pg)), "w", encoding="utf-8") as f:
                f.write(svgs[i])
    return names


def _blocking(project, names):
    """跑 PPT Master 的检查程序，返回 {页码: [不改就导不出去的问题]}；对不上页的记在 0 下。"""
    report = os.path.join(project, "validation", "svg_quality_report.json")
    if os.path.exists(report):
        os.remove(report)
    code, log = _pm("svg_quality_checker.py", project, "--quick-generate", "--receipt", "json")
    if not os.path.exists(report):
        raise RuntimeError("检查程序没跑起来：" + log[-600:])
    with open(report, encoding="utf-8") as f:
        rep = json.load(f)
    out = {}
    for it in rep.get("categories", {}).get("blocking", {}).get("issues", []):
        msg = str(it.get("message") or "").strip()
        if msg:
            out.setdefault(names.get(it.get("file") or "", 0), []).append(msg)
    return out


def ready():
    """这套东西装全了没有（PPT Master 的程序和它要的库）。没装全就报错，调用方据此不走自由设计。"""
    import importlib.util
    missing = [m for m in ("pptx", "xlsxwriter", "pathops", "uharfbuzz", "yaml") if importlib.util.find_spec(m) is None]
    if missing:
        raise RuntimeError("缺这几个库：" + "、".join(missing))
    for f in ("scripts/project_manager.py", "scripts/svg_quality_checker.py", "scripts/svg_to_pptx.py", "LICENSE", "SKILL.md"):
        if not os.path.isfile(os.path.join(ROOT, f)):
            raise RuntimeError("PPT Master 不完整，缺 " + f)
    return True


def _design(spec):
    design = dict(DEFAULT)
    design.update({k: v for k, v in (spec.get("design") or {}).items() if isinstance(v, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", v)})
    return design


def preview(spec, n, total):
    """做的过程中给人看的一页：和最后导出时一样加标题、页脚，返回 {"svg", "fallback"}。
    spec["pages"] 里只放这一页；n、total 是它的页码和总页数。没画出来、读不了的用固定版式（fallback 为真）。
    照片不放进去（一张图几兆，传不动），只在留的位置上写「照片」。"""
    design = _design(spec)
    page = dict((spec.get("pages") or [{}])[0])
    photo = bool(page.pop("image", None))
    root, fallback = None, False
    if page.get("svg"):
        root, _ = _load(page["svg"])
    if root is None:
        fallback = True
        root, err = _load(_fallback(dict(page, image="x") if photo else page, design))
        if root is None:
            raise RuntimeError("固定版式读不了：" + str(err))
    root = _dress(root, page, n, total, design, str(spec.get("deck") or "").strip())
    slot = _photo_slot(root) if photo else None
    if slot is not None:
        try:
            x, y, w, h = (float(slot.get(k) or 0) for k in ("x", "y", "width", "height"))
            _sub(root, "text", "照片", x=round(x + w / 2), y=round(y + h / 2 + 8), font_size=22, fill=design["muted"], text_anchor="middle")
        except ValueError:
            pass
    return {"svg": _tostring(root), "fallback": fallback}


def run(spec, out, final=False):
    design = _design(spec)
    pages = spec.get("pages") or []
    total = len(pages)
    deck = str(spec.get("deck") or "").strip()
    if total == 0:
        raise ValueError("没有页面")

    problems, svgs = {}, {}

    def dress(i, pg, svg):
        root, err = _load(svg)
        if root is None:
            return None, [err]
        own = _own_problems(root, pg)
        return _tostring(_dress(root, pg, i, total, design, deck)), own

    for i, pg in enumerate(pages, 1):
        if not pg.get("svg"):
            problems[i] = ["这一页没有画出来"]
            continue
        svg, own = dress(i, pg, pg["svg"])
        if svg is not None:
            svgs[i] = svg
        if own:
            problems[i] = own

    work = tempfile.mkdtemp(prefix="deck-", dir=os.getcwd())
    try:
        # --dir 写明建在这次的临时目录里，不靠它自己猜
        code, log = _pm("project_manager.py", "init", "deck", "--quick-generate", "--dir", os.path.join(work, "projects"), cwd=work)
        m = re.search(r"Project created: (.+)", log)
        if not m:
            raise RuntimeError("PPT Master 建项目失败：" + log[-600:])
        project = m.group(1).strip()
        if not os.path.abspath(project).startswith(os.path.abspath(work) + os.sep):
            raise RuntimeError("PPT Master 把项目建到了临时目录外面：" + project)
        if svgs:
            for i, msgs in _blocking(project, _write(project, pages, svgs)).items():
                problems.setdefault(i, []).extend(msgs)

        result = {"built": False, "slides": total, "fallback": [],
                  "problems": {str(i): v[:10] for i, v in sorted(problems.items())}}
        bad = [k for k in problems if k > 0]          # 0：对不上具体哪一页的（比如缺页），页补齐了就没有了
        if bad and not final:
            return result
        if bad:
            for i in bad:
                svgs[i], _ = dress(i, pages[i - 1], _fallback(pages[i - 1], design))
                result["fallback"].append(i)
            again = _blocking(project, _write(project, pages, svgs))
            if again:
                raise RuntimeError("固定版式也没通过检查：" + json.dumps(again, ensure_ascii=False)[:800])

        code, log = _pm("project_manager.py", "quick-verify", project)
        if not re.search(r"^status: passed", log, re.M):
            raise RuntimeError("导出前的总检查没过：" + log[-800:])
        code, log = _pm("svg_to_pptx.py", project, "--publish-draft")
        m = re.search(r"\[PPTX\] (.+)", log)
        if not m or not os.path.isfile(m.group(1).strip()):
            raise RuntimeError("转成 PPT 失败：" + log[-800:])
        os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
        shutil.copy(m.group(1).strip(), out)
        result["built"] = True
        return result
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ───────────────────────── 样页（模板库里的缩略图） ─────────────────────────

def _svg(role, body):
    return '<svg xmlns="%s" viewBox="0 0 1280 720" lang="zh-CN" data-pptx-page-role="%s" font-family="%s">%s</svg>' % (SVG_NS, role, FONT, body)


SAMPLE = [
    {"type": "cover", "title": "2 L 高压反应釜技术方案", "subtitle": "方案汇报 · 示例", "svg": _svg("cover", """
<rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
<rect id="deco-side" data-pptx-role="decoration" x="80" y="150" width="6" height="420" fill="#0F4C81"/>
<g id="title" data-pptx-bounds="110 230 620 190">
  <text x="110" y="290" font-size="52" font-weight="bold" fill="#1E293B">2 L 高压反应釜<tspan x="110" dy="72">技术方案</tspan></text>
  <rect x="110" y="392" width="96" height="6" fill="#F59E0B"/>
</g>
<g id="subtitle" data-pptx-bounds="110 430 620 50">
  <text x="110" y="462" font-size="24" fill="#64748B">方案汇报 · 示例</text>
</g>
<g id="vessel" data-pptx-bounds="850 130 260 470">
  <rect x="965" y="130" width="30" height="50" fill="#1E293B"/>
  <circle cx="980" cy="130" r="16" fill="#F59E0B"/>
  <rect x="890" y="180" width="180" height="36" rx="8" fill="#1E293B"/>
  <rect x="905" y="216" width="150" height="300" rx="22" fill="#0F4C81"/>
  <rect x="925" y="240" width="18" height="250" rx="9" fill="#3B76AB"/>
  <rect x="872" y="290" width="33" height="56" rx="6" fill="#1E293B"/>
  <rect x="1055" y="290" width="33" height="56" rx="6" fill="#1E293B"/>
  <rect x="880" y="516" width="200" height="34" fill="#1E293B"/>
  <rect x="855" y="550" width="250" height="40" rx="6" fill="#0F4C81"/>
</g>""")},
    {"type": "num", "title": "主要设计参数", "numbers": [{"value": "2 L", "label": "有效容积"}, {"value": "10 MPa", "label": "设计压力"},
                                                     {"value": "250 ℃", "label": "设计温度"}, {"value": "316L", "label": "接液材质"}], "svg": _svg("content", """
<rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
<g id="card-1" data-pptx-bounds="80 250 262 240">
  <rect x="80" y="250" width="262" height="240" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="80" y="250" width="262" height="6" fill="#0F4C81"/>
  <circle cx="211" cy="318" r="30" fill="#E8EEF4"/>
  <rect x="197" y="302" width="28" height="32" rx="4" fill="none" stroke="#0F4C81" stroke-width="3"/>
  <text x="211" y="392" font-size="18" fill="#64748B" text-anchor="middle">有效容积</text>
  <text x="211" y="446" font-size="40" font-weight="bold" fill="#0F4C81" text-anchor="middle">2 L</text>
</g>
<g id="card-2" data-pptx-bounds="366 250 262 240">
  <rect x="366" y="250" width="262" height="240" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="366" y="250" width="262" height="6" fill="#0F4C81"/>
  <circle cx="497" cy="318" r="30" fill="#E8EEF4"/>
  <circle cx="497" cy="318" r="16" fill="none" stroke="#0F4C81" stroke-width="3"/>
  <line x1="497" y1="318" x2="507" y2="308" stroke="#0F4C81" stroke-width="3"/>
  <text x="497" y="392" font-size="18" fill="#64748B" text-anchor="middle">设计压力</text>
  <text x="497" y="446" font-size="40" font-weight="bold" fill="#0F4C81" text-anchor="middle">10 MPa</text>
</g>
<g id="card-3" data-pptx-bounds="652 250 262 240">
  <rect x="652" y="250" width="262" height="240" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="652" y="250" width="262" height="6" fill="#0F4C81"/>
  <circle cx="783" cy="318" r="30" fill="#E8EEF4"/>
  <rect x="779" y="300" width="8" height="26" rx="4" fill="#0F4C81"/>
  <circle cx="783" cy="332" r="8" fill="#0F4C81"/>
  <text x="783" y="392" font-size="18" fill="#64748B" text-anchor="middle">设计温度</text>
  <text x="783" y="446" font-size="40" font-weight="bold" fill="#0F4C81" text-anchor="middle">250 ℃</text>
</g>
<g id="card-4" data-pptx-bounds="938 250 262 240">
  <rect x="938" y="250" width="262" height="240" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="938" y="250" width="262" height="6" fill="#F59E0B"/>
  <circle cx="1069" cy="318" r="30" fill="#E8EEF4"/>
  <polygon points="1069,300 1085,309 1085,327 1069,336 1053,327 1053,309" fill="none" stroke="#0F4C81" stroke-width="3"/>
  <text x="1069" y="392" font-size="18" fill="#64748B" text-anchor="middle">接液材质</text>
  <text x="1069" y="446" font-size="40" font-weight="bold" fill="#0F4C81" text-anchor="middle">316L</text>
</g>""")},
    {"type": "items", "title": "结构特点", "items": [{"title": "快开式釜盖", "text": "卡箍结构，拆装不用工具"}, {"title": "磁力搅拌", "text": "静密封，无泄漏"},
                                                 {"title": "预留接口", "text": "测温、测压、进料、排气"}], "svg": _svg("content", """
<rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
<g id="diagram" data-pptx-bounds="80 180 420 430">
  <rect x="80" y="180" width="420" height="430" rx="12" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="170" y="240" width="240" height="30" rx="4" fill="#0F4C81"/>
  <rect x="180" y="270" width="220" height="220" rx="8" fill="#E8EEF4" stroke="#0F4C81" stroke-width="3"/>
  <rect x="284" y="270" width="12" height="180" fill="#0F4C81"/>
  <rect x="248" y="310" width="84" height="12" fill="#0F4C81"/>
  <rect x="248" y="360" width="84" height="12" fill="#0F4C81"/>
  <rect x="248" y="410" width="84" height="12" fill="#0F4C81"/>
  <rect x="170" y="490" width="240" height="26" fill="#0F4C81"/>
  <rect x="170" y="516" width="240" height="14" fill="#1E293B"/>
  <circle cx="290" cy="255" r="7" fill="#F59E0B"/>
  <circle cx="332" cy="366" r="7" fill="#F59E0B"/>
  <circle cx="400" cy="300" r="7" fill="#F59E0B"/>
</g>
<g id="point-1" data-pptx-bounds="540 190 660 110">
  <rect x="540" y="190" width="660" height="110" rx="10" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="540" y="190" width="6" height="110" fill="#F59E0B"/>
  <text x="572" y="236" font-size="24" font-weight="bold" fill="#0F4C81">快开式釜盖</text>
  <text x="572" y="274" font-size="18" fill="#334155">卡箍结构，拆装不用工具</text>
</g>
<g id="point-2" data-pptx-bounds="540 340 660 110">
  <rect x="540" y="340" width="660" height="110" rx="10" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="540" y="340" width="6" height="110" fill="#F59E0B"/>
  <text x="572" y="386" font-size="24" font-weight="bold" fill="#0F4C81">磁力搅拌</text>
  <text x="572" y="424" font-size="18" fill="#334155">静密封，无泄漏</text>
</g>
<g id="point-3" data-pptx-bounds="540 490 660 110">
  <rect x="540" y="490" width="660" height="110" rx="10" fill="#FFFFFF" stroke="#D5DEE8" stroke-width="1"/>
  <rect x="540" y="490" width="6" height="110" fill="#F59E0B"/>
  <text x="572" y="536" font-size="24" font-weight="bold" fill="#0F4C81">预留接口</text>
  <text x="572" y="574" font-size="18" fill="#334155">测温、测压、进料、排气</text>
</g>""")},
    {"type": "items", "title": "交付计划", "items": [{"title": "合同签订", "text": "技术评审"}, {"title": "备料下料", "text": "材料复验"},
                                                 {"title": "加工焊接", "text": "过程检验"}, {"title": "试压调试", "text": "出厂验收"}, {"title": "发货培训", "text": "现场指导"}], "svg": _svg("content", """
<rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
<rect id="deco-axis" data-pptx-role="decoration" x="170" y="356" width="940" height="4" fill="#0F4C81"/>
<g id="step-1" data-pptx-bounds="80 280 190 210">
  <circle cx="175" cy="358" r="16" fill="#FFFFFF" stroke="#0F4C81" stroke-width="6"/>
  <text x="175" y="316" font-size="22" font-weight="bold" fill="#0F4C81" text-anchor="middle">合同签订</text>
  <text x="175" y="420" font-size="18" fill="#64748B" text-anchor="middle">技术评审</text>
</g>
<g id="step-2" data-pptx-bounds="315 280 190 210">
  <circle cx="410" cy="358" r="16" fill="#FFFFFF" stroke="#0F4C81" stroke-width="6"/>
  <text x="410" y="316" font-size="22" font-weight="bold" fill="#0F4C81" text-anchor="middle">备料下料</text>
  <text x="410" y="420" font-size="18" fill="#64748B" text-anchor="middle">材料复验</text>
</g>
<g id="step-3" data-pptx-bounds="545 280 190 210">
  <circle cx="640" cy="358" r="16" fill="#FFFFFF" stroke="#0F4C81" stroke-width="6"/>
  <text x="640" y="316" font-size="22" font-weight="bold" fill="#0F4C81" text-anchor="middle">加工焊接</text>
  <text x="640" y="420" font-size="18" fill="#64748B" text-anchor="middle">过程检验</text>
</g>
<g id="step-4" data-pptx-bounds="775 280 190 210">
  <circle cx="870" cy="358" r="16" fill="#FFFFFF" stroke="#0F4C81" stroke-width="6"/>
  <text x="870" y="316" font-size="22" font-weight="bold" fill="#0F4C81" text-anchor="middle">试压调试</text>
  <text x="870" y="420" font-size="18" fill="#64748B" text-anchor="middle">出厂验收</text>
</g>
<g id="step-5" data-pptx-bounds="1010 280 190 210">
  <circle cx="1105" cy="358" r="16" fill="#FFFFFF" stroke="#F59E0B" stroke-width="6"/>
  <text x="1105" y="316" font-size="22" font-weight="bold" fill="#F59E0B" text-anchor="middle">发货培训</text>
  <text x="1105" y="420" font-size="18" fill="#64748B" text-anchor="middle">现场指导</text>
</g>""")},
    {"type": "table", "title": "出厂检验项目", "rows": [["检验项目", "要求", "方法"], ["水压试验", "1.25 倍设计压力，保压 30 min", "保压观察"],
                                                    ["气密性试验", "设计压力，无泄漏", "压降监测"], ["内壁粗糙度", "Ra ≤ 0.8 μm", "粗糙度仪"],
                                                    ["焊缝检测", "无裂纹、无气孔", "渗透检测"]]},
    {"type": "end", "title": "谢谢", "subtitle": "示例页，内容为演示用", "svg": _svg("ending", """
<rect x="0" y="0" width="1280" height="720" fill="#F8FAFC"/>
<rect id="deco-side" data-pptx-role="decoration" x="80" y="150" width="6" height="420" fill="#0F4C81"/>
<g id="thanks" data-pptx-bounds="340 260 600 110">
  <text x="640" y="340" font-size="64" font-weight="bold" fill="#1E293B" text-anchor="middle">谢谢</text>
</g>
<rect id="deco-mark" data-pptx-role="decoration" x="592" y="390" width="96" height="6" fill="#F59E0B"/>
<g id="note" data-pptx-bounds="340 410 600 50">
  <text x="640" y="444" font-size="22" fill="#64748B" text-anchor="middle">示例页，内容为演示用</text>
</g>""")},
]


def sample(out):
    """样页：几页手画的示范加一页固定版式的表格，走和正式做 PPT 一样的检查、导出。"""
    return run({"deck": "自由设计 · 样页", "pages": SAMPLE}, out, final=True)
