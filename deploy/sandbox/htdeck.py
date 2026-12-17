"""自带主题做 PPT（「做 PPT」工具用）：不套别人的模板，每页按内容用代码排版。

    import htdeck
    rep = htdeck.build('indigo', pages, 'out/方案.pptx')     # pages 的写法和 htppt 一样
    htdeck.sample('indigo', 'out/样页.pptx')                  # 模板库里的缩略图用

为什么不套网上的模板：那些模板是给英文短句配人像照片设计的，换成中文技术内容，字放不下、栏数对不上、
配图和内容没关系。这里每种页面都按内容现排：几栏就排几栏，表格按字数分列宽，字多了先缩字号，
还放不下就在报告里说（让模型拆页），不偷偷丢内容。只用形状和字，不用照片。

pages（每页一个 dict，type 必填）：
    {"type": "cover", "title": "...", "subtitle": "..."}
    {"type": "section", "title": "...", "subtitle": "..."}
    {"type": "toc", "title": "目录", "items": [{"title": "客户需求"}, ...]}       # 最多 8 项
    {"type": "list", "title": "...", "bullets": ["...", ...]}                    # 最多 7 条
    {"type": "items", "title": "...", "items": [{"title": "...", "text": "..."}, ...]}   # 2–6 栏
    {"type": "num", "title": "...", "numbers": [{"value": "10 MPa", "label": "设计压力"}, ...]}  # 2–6 个
    {"type": "table", "title": "...", "rows": [["项目", "方案 A"], ["材质", "316L"]]}   # 第一行表头
    {"type": "img", "title": "...", "bullets": ["..."], "image": "in/照片.jpg"}   # 没给图按要点页排
    {"type": "end", "title": "谢谢", "subtitle": "公司名"}
"""
import os

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

# 中文字体：Windows 上的 PowerPoint 都有微软雅黑；服务器转图时退到思源黑体。本机预览可用环境变量换。
FONT = os.environ.get("HTDECK_FONT", "Microsoft YaHei")
W, H = 13.333, 7.5          # 16:9，英寸
MX = 0.7                    # 左右页边距
TOP = 1.62                  # 内容区上沿（有副标题时下移）
BOTTOM = 6.78               # 内容区下沿

THEMES = {
    # 品牌靛蓝：封面整页主色，内容页白底、主色点缀
    "indigo": {
        "name": "RTQEN 靛蓝", "tags": ["推荐", "商务", "科技"],
        "primary": "3A2BE8", "deep": "1C1773", "soft": "6A5FF0", "tint": "F2F1FE", "tint2": "E6E4FD",
        "ink": "1F2333", "ink2": "5B6075", "ink3": "9A9EAE", "line": "E3E5EC", "cover": "primary",
    },
    # 深海蓝：封面深色，青色点缀，适合工业、技术交流
    "navy": {
        "name": "深海蓝", "tags": ["推荐", "工业", "科技", "深色"],
        "primary": "0E8C9B", "deep": "0D2239", "soft": "1B3A5C", "tint": "EEF6F7", "tint2": "DCEDEF",
        "ink": "17212E", "ink2": "56606E", "ink3": "97A0AB", "line": "E1E6EA", "cover": "deep",
    },
    # 石墨橙：白底黑灰，橙色点缀，适合内部汇报
    "graphite": {
        "name": "石墨橙", "tags": ["推荐", "简约"],
        "primary": "E0662F", "deep": "24272C", "soft": "3A3E45", "tint": "F6F4F2", "tint2": "EEEAE6",
        "ink": "202328", "ink2": "5E636B", "ink3": "A0A4AA", "line": "E6E4E1", "cover": "light",
    },
}


def _rgb(h):
    return RGBColor.from_string(h)


# ───────────────────────── 量字 ─────────────────────────

def _cw(ch):
    """一个字占几个字号宽（近似）。"""
    o = ord(ch)
    if o >= 0x2E80 or ch in "，。；：、！？（）《》「」“”‘’—…":
        return 1.0
    if ch in "il.,:;'|!" or ch == " ":
        return 0.3
    if ch.isupper() or ch in "mwMW%@":
        return 0.68
    return 0.56


def _lines(text, size, width_in):
    """text 用 size 号字放进 width_in 宽，要几行。"""
    room = width_in * 72 / size * 0.96
    total = 0
    for para in str(text).split("\n"):
        n, cur = 1, 0.0
        for ch in para:
            w = _cw(ch)
            if cur + w > room:
                n, cur = n + 1, w
            else:
                cur += w
        total += n
    return total


def _height(text, size, width_in, spacing=1.25):
    return _lines(text, size, width_in) * size * spacing * 1.18 / 72


def _last_line(text, size, width_in):
    """最后一行有几个字（换行后剩几个字）。"""
    room = width_in * 72 / size * 0.96
    cur, n = 0.0, 0
    for ch in str(text).split("\n")[-1]:
        w = _cw(ch)
        if cur + w > room:
            cur, n = w, 1
        else:
            cur, n = cur + w, n + 1
    return n


def _fit(texts, width_in, height_in, big, small, spacing=1.25, gap_pt=0, orphan=False):
    """几段字排在同一个框里，找放得下的最大字号。返回 (字号, 放得下)。
    orphan：标题用，换行后最后一行只剩一两个字的再缩一号（「技术方\n案」很难看）。"""
    s = big
    while s >= small:
        need = sum(_height(t, s, width_in, spacing) for t in texts) + gap_pt * max(len(texts) - 1, 0) / 72
        if need <= height_in and not (orphan and s > small and any(
                _lines(t, s, width_in) > 1 and _last_line(t, s, width_in) <= 2 for t in texts)):
            return s, True
        s -= 1
    need = sum(_height(t, small, width_in, spacing) for t in texts)
    return small, need <= height_in


# ───────────────────────── 画 ─────────────────────────

def _font(run, size, color, bold=False):
    f = run.font
    f.size = Pt(size)
    f.bold = bold
    f.color.rgb = _rgb(color)
    f.name = FONT
    rpr = run._r.get_or_add_rPr()
    for tag in ("a:ea", "a:cs"):
        el = rpr.find(qn(tag))
        if el is None:
            el = rpr.makeelement(qn(tag), {})
            rpr.append(el)
        el.set("typeface", FONT)


def _text(slide, x, y, w, h, text, size, color, bold=False, align="l", anchor="t", spacing=1.25, paras=None, gap_pt=0):
    """文本框。paras：[(字, 字号, 颜色, 粗体), ...] 多段；不给就是一段 text。"""
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.auto_size = None
    for side in ("margin_left", "margin_right", "margin_top", "margin_bottom"):
        setattr(tf, side, 0)
    tf.vertical_anchor = {"t": MSO_ANCHOR.TOP, "m": MSO_ANCHOR.MIDDLE, "b": MSO_ANCHOR.BOTTOM}[anchor]
    items = paras or [(text, size, color, bold)]
    for i, (t, s, c, b) in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = {"l": PP_ALIGN.LEFT, "c": PP_ALIGN.CENTER, "r": PP_ALIGN.RIGHT}[align]
        p.line_spacing = spacing
        if i > 0 and gap_pt:
            p.space_before = Pt(gap_pt)
        r = p.add_run()
        r.text = str(t)
        _font(r, s, c, b)
    return tb


def _rect(slide, x, y, w, h, fill, shape=MSO_SHAPE.RECTANGLE, line=None, radius=None):
    sh = slide.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    if fill is None:
        sh.fill.background()
    else:
        sh.fill.solid()
        sh.fill.fore_color.rgb = _rgb(fill)
    if line:
        sh.line.color.rgb = _rgb(line)
        sh.line.width = Pt(0.75)
    else:
        sh.line.fill.background()
    sh.shadow.inherit = False
    if radius is not None and shape == MSO_SHAPE.ROUNDED_RECTANGLE:
        sh.adjustments[0] = radius
    if sh.has_text_frame:
        sh.text_frame.text = ""
    return sh


def _bg(slide, color):
    f = slide.background.fill
    f.solid()
    f.fore_color.rgb = _rgb(color)


class _Deck:
    def __init__(self, theme):
        self.t = THEMES.get(theme) or THEMES["indigo"]
        self.prs = Presentation()
        self.prs.slide_width = Inches(W)
        self.prs.slide_height = Inches(H)
        self.layout = self.prs.slide_layouts[6]
        self.report = {"pages": [], "shrunk": [], "overflow": [], "cleared": 0, "fallback": [], "photos": False, "slides": 0}
        self.deck_title = ""
        self.section_no = 0
        self.content_no = 0

    def new(self):
        s = self.prs.slides.add_slide(self.layout)
        _bg(s, "FFFFFF")
        return s

    # 内容页的页头和页脚
    def head(self, s, page, n):
        t = self.t
        _rect(s, MX, 0.56, 0.07, 0.46, t["primary"])
        title = page.get("title") or ""
        size, ok = _fit([title], W - 2 * MX - 0.3, 0.6, 28, 20, 1.1, orphan=True)
        _text(s, MX + 0.24, 0.48, W - 2 * MX - 0.3, 0.62, title, size, t["ink"], True, anchor="m", spacing=1.1)
        top = TOP
        if page.get("subtitle"):
            _text(s, MX + 0.24, 1.12, W - 2 * MX - 0.3, 0.36, page["subtitle"], 14, t["ink2"], spacing=1.1)
            top = TOP + 0.3
        self.content_no += 1
        _rect(s, MX, 7.02, W - 2 * MX, 0.01, t["line"])
        if self.deck_title:
            _text(s, MX, 7.1, 8, 0.25, self.deck_title, 9, t["ink3"], spacing=1.0)
        _text(s, W - MX - 1.5, 7.1, 1.5, 0.25, f"{n:02d}", 9, t["ink3"], True, align="r", spacing=1.0)
        return top

    def note_shrink(self, n, what, size, big):
        if size < big:
            self.report["shrunk"].append(f"第 {n} 页：{what}字多，字号从 {big} 缩到 {size}")

    def note_over(self, n, what):
        self.report["overflow"].append(f"第 {n} 页：{what}字太多，缩到最小还放不下，拆成两页或删减")

    # ── 封面、过渡页、结尾 ──
    def cover(self, s, page, n, end=False):
        t = self.t
        style = t["cover"]
        title = page.get("title") or ("谢谢" if end else "")
        sub = page.get("subtitle") or ""
        if style in ("primary", "deep"):
            base = t["primary"] if style == "primary" else t["deep"]
            _bg(s, base)
            ring = t["soft"]
            # 右边几块叠着的圆角块，只用主色的深浅
            _rect(s, 9.7, -1.6, 6.0, 6.0, ring, MSO_SHAPE.OVAL)
            _rect(s, 11.0, 3.9, 4.4, 4.4, t["deep"] if style == "primary" else t["primary"], MSO_SHAPE.OVAL)
            _rect(s, 10.25, 5.15, 0.75, 0.75, "FFFFFF" if style == "primary" else t["primary"], MSO_SHAPE.OVAL)
            fg, fg2, accent = "FFFFFF", "D9DCF5" if style == "primary" else "B5C2D1", "FFFFFF" if style == "primary" else t["primary"]
        else:
            _rect(s, 0, 0, 0.32, H, t["deep"])
            _rect(s, 9.9, 0, W - 9.9, H, t["tint"])
            _rect(s, 10.7, 1.3, 2.2, 2.2, t["primary"], MSO_SHAPE.OVAL)
            _rect(s, 10.2, 4.0, 2.9, 2.9, t["deep"], MSO_SHAPE.OVAL)
            fg, fg2, accent = t["ink"], t["ink2"], t["primary"]
        width = 8.4
        if end:
            size, _ = _fit([title], width, 1.4, 54, 32, 1.1)
            _rect(s, 1.1, 3.0, 0.9, 0.08, accent)
            _text(s, 1.1, 3.25, width, 1.3, title, size, fg, True, spacing=1.1)
            if sub:
                _text(s, 1.1, 4.55, width, 0.8, sub, 18, fg2, spacing=1.2)
            return
        size, ok = _fit([title], width, 2.2, 44, 28, 1.15, orphan=True)
        if not ok:
            self.note_over(n, "封面标题")
        self.note_shrink(n, "封面标题", size, 44)
        th = _height(title, size, width, 1.15)
        y = 3.1 - th / 2
        _rect(s, 1.1, y - 0.42, 0.9, 0.08, accent)
        _text(s, 1.1, y - 0.12, width, th + 0.2, title, size, fg, True, spacing=1.15)
        if sub:
            _text(s, 1.1, y + th + 0.32, width, 1.0, sub, 18, fg2, spacing=1.3)
        self.deck_title = title

    def section(self, s, page, n):
        t = self.t
        self.section_no += 1
        _bg(s, t["tint"])
        _rect(s, 0, 0, 4.6, H, t["primary"] if t["cover"] != "light" else t["deep"])
        _text(s, 0.9, 2.3, 3.2, 1.8, f"{self.section_no:02d}", 96, "FFFFFF", True, spacing=1.0)
        title = page.get("title") or ""
        size, ok = _fit([title], 7.0, 1.6, 40, 26, 1.15, orphan=True)
        if not ok:
            self.note_over(n, "过渡页标题")
        _text(s, 5.4, 2.55, 7.0, 1.6, title, size, t["ink"], True, anchor="b", spacing=1.15)
        _rect(s, 5.4, 4.35, 0.8, 0.07, t["primary"])
        if page.get("subtitle"):
            _text(s, 5.4, 4.6, 7.0, 1.2, page["subtitle"], 16, t["ink2"], spacing=1.35)

    # ── 目录 ──
    def toc(self, s, page, n):
        t = self.t
        _rect(s, 0, 0, 4.2, H, t["tint"])
        _rect(s, 0.9, 2.95, 0.07, 0.62, t["primary"])
        _text(s, 1.15, 2.85, 2.9, 0.85, page.get("title") or "目录", 34, t["ink"], True, anchor="m", spacing=1.0)
        items = [i.get("title") if isinstance(i, dict) else str(i) for i in page.get("items") or []]
        cols = 1 if len(items) <= 5 else 2
        per = (len(items) + cols - 1) // cols
        x0, cw = 5.0, (W - 5.0 - MX) / cols
        row = min(1.0, 5.4 / max(per, 1))
        y0 = (H - row * per) / 2
        for i, it in enumerate(items):
            c, r = divmod(i, per)
            x, y = x0 + c * cw, y0 + r * row
            _text(s, x, y, 0.8, row, f"{i + 1:02d}", 24, t["primary"], True, anchor="m", spacing=1.0)
            size, ok = _fit([it], cw - 1.1, row * 0.8, 22, 14, 1.1)
            if not ok:
                self.note_over(n, f"目录第 {i + 1} 项")
            _text(s, x + 0.9, y, cw - 1.1, row, it, size, t["ink"], anchor="m", spacing=1.1)
            if r < per - 1:
                _rect(s, x + 0.9, y + row - 0.01, cw - 1.2, 0.01, t["line"])

    # ── 要点 ──
    def bullets(self, s, page, n, top, x=MX, width=None):
        t = self.t
        width = width or (W - 2 * MX)
        bl = [str(b) for b in page.get("bullets") or []]
        avail = BOTTOM - top
        if not bl:
            return
        if len(bl) <= 5:
            gap = 0.16
            rowh = (avail - gap * (len(bl) - 1)) / len(bl)
            rowh = min(rowh, 1.15)
            tw = width - 1.25
            size, ok = _fit(["\n".join(bl)], tw, 10, 22, 14)   # 先按宽度取上限
            size = min(size, 20)
            while size > 13 and any(_height(b, size, tw, 1.3) > rowh - 0.22 for b in bl):
                size -= 1
            if any(_height(b, size, tw, 1.3) > rowh - 0.12 for b in bl):
                self.note_over(n, "要点")
            self.note_shrink(n, "要点", size, 20)
            total = rowh * len(bl) + gap * (len(bl) - 1)
            y = top + max(0, (avail - total) / 2) * 0.35
            for i, b in enumerate(bl):
                _rect(s, x, y, width, rowh, t["tint"], MSO_SHAPE.ROUNDED_RECTANGLE, radius=0.08)
                _rect(s, x, y + 0.18, 0.06, rowh - 0.36, t["primary"])
                _text(s, x + 0.3, y, 0.7, rowh, f"{i + 1:02d}", 20, t["primary"], True, anchor="m", spacing=1.0)
                _text(s, x + 1.05, y, tw, rowh, b, size, t["ink"], anchor="m", spacing=1.3)
                y += rowh + gap
        else:
            tw = width - 0.45
            size, ok = _fit(bl, tw, avail, 20, 12, 1.3, gap_pt=14)
            if not ok:
                self.note_over(n, "要点")
            self.note_shrink(n, "要点", size, 20)
            hs = [_height(b, size, tw, 1.3) for b in bl]
            gap = min(0.42, max(0.14, (avail - sum(hs)) / max(len(bl) - 1, 1)))
            y = top + max(0, (avail - sum(hs) - gap * (len(bl) - 1))) * 0.3
            for b, h in zip(bl, hs):
                _rect(s, x, y + size * 0.55 / 72, 0.1, 0.1, t["primary"])
                _text(s, x + 0.35, y, tw, h + 0.05, b, size, t["ink"], spacing=1.3)
                y += h + gap

    # ── 几栏 ──
    def items(self, s, page, n, top):
        t = self.t
        its = [i if isinstance(i, dict) else {"title": str(i), "text": ""} for i in page.get("items") or []]
        k = len(its)
        if k == 0:
            return
        longest = max(len(i.get("text") or "") for i in its)
        if k <= 3 or (k == 4 and longest <= 40):
            grid = [k]
        elif k == 4:
            grid = [2, 2]
        elif k == 5:
            grid = [3, 2]
        else:
            grid = [3, 3]
        gap = 0.28
        avail = BOTTOM - top
        rows = len(grid)
        max_ch = (avail - gap * (rows - 1)) / rows
        cw_full = (W - 2 * MX - gap * (max(grid) - 1)) / max(grid)
        pad = 0.32
        inner = cw_full - 2 * pad
        title_size = 20 if max(grid) <= 3 else 18
        body_max = max_ch - 0.95 - 0.28
        texts = [i.get("text") or "" for i in its]
        big = 18 if max(grid) <= 3 else 16
        size = big
        while size > 11 and any(_height(x, size, inner, 1.35) > body_max for x in texts):
            size -= 1
        if any(_height(x, size, inner, 1.35) > body_max for x in texts):
            self.note_over(n, "栏里的说明")
        self.note_shrink(n, "栏里的说明", size, big)
        body = max([_height(x, size, inner, 1.35) for x in texts] + [0])
        ch = min(max_ch, max(2.1 if rows == 1 else 1.7, 0.95 + body + 0.36))
        idx = 0
        y = top + (avail - (ch * rows + gap * (rows - 1))) * 0.3
        for cols in grid:
            # 一行少的（5 栏的第二行）居中
            x = MX + (W - 2 * MX - (cols * cw_full + gap * (cols - 1))) / 2
            for _ in range(cols):
                it = its[idx]
                _rect(s, x, y, cw_full, ch, t["tint"], MSO_SHAPE.ROUNDED_RECTANGLE, radius=0.05)
                _rect(s, x, y, cw_full, 0.06, t["primary"])
                _text(s, x + pad, y + 0.3, 0.5, 0.45, f"{idx + 1:02d}", title_size, t["primary"], True, anchor="m", spacing=1.0)
                ts, _ = _fit([it.get("title") or ""], inner - 0.55, 0.45, title_size, 13, 1.1)
                _text(s, x + pad + 0.55, y + 0.3, inner - 0.55, 0.45, it.get("title") or "", ts, t["ink"], True, anchor="m", spacing=1.1)
                if it.get("text"):
                    _text(s, x + pad, y + 0.95, inner, ch - 1.05, it["text"], size, t["ink2"], spacing=1.35)
                x += cw_full + gap
                idx += 1
            y += ch + gap

    # ── 大数字 ──
    def nums(self, s, page, n, top):
        t = self.t
        ns = [x for x in page.get("numbers") or [] if isinstance(x, dict)]
        k = len(ns)
        if k == 0:
            return
        grid = [k] if k <= 4 else [3, k - 3]
        gap = 0.3
        avail = BOTTOM - top
        rows = len(grid)
        ch = min(2.6, (avail - gap * (rows - 1)) / rows)
        y = top + (avail - (ch * rows + gap * (rows - 1))) / 2 * 0.6
        idx = 0
        cw = (W - 2 * MX - gap * (max(grid) - 1)) / max(grid)
        vsize = min(_fit([v.get("value") or ""], cw - 0.6, 0.95, 54, 24, 1.0)[0] for v in ns)
        for cols in grid:
            x = MX + (W - 2 * MX - (cols * cw + gap * (cols - 1))) / 2
            for _ in range(cols):
                v = ns[idx]
                _rect(s, x, y, cw, ch, t["tint"], MSO_SHAPE.ROUNDED_RECTANGLE, radius=0.05)
                _text(s, x + 0.3, y + 0.3, cw - 0.6, 1.1, v.get("value") or "", vsize, t["primary"], True, anchor="b", spacing=1.0)
                _rect(s, x + 0.3, y + 1.55, 0.5, 0.05, t["primary"])
                lsize, ok = _fit([v.get("label") or ""], cw - 0.6, ch - 1.85, 16, 11, 1.3)
                if not ok:
                    self.note_over(n, "数字的说明")
                _text(s, x + 0.3, y + 1.72, cw - 0.6, ch - 1.8, v.get("label") or "", lsize, t["ink2"], spacing=1.3)
                x += cw + gap
                idx += 1
            y += ch + gap

    # ── 表格 ──
    def table(self, s, page, n, top):
        t = self.t
        rows = [[str(c) for c in r] for r in page.get("rows") or [] if isinstance(r, list)]
        if len(rows) < 1:
            return
        cols = max(len(r) for r in rows)
        rows = [r + [""] * (cols - len(r)) for r in rows]
        width = W - 2 * MX
        weight = []
        for c in range(cols):
            m = max(sum(_cw(ch) for ch in r[c]) for r in rows)
            weight.append(min(max(m, 4), 22))
        tot = sum(weight)
        widths = [width * w / tot for w in weight]
        nr = len(rows)
        big = 18 if nr <= 8 else 16
        size = big
        avail = BOTTOM - top

        def need(sz):
            hs = []
            for r in rows:
                hs.append(max(max(_height(cell, sz, widths[i] - 0.3, 1.15) for i, cell in enumerate(r)) + 0.22, min(0.62, sz * 2.2 / 72)))
            return hs

        hs = need(size)
        while sum(hs) > avail and size > 10:
            size -= 1
            hs = need(size)
        if sum(hs) > avail:
            self.note_over(n, "表格")
        self.note_shrink(n, "表格", size, big)
        gf = s.shapes.add_table(nr, cols, Inches(MX), Inches(top), Inches(width), Inches(sum(hs)))
        tbl = gf.table
        # 去掉默认的表格样式（带底色的），自己上色
        tblPr = tbl._tbl.tblPr
        for a in ("firstRow", "bandRow"):
            tblPr.set(a, "0")
        sid = tblPr.find(qn("a:tableStyleId"))
        if sid is not None:
            sid.text = "{5940675A-B579-460E-94D1-54222C63F5DA}"  # No Style, Table Grid → 下面每格自己画
        for i, w in enumerate(widths):
            tbl.columns[i].width = Inches(w)
        for ri, r in enumerate(rows):
            tbl.rows[ri].height = Inches(hs[ri])
            for ci, val in enumerate(r):
                cell = tbl.cell(ri, ci)
                cell.margin_left = cell.margin_right = Inches(0.15)
                cell.margin_top = cell.margin_bottom = Inches(0.06)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                cell.fill.solid()
                if ri == 0:
                    cell.fill.fore_color.rgb = _rgb(t["primary"])
                else:
                    cell.fill.fore_color.rgb = _rgb(t["tint"] if ri % 2 == 0 else "FFFFFF")
                tf = cell.text_frame
                tf.word_wrap = True
                p = tf.paragraphs[0]
                p.line_spacing = 1.15
                run = p.add_run()
                run.text = val
                if ri == 0:
                    _font(run, size, "FFFFFF", True)
                else:
                    _font(run, size, t["ink"] if ci == 0 else t["ink2"], ci == 0)
                _cell_border(cell, t["line"])

    # ── 图文 ──
    def img(self, s, page, n, top):
        t = self.t
        path = page.get("image")
        if not path or not os.path.exists(path):
            self.report["fallback"].append(f"第 {n} 页：图文页没给图，按要点页排")
            self.bullets(s, page, n, top)
            return
        tw = 5.6
        self.bullets(s, page, n, top, MX, tw)
        bx, bw, bh = MX + tw + 0.45, W - 2 * MX - tw - 0.45, BOTTOM - top
        _rect(s, bx, top, bw, bh, t["tint"], MSO_SHAPE.ROUNDED_RECTANGLE, radius=0.03)
        try:
            from PIL import Image
            with Image.open(path) as im:
                iw, ih = im.size
        except Exception:  # noqa: BLE001 - 读不了尺寸就按框放
            iw, ih = 4, 3
        pad = 0.2
        sc = min((bw - 2 * pad) / iw, (bh - 2 * pad) / ih)
        w, h = iw * sc, ih * sc
        s.shapes.add_picture(path, Inches(bx + (bw - w) / 2), Inches(top + (bh - h) / 2), Inches(w), Inches(h))


def _cell_border(cell, color):
    tcPr = cell._tc.get_or_add_tcPr()
    for tag in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
        old = tcPr.find(qn(tag))
        if old is not None:
            tcPr.remove(old)
        ln = tcPr.makeelement(qn(tag), {"w": str(Emu(Pt(0.75))), "cap": "flat", "cmpd": "sng", "algn": "ctr"})
        sf = ln.makeelement(qn("a:solidFill"), {})
        clr = sf.makeelement(qn("a:srgbClr"), {"val": color})
        sf.append(clr)
        ln.append(sf)
        tcPr.append(ln)


def build(theme, pages, out, credit=None):
    """按主题做一份 PPT，返回报告（和 htppt.build 同样的键）。credit 不用（自带主题公司自有）。"""
    d = _Deck(theme)
    # 封面标题当页脚
    for p in pages:
        if p.get("type") == "cover" and p.get("title"):
            d.deck_title = p["title"]
            break
    for n, page in enumerate(pages, 1):
        typ = page.get("type")
        s = d.new()
        if typ == "cover":
            d.cover(s, page, n)
        elif typ == "end":
            d.cover(s, page, n, end=True)
        elif typ == "section":
            d.section(s, page, n)
        elif typ == "toc":
            d.toc(s, page, n)
        else:
            top = d.head(s, page, n)
            if typ == "items":
                d.items(s, page, n, top)
            elif typ == "num":
                d.nums(s, page, n, top)
            elif typ == "table":
                d.table(s, page, n, top)
            elif typ == "img":
                d.img(s, page, n, top)
            else:
                d.bullets(s, page, n, top)
        d.report["pages"].append(typ)
    d.report["slides"] = len(pages)
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    d.prs.save(out)
    return d.report


SAMPLE = [
    {"type": "cover", "title": "30L 高压加氢反应釜技术方案", "subtitle": "设计压力 10 MPa · 设计温度 300 ℃ · 磁力搅拌"},
    {"type": "toc", "title": "目录", "items": [{"title": "项目需求"}, {"title": "设计方案"}, {"title": "主要参数"}, {"title": "安全与控制"}, {"title": "供货范围"}]},
    {"type": "section", "title": "设计方案", "subtitle": "釜体、搅拌、加热冷却与控制系统"},
    {"type": "items", "title": "方案要点", "items": [
        {"title": "釜体与材质", "text": "釜体 316L，接触氢气部位按临氢工况选材，法兰密封采用金属缠绕垫。"},
        {"title": "磁力搅拌", "text": "磁力耦合传动，零泄漏；推进式加涡轮式组合桨，适合气液固三相反应。"},
        {"title": "加热与冷却", "text": "电加热夹套加内置冷却盘管，升温速率 2–3 ℃/min，可控制放热反应。"}]},
    {"type": "num", "title": "主要参数", "numbers": [
        {"value": "30 L", "label": "公称容积"}, {"value": "10 MPa", "label": "设计压力"},
        {"value": "300 ℃", "label": "设计温度"}, {"value": "1000 rpm", "label": "最高搅拌转速"}]},
    {"type": "table", "title": "配置对比", "rows": [
        ["项目", "标准配置", "选配"], ["釜体材质", "316L", "哈氏合金 C276"], ["搅拌形式", "磁力搅拌", "双层桨"],
        ["温度控制", "PID 控温 ±1 ℃", "程序升温"], ["安全装置", "爆破片 + 安全阀", "氢气泄漏报警"]]},
    {"type": "list", "title": "安全与控制", "bullets": [
        "超温、超压双重联锁，压力超过设定值自动切断加热和进气",
        "爆破片与安全阀并联泄放，泄放口接至室外安全区域",
        "氢气管路设单向阀和紧急切断阀，开车前氮气置换三次",
        "控制柜可记录温度、压力、转速曲线，数据可导出"]},
    {"type": "end", "title": "谢谢", "subtitle": "欢迎提出修改意见"},
]


def sample(theme, out):
    """模板库缩略图用的样页。"""
    return build(theme, SAMPLE, out)
