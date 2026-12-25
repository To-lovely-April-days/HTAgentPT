"""设备外形图和三维模型（代码解释器里用）。

    import htcad
    r = htcad.vessel('30L加氢釜', D=300, L=420, jacket=(30, 60, 420),
                     nozzles=[('N1', 0, 0, 60, '搅拌轴'), ('N2', 45, 90, 22, '进气口'), ('N6', None, 0, 32, '底部放料')])
    print(r)   # {'step': 'out/30L加氢釜三维模型.step', 'dxf': 'out/30L加氢釜外形图.dxf', 'outer': (Ø, 高)}

两种用法：
1. 通用（什么都能建）：自己用 cadquery 把每个零件建出来（也可以用下面的零件：shell、head、flange、nozzle、jacket、legs、frame、motor、agitator、pipe、
   casing、block；标准紧固件 screw、nut、washer、bolts、nuts、washers 和配孔 bolt_holes，尺寸来自开源库 cq_warehouse），
   放到位（place、ring），交给 build(名称, {零件名: 零件})：它检查（坏的、悬空的、埋在别的零件里的）、列尺寸、导出 STEP。
2. vessel()：只画最普通的立式容器的快捷方式，同时出 DXF 外形图。

vessel 画的是立式容器：筒体 + 上下 2:1 椭圆封头，可选夹套，顶部接管（方位角 0–360°、离中心距离），方位角写 None 的接管画在底部中心，支腿 3 条。
单位 mm。三维模型用 cadquery 建、导出 STEP；二维外形图（主视图 + 管口方位图 + 管口表 + 主要尺寸）用 ezdxf 画、导出 DXF。
这是外形示意，不做强度计算；壁厚、法兰、支座按设计另算。
"""
import math
import os

import cadquery as cq
import ezdxf


def vessel(name, D, L, t=6, jacket=None, nozzles=(), legs=3, leg_h=180, noz_h=70, out='out'):
    os.makedirs(out, exist_ok=True)
    R = D / 2 + t
    hh = R / 2                                   # 2:1 椭圆封头深度
    jz = (jacket[1], jacket[2]) if jacket else None
    J = jacket[0] if jacket else 0
    top_n = [n for n in nozzles if n[1] is not None]
    bot_n = [n for n in nozzles if n[1] is None]

    # ── 三维模型 ──
    lo = [(R * math.sin(math.pi / 2 * i / 12), -hh * math.cos(math.pi / 2 * i / 12)) for i in range(1, 13)]
    up = [(R * math.cos(math.pi / 2 * i / 12), L + hh * math.sin(math.pi / 2 * i / 12)) for i in range(1, 13)]
    m = (cq.Workplane('XZ').moveTo(0, -hh).spline(lo, includeCurrent=True).lineTo(R, L)
         .spline(up, includeCurrent=True).close().revolve(360, (0, 0, 0), (0, 1, 0)))
    if jacket:
        m = m.union(cq.Workplane('XY').workplane(offset=jz[0]).circle(R + J).circle(R).extrude(jz[1] - jz[0]))
    for tag, ang, r, od, *_ in top_n:
        a = math.radians(ang)
        m = m.union(cq.Workplane('XY').workplane(offset=L).center(r * math.cos(a), r * math.sin(a)).circle(od / 2).extrude(hh + noz_h))
    for tag, ang, r, od, *_ in bot_n:
        m = m.union(cq.Workplane('XY').workplane(offset=-hh - noz_h).circle(od / 2).extrude(noz_h + hh * 0.5))
    lr = R + J + 15 if jacket else R + 15
    z_leg_top = jz[0] if jacket else L * 0.3
    for i in range(legs):
        a = 2 * math.pi * i / legs
        m = m.union(cq.Workplane('XY').workplane(offset=-hh - leg_h).center(lr * math.cos(a), lr * math.sin(a))
                    .rect(30, 30).extrude(leg_h + hh + z_leg_top))
    step = os.path.join(out, f'{name}三维模型.step')
    cq.exporters.export(m, step)
    bb = m.val().BoundingBox()

    # ── 二维外形图 ──
    doc = ezdxf.new(setup=True)
    doc.units = ezdxf.units.MM
    msp = doc.modelspace()
    doc.styles.new('CN', dxfattribs={'font': 'simhei.ttf'})   # 中文字：CAD 里用黑体，不然显示成问号
    C = ezdxf.enums.TextEntityAlignment

    def txt(s, x, y, h=14, al=C.BOTTOM_CENTER):
        msp.add_text(s, height=h, dxfattribs={'style': 'CN'}).set_placement((x, y), align=al)

    def ell(cy, upper):
        msp.add_ellipse((0, cy), major_axis=(R, 0), ratio=0.5,
                        start_param=0 if upper else math.pi, end_param=math.pi if upper else 2 * math.pi)

    msp.add_line((-R, 0), (-R, L)); msp.add_line((R, 0), (R, L)); ell(L, True); ell(0, False)
    if jacket:
        for x in (-R - J, R + J):
            msp.add_line((x, jz[0]), (x, jz[1]))
        for y in jz:
            msp.add_line((-R - J, y), (-R, y)); msp.add_line((R, y), (R + J, y))
    top = L + hh + noz_h
    bot = -hh - leg_h
    seen = {}
    for tag, ang, r, od, *_ in top_n:
        x = round(r * math.cos(math.radians(ang)))
        msp.add_lwpolyline([(x - od / 2, L + hh * 0.6), (x - od / 2, top), (x + od / 2, top), (x + od / 2, L + hh * 0.6)])
        seen[x] = seen.get(x, []) + [tag]
    for x, tags in seen.items():
        txt('/'.join(tags), x, top + 10)
    for tag, ang, r, od, *_ in bot_n:
        msp.add_lwpolyline([(-od / 2, -hh * 0.6), (-od / 2, -hh - noz_h), (od / 2, -hh - noz_h), (od / 2, -hh * 0.6)])
        txt(tag, od / 2 + 20, -hh - noz_h, 12, C.BOTTOM_LEFT)
    for x in (-lr, lr):
        msp.add_lwpolyline([(x - 15, z_leg_top), (x - 15, bot), (x + 15, bot), (x + 15, z_leg_top)])
    W = R + J
    msp.add_linear_dim(base=(0, bot - 50), p1=(-W, bot), p2=(W, bot), dimstyle='EZDXF').render()
    msp.add_linear_dim(base=(W + 60, 0), p1=(W, 0), p2=(W, L), angle=90, dimstyle='EZDXF').render()
    msp.add_linear_dim(base=(-W - 60, 0), p1=(-W, bot), p2=(-W, top), angle=90, dimstyle='EZDXF').render()
    txt('主视图', 0, bot - 120, 18)
    ox = 2.2 * W + 200
    msp.add_circle((ox, L / 2), R)
    if jacket:
        msp.add_circle((ox, L / 2), R + J, dxfattribs={'linetype': 'DASHED'})
    for tag, ang, r, od, *_ in top_n:
        cx, cy = ox + r * math.cos(math.radians(ang)), L / 2 + r * math.sin(math.radians(ang))
        msp.add_circle((cx, cy), od / 2)
        txt(tag, cx, cy + od / 2 + 4, 12)
    txt('管口方位图', ox, L / 2 - W - 60, 18)
    # 管口表
    ty = L / 2 - W - 140
    txt('管口表', ox - W, ty, 16, C.BOTTOM_LEFT)
    for i, n in enumerate(nozzles):
        tag, ang, r, od = n[:4]
        svc = n[4] if len(n) > 4 else ''
        where = '底部' if ang is None else f'顶部 {ang}°'
        txt(f'{tag}  外径 {od}  {where}  {svc}', ox - W, ty - 26 * (i + 1), 13, C.BOTTOM_LEFT)
    txt(f'{name} 外形示意  内径 {D}  直边 {L}  2:1 椭圆封头  单位 mm', 0, bot - 170, 16)
    dxf = os.path.join(out, f'{name}外形图.dxf')
    doc.saveas(dxf)
    return {'step': step, 'dxf': dxf, 'outer': (round(bb.xlen), round(bb.zlen))}


# ───────────────────────── 通用建模：零件 + 摆放 + 检查导出 ─────────────────────────
# 约定：单位 mm；零件都是 cadquery 的 Workplane，轴线沿 Z、底面在 z=0（另有说明的除外），建好再用 place 摆到位。
# 尺寸没给的按主尺寸成比例取，所以大设备、小设备看起来都协调。

def _wp(shape):
    return cq.Workplane('XY').newObject([shape])


def _revolve(pts):
    """XZ 平面里的一圈点（x 是半径，z 是高度）绕 Z 轴转一整圈。"""
    return cq.Workplane('XZ').polyline(pts).close().revolve(360, (0, 0, 0), (0, 1, 0))


def shell(od, h, t=None):
    """筒体：外径 od、高 h 的空心圆筒（两头开口），壁厚 t 不给按外径的 2% 取（最少 2）。"""
    t = t or max(2.0, od * 0.02)
    return cq.Workplane('XY').circle(od / 2).circle(od / 2 - t).extrude(h)


def head(od, kind='ellip', up=True, t=None, angle=60):
    """封头，接在外径 od 的筒体上。kind：ellip 标准椭圆（高 od/4）、dish 碟形（更扁）、hemi 半球、cone 锥形（angle 是锥顶角）、flat 平盖（厚 t，不给取 od 的 6%）。
    up=True 朝上鼓（放筒体顶上），False 朝下鼓（放筒体底下，顶面在 z=0）。实心的。"""
    R = od / 2
    if kind == 'flat':
        t = t or max(4.0, od * 0.06)
        m = cq.Workplane('XY').circle(R).extrude(t)
        return m if up else m.translate((0, 0, -t))
    if kind == 'cone':
        hh = R / math.tan(math.radians(angle / 2))
        r2 = R * 0.15
        pts = [(0, 0), (R, 0), (r2, hh * (1 - 0.15)), (0, hh * (1 - 0.15))]
    else:
        hh = {'ellip': R / 2, 'dish': R * 0.39, 'hemi': R}.get(kind, R / 2)
        n = 24
        pts = [(0, 0)] + [(R * math.cos(math.pi / 2 * i / n), hh * math.sin(math.pi / 2 * i / n)) for i in range(n + 1)]
    m = _revolve(pts)
    return m if up else m.mirror('XY')


def flange(pipe_od, od=None, t=None, bolts=None, bore=True):
    """法兰盘：套在外径 pipe_od 的管子上。od 法兰外径、t 厚、bolts 螺栓孔数，不给按管径取。bore=False 是盲板。"""
    od = od or (pipe_od * 1.6 + 30)
    t = t or max(6.0, pipe_od * 0.12 + 6)
    bolts = bolts or (4 if pipe_od < 80 else 8 if pipe_od < 250 else 12 if pipe_od < 500 else 16)
    m = cq.Workplane('XY').circle(od / 2).extrude(t)
    if bore:
        m = m.faces('>Z').workplane().hole(pipe_od * 0.86)
    pcd = (od + pipe_od) / 2
    hole = max(4.0, (od - pipe_od) * 0.16)
    return m.faces('>Z').workplane().polarArray(pcd / 2, 0, 360, bolts).hole(hole)


def nozzle(od, h=None, with_flange=True):
    """接管：外径 od 的短管从 z=0 往上 h（不给取 od 的 1.2 倍 + 30），顶上带法兰。"""
    h = h or (od * 1.2 + 30)
    m = cq.Workplane('XY').circle(od / 2).circle(od * 0.43).extrude(h)
    if with_flange:
        f = flange(od)
        ft = f.val().BoundingBox().zlen
        m = m.union(f.translate((0, 0, h - ft)))
    return m


def jacket(vessel_od, h, gap=None, t=None):
    """夹套：套在外径 vessel_od 的筒体外面的一圈，高 h，和筒体的间隙 gap（不给取外径的 8%，最少 15）。上下口封到筒体上。"""
    gap = gap or max(15.0, vessel_od * 0.08)
    t = t or max(2.0, vessel_od * 0.02)
    ro, ri = vessel_od / 2 + gap + t, vessel_od / 2
    ring = cq.Workplane('XY').circle(ro).circle(ro - t).extrude(h)
    cap = cq.Workplane('XY').circle(ro).circle(ri).extrude(t)
    return ring.union(cap).union(cap.translate((0, 0, h - t)))


def legs(n, r, h, size=None, kind='tube'):
    """支腿：n 条均布在半径 r 的圆上，顶在 z=0、往下 h。size 截面边长（不给取 r 的 12%，最少 12）。kind：tube 方管、round 圆管。带底板。"""
    size = size or max(12.0, r * 0.12)
    m = None
    for i in range(n):
        a = 2 * math.pi * i / n + math.pi / 2
        c = cq.Workplane('XY').workplane(offset=-h).center(r * math.cos(a), r * math.sin(a))
        leg = (c.circle(size / 2) if kind == 'round' else c.rect(size, size)).extrude(h)
        foot = (cq.Workplane('XY').workplane(offset=-h).center(r * math.cos(a), r * math.sin(a))
                .rect(size * 2, size * 2).extrude(max(3.0, size * 0.25)))
        leg = leg.union(foot)
        m = leg if m is None else m.union(leg)
    return m


def frame(w, d, h, tube=None, shelves=0):
    """方管机架：宽 w（X）、深 d（Y）、高 h，四根立柱加上下两圈横梁，中心在原点、底在 z=0。tube 方管边长（不给取最短边的 6%，最少 20）。
    shelves：中间再加几层横梁（放设备的层）。"""
    tube = tube or max(20.0, min(w, d, h) * 0.06)
    m = None
    def add(x):
        nonlocal m
        m = x if m is None else m.union(x)
    for sx in (-1, 1):
        for sy in (-1, 1):
            add(cq.Workplane('XY').center(sx * (w - tube) / 2, sy * (d - tube) / 2).rect(tube, tube).extrude(h))
    levels = [0, h - tube] + [h * (i + 1) / (shelves + 1) - tube / 2 for i in range(shelves)]
    for z in levels:
        for sy in (-1, 1):
            add(cq.Workplane('XY').workplane(offset=z).center(0, sy * (d - tube) / 2).rect(w - 2 * tube, tube).extrude(tube))
        for sx in (-1, 1):
            add(cq.Workplane('XY').workplane(offset=z).center(sx * (w - tube) / 2, 0).rect(tube, d - 2 * tube).extrude(tube))
    return m


def motor(d, h=None):
    """电机带减速机（立式，轴朝下）：底座法兰在 z=0，往上依次是机架、减速机、电机。d 电机直径，h 总高（不给取 d 的 2.6 倍）。"""
    h = h or d * 2.6
    base = cq.Workplane('XY').circle(d * 0.6).extrude(h * 0.05)
    stand = cq.Workplane('XY').workplane(offset=h * 0.05).circle(d * 0.32).extrude(h * 0.2)
    gear = cq.Workplane('XY').workplane(offset=h * 0.25).rect(d * 0.9, d * 0.9).extrude(h * 0.2)
    body = cq.Workplane('XY').workplane(offset=h * 0.45).circle(d / 2).extrude(h * 0.47)
    fan = cq.Workplane('XY').workplane(offset=h * 0.92).circle(d * 0.44).extrude(h * 0.08)
    box = cq.Workplane('XY').workplane(offset=h * 0.6).center(d * 0.55, 0).rect(d * 0.3, d * 0.4).extrude(h * 0.16)
    return base.union(stand).union(gear).union(body).union(fan).union(box)


def agitator(shaft_d, length, blade_d, kind='paddle', blades=None):
    """搅拌轴和桨：轴顶在 z=0、往下 length，桨在最下面。blade_d 桨径。kind：paddle 平桨、pitched 斜叶桨、anchor 锚式、turbine 圆盘涡轮。"""
    m = cq.Workplane('XY').workplane(offset=-length).circle(shaft_d / 2).extrude(length)
    hub = cq.Workplane('XY').workplane(offset=-length).circle(shaft_d * 0.9).extrude(shaft_d * 1.6)
    m = m.union(hub)
    bw, bt = blade_d * 0.18, max(2.0, blade_d * 0.02)
    if kind == 'anchor':
        bar = cq.Workplane('XY').workplane(offset=-length).rect(blade_d, bt * 2).extrude(bw * 0.6)
        m = m.union(bar)
        for sx in (-1, 1):
            m = m.union(cq.Workplane('XY').workplane(offset=-length).center(sx * (blade_d / 2 - bw * 0.3), 0)
                        .rect(bw * 0.6, bt * 2).extrude(blade_d * 0.6))
        return m
    n = blades or (6 if kind == 'turbine' else 2 if kind == 'paddle' else 4)
    if kind == 'turbine':
        m = m.union(cq.Workplane('XY').workplane(offset=-length + bw / 2).circle(blade_d * 0.33).extrude(bt))
    for i in range(n):
        if kind == 'turbine':
            b = cq.Workplane('XY').workplane(offset=-length).center(blade_d * 0.38, 0).rect(blade_d * 0.24, bt).extrude(bw)
        else:
            b = cq.Workplane('XY').workplane(offset=-length).center(blade_d / 4, 0).rect(blade_d / 2, bt).extrude(bw)
            if kind == 'pitched':
                b = b.rotate((0, 0, -length + bw / 2), (1, 0, -length + bw / 2), 45)
        m = m.union(b.rotate((0, 0, 0), (0, 0, 1), 360.0 * i / n))
    return m


def pipe(points, od):
    """管线：外径 od 的管子依次经过 points 这些点 [(x, y, z), …]，拐弯处是圆的。实心的。"""
    m = None
    pts = [cq.Vector(*p) for p in points]
    for a, b in zip(pts, pts[1:]):
        v = b - a
        if v.Length < 1e-6:
            continue
        seg = cq.Solid.makeCylinder(od / 2, v.Length, a, v)
        m = _wp(seg) if m is None else m.union(_wp(seg))
    for p in pts[1:-1]:
        m = m.union(_wp(cq.Solid.makeSphere(od / 2, p)))
    return m


def soften(part, r):
    """把棱倒圆（半径 r），看着像成品而不是毛坯。倒不了（棱太短、太挤）就减半再试，实在不行原样返回，不报错。"""
    for k in (1.0, 0.5, 0.25):
        try:
            return part.edges().fillet(r * k)
        except Exception:
            continue
    return part


def block(w, d, h, r=None):
    """圆角方块：宽 w（X）、深 d（Y）、高 h，中心在原点、底在 z=0，竖着的四条棱倒圆（r 不给取最短边的 8%）。
    控制箱、电源盒、仪表盒、垫块这类实心的方东西用它。"""
    r = r if r is not None else min(w, d) * 0.08
    m = cq.Workplane('XY').box(w, d, h, centered=(True, True, False))
    if r > 0:
        try:
            m = m.edges('|Z').fillet(min(r, min(w, d) * 0.45))
        except Exception:
            pass
    return m


def _cut_box(face, u, v, cw, ch, w, d, h, depth):
    """外壳某一面上、以 (u, v) 为中心、cw × ch 的一块，穿透壁厚的切刀。"""
    if face == 'top':
        return cq.Workplane('XY').box(cw, ch, depth, centered=True).translate((u, v, h))
    if face in ('front', 'back'):
        y = -d / 2 if face == 'front' else d / 2
        return cq.Workplane('XY').box(cw, depth, ch, centered=True).translate((u, y, v))
    if face in ('left', 'right'):
        x = -w / 2 if face == 'left' else w / 2
        return cq.Workplane('XY').box(depth, cw, ch, centered=True).translate((x, u, v))
    raise ValueError(f'外壳没有「{face}」这一面（只有 top、front、back、left、right）')


def casing(w, d, h, t=None, r=None, windows=(), vents=()):
    """钣金外壳（罩在设备外面的壳）：宽 w（X）、深 d（Y）、高 h，中心在原点、底在 z=0，底面敞开，里面是空的。
    t 板厚（不给取 2），r 圆角（不给取最短边的 6%）。
    windows：开口，每个是 (面, u, v, 宽, 高)，圆孔是 (面, u, v, 直径)。面：'top'、'front'（−Y）、'back'、'left'（−X）、'right'。
        顶面的 u、v 是 X、Y；前后面的 u 是 X、v 是离底面的高度；左右面的 u 是 Y、v 是离底面的高度。
    vents：散热百叶，每个是 (面, u, v, 宽, 高)，在这块地方开一排横缝。
    例：casing(400, 340, 170, windows=[('top', -90, 60, 120, 90), ('front', 150, 40, 12)], vents=[('right', 0, 100, 80, 50)])"""
    t = t or 2.0
    r = r if r is not None else min(w, d, h) * 0.06
    m = cq.Workplane('XY').box(w, d, h, centered=(True, True, False))
    if r > t:
        try:
            m = m.edges('|Z').fillet(r)
            m = m.edges('>Z').fillet(r * 0.6)
        except Exception:
            pass
    try:
        m = m.faces('<Z').shell(-t)
    except Exception:
        # 圆角太挤抽不了壳：退回直角的壳
        m = cq.Workplane('XY').box(w, d, h, centered=(True, True, False)).faces('<Z').shell(-t)
    depth = max(t * 6, r * 2.2, 8.0)
    for win in windows:
        face, u, v = win[0], win[1], win[2]
        if len(win) == 4:
            dia = win[3]
            axis = {'top': 'XY', 'front': 'XZ', 'back': 'XZ', 'left': 'YZ', 'right': 'YZ'}.get(face)
            if axis is None:
                raise ValueError(f'外壳没有「{face}」这一面（只有 top、front、back、left、right）')
            c = cq.Workplane(axis).circle(dia / 2).extrude(depth / 2, both=True)
            pos = {'top': (u, v, h), 'front': (u, -d / 2, v), 'back': (u, d / 2, v), 'left': (-w / 2, u, v), 'right': (w / 2, u, v)}[face]
            m = m.cut(c.translate(pos))
        else:
            m = m.cut(_cut_box(face, u, v, win[3], win[4], w, d, h, depth))
    for face, u, v, vw, vh in vents:
        slot = max(2.0, min(vh / 6.0, 6.0))
        n = max(2, int(vh // (slot * 2.2)))
        for i in range(n):
            off = (i - (n - 1) / 2) * slot * 2.2
            if face == 'top':
                m = m.cut(_cut_box(face, u, v + off, vw, slot, w, d, h, depth))
            else:
                m = m.cut(_cut_box(face, u, v + off, vw, slot, w, d, h, depth))
    return m


# ───────── 标准紧固件（用开源库 cq_warehouse，Apache-2.0；尺寸是 ISO 标准里的） ─────────

_SCREWS = {'hex': ('HexHeadScrew', 'iso4014'), 'socket': ('SocketHeadCapScrew', 'iso4762'), 'button': ('ButtonHeadScrew', 'iso7380_1'),
           'countersunk': ('CounterSunkScrew', 'iso10642'), 'set': ('SetScrew', 'iso4026')}
_NUTS = {'hex': ('HexNut', 'iso4032'), 'thin': ('HexNut', 'iso4035')}


def _fastener_lib():
    try:
        import cq_warehouse.fastener as lib
        return lib
    except Exception as e:
        raise RuntimeError(f'标准件库（cq_warehouse）没装好，这次先不用标准件，用圆柱代替螺栓并在回答里说明：{e}')


def _plain(x):
    """库里的零件是带规格的特殊对象，平移、旋转不了；换成普通实体。"""
    return _wp(cq.Shape.cast(x.wrapped))


def _size_of(cls, kind, size):
    """'M12' → 库里的写法 'M12-1.75'（粗牙）；库里没有这个规格就报出有哪些。"""
    have = sorted(cls.sizes(kind), key=lambda x: float(x.split('-')[0][1:]) if x[:1] == 'M' else 0.0)
    want = str(size).strip().upper().replace('×', '-').replace('X', '-')
    if want in have:
        return want
    hit = [x for x in have if x.split('-')[0] == want.split('-')[0]]
    if hit:
        return hit[0]
    raise ValueError(f'没有 {size} 这个规格，有的是：' + '、'.join(dict.fromkeys(x.split('-')[0] for x in have)))


def screw(size, length, kind='hex'):
    """标准螺栓 / 螺钉。size 写 'M12'，length 杆长（mm）。kind：hex 六角头（ISO 4014）、socket 内六角圆柱头（ISO 4762）、
    button 内六角圆头（ISO 7380）、countersunk 沉头（ISO 10642）、set 紧定螺钉（ISO 4026）。
    头在上、杆朝下：头的支承面在 z=0，杆往 −Z 伸 length。螺纹画成光杆（外形和尺寸是对的，文件小）。"""
    lib = _fastener_lib()
    if kind not in _SCREWS:
        raise ValueError(f'螺钉没有「{kind}」这种（有 ' + '、'.join(_SCREWS) + '）')
    cls = getattr(lib, _SCREWS[kind][0])
    return _plain(cls(size=_size_of(cls, _SCREWS[kind][1], size), length=float(length), fastener_type=_SCREWS[kind][1], simple=True))


def nut(size, kind='hex'):
    """标准六角螺母（ISO 4032；kind='thin' 是薄螺母 ISO 4035）。底面在 z=0，往上长。"""
    lib = _fastener_lib()
    if kind not in _NUTS:
        raise ValueError(f'螺母没有「{kind}」这种（有 ' + '、'.join(_NUTS) + '）')
    cls = getattr(lib, _NUTS[kind][0])
    return _plain(cls(size=_size_of(cls, _NUTS[kind][1], size), fastener_type=_NUTS[kind][1], simple=True))


def washer(size):
    """标准平垫圈（ISO 7089）。底面在 z=0。"""
    lib = _fastener_lib()
    # 尺寸用库里的（内径、外径、厚度），形状自己建：库里建出来的垫圈过不了实体检查
    d = lib.PlainWasher(size=_size_of(lib.PlainWasher, 'iso7089', size), fastener_type='iso7089').washer_data
    return cq.Workplane('XY').circle(float(d['d2']) / 2).circle(float(d['d1']) / 2).extrude(float(d['h']))


def hole_dia(size, fit='normal'):
    """这个规格的螺栓要开多大的孔（mm）。fit：close 紧、normal 一般、loose 松 是过孔；tap 是攻丝前的底孔。"""
    lib = _fastener_lib()
    one = lib.HexHeadScrew(size=_size_of(lib.HexHeadScrew, 'iso4014', size), length=20.0, fastener_type='iso4014', simple=True)
    if fit == 'tap':
        return float(one.tap_hole_diameters['Hard'])
    return float(one.clearance_hole_diameters[{'close': 'Close', 'normal': 'Normal', 'loose': 'Loose'}.get(str(fit).lower(), 'Normal')])


def circle_points(n, r, start=0):
    """半径 r 的圆上均布 n 个点 [(x, y), …]（从 start 度开始）：法兰螺栓孔的位置。"""
    return [(r * math.cos(math.radians(start + 360.0 * i / n)), r * math.sin(math.radians(start + 360.0 * i / n))) for i in range(n)]


def bolt_holes(part, points, size, fit='normal', axis='Z'):
    """在零件上打一组螺栓孔，孔径按螺栓规格取（M12 的一般过孔是 14）。points 是 [(x, y), …]，沿 axis 方向打穿整个零件
    （axis='X' 时点是 (y, z)，axis='Y' 时点是 (x, z)）。fit='tap' 打攻丝底孔。两个要连在一起的零件用同一组 points，孔就对得上。"""
    d = hole_dia(size, fit)
    b = _shape(part).BoundingBox()
    plane, lo, hi = {'Z': ('XY', b.zmin, b.zmax), 'X': ('YZ', b.xmin, b.xmax), 'Y': ('XZ', b.ymin, b.ymax)}[axis.upper()]
    span = hi - lo + 2.0
    wp = cq.Workplane(plane).pushPoints(list(points)).circle(d / 2).extrude(span, both=True)
    mid = (lo + hi) / 2
    return part.cut(wp.translate({'Z': (0, 0, mid), 'X': (mid, 0, 0), 'Y': (0, mid, 0)}[axis.upper()]))


def _at_points(one, points, z):
    m = None
    for x, y in points:
        k = one.translate((x, y, z))
        m = k if m is None else m.add(k)
    return _wp(cq.Compound.makeCompound([v for v in m.vals() if isinstance(v, cq.Shape)]))


def bolts(points, size, length, z=0, kind='hex', up=False, washer=False):
    """一组螺栓：每个点一颗，头压在高度 z 的面上、杆朝下穿过去（up=True 反过来：头在下面、杆朝上）。返回一个零件（明细里是「× 几」）。
    washer=True：头下面留出垫圈的厚度（垫圈另外用 washers(points, size, z) 放，是单独一个零件）。"""
    one = screw(size, length, kind)
    lift = _shape(globals()['washer'](size)).BoundingBox().zlen if washer else 0.0
    if up:
        one = one.rotate((0, 0, 0), (1, 0, 0), 180)
        lift = -lift
    return _at_points(one, points, z + lift)


def nuts(points, size, z=0, kind='hex', below=True):
    """一组螺母：贴着高度 z 的面，在它下面（below=False 在它上面）。配从上面穿下来的螺栓时，z 是最下面那块板的底面。"""
    one = nut(size, kind)
    h = _shape(one).BoundingBox().zlen
    return _at_points(one, points, z - h if below else z)


def washers(points, size, z=0, below=False):
    """一组平垫圈：放在高度 z 的面上（below=True 贴在这个面的下面）。"""
    one = washer(size)
    return _at_points(one, points, z - _shape(one).BoundingBox().zlen if below else z)


def place(part, x=0, y=0, z=0, rx=0, ry=0, rz=0):
    """摆放：先绕原点转（rx、ry、rz 是绕 X、Y、Z 轴的角度，按这个顺序），再平移到 (x, y, z)。"""
    for ang, axis in ((rx, (1, 0, 0)), (ry, (0, 1, 0)), (rz, (0, 0, 1))):
        if ang:
            part = part.rotate((0, 0, 0), axis, ang)
    return part.translate((x, y, z)) if (x or y or z) else part


def ring(part, n, r, z=0, start=0):
    """把同一个零件在半径 r 的圆上均布 n 个（从 start 度开始），高度 z，合成一个零件。"""
    m = None
    for i in range(n):
        a = math.radians(start + 360.0 * i / n)
        one = part.translate((r * math.cos(a), r * math.sin(a), z))
        m = one if m is None else m.union(one)
    return m


def _shape(x):
    if isinstance(x, cq.Assembly):
        return x.toCompound()
    if isinstance(x, cq.Workplane):
        vals = [v for v in x.vals() if isinstance(v, cq.Shape)]
        if not vals:
            raise ValueError('里面没有实体')
        return vals[0] if len(vals) == 1 else cq.Compound.makeCompound(vals)
    if isinstance(x, cq.Shape):
        return x
    raise TypeError(f'不是 cadquery 的零件（是 {type(x).__name__}）')


def _gap(a, b):
    """两个包围盒之间隔多远（重叠是 0）。"""
    d = [max(0.0, a.xmin - b.xmax, b.xmin - a.xmax), max(0.0, a.ymin - b.ymax, b.ymin - a.ymax), max(0.0, a.zmin - b.zmax, b.zmin - a.zmax)]
    return math.sqrt(sum(x * x for x in d))


# 零件的颜色按用途定（看名字）：一眼分得出本体、接口、支撑、动力、管线。认不出用途的轮着用后面那组
_COLOR_BY_USE = [
    (('阀',), (0.80, 0.24, 0.20)),                                             # 阀门：红
    (('电机', '减速', '马达', '驱动'), (0.16, 0.40, 0.80)),                      # 电机：蓝
    (('泵', '风机', '压缩机'), (0.12, 0.56, 0.52)),                             # 泵、风机：青绿
    (('盘管', '换热管', '加热', '冷凝'), (0.82, 0.50, 0.26)),                    # 换热件：铜
    (('法兰', '接管', '管口', '人孔', '手孔', '视镜', '放料', '进料', '出料', '排气', '排液', '放空'), (0.58, 0.64, 0.73)),       # 接口：深一点的钢色
    (('仪表', '压力表', '温度计', '控制', '电箱', '电柜', '显示', '面板', '仪表盘'), (0.92, 0.91, 0.86)),   # 仪表电控：米白
    (('外壳', '机壳', '罩壳', '护罩', '箱体', '面板', '门板'), (0.90, 0.90, 0.88)),   # 外壳、面板：喷塑的浅灰白
    (('夹套', '保温', '罩'), (0.30, 0.62, 0.74)),                               # 夹套、保温：蓝灰
    (('机架', '支腿', '底座', '鞍座', '支架', '托板', '底板', '支座', '框架', '撬', '立柱', '平台'), (0.25, 0.28, 0.34)),   # 支撑：深灰
    (('垫圈', '螺栓', '螺钉', '螺母', '螺柱'), (0.80, 0.82, 0.85)),                # 紧固件：镀锌的亮灰
    (('脚垫', '垫', '密封', '胶'), (0.17, 0.17, 0.19)),                         # 橡胶件：黑
    (('搅拌', '桨', '轴', '柱', '销', '杆', '螺'), (0.88, 0.89, 0.91)),                                 # 搅拌、轴：亮银
    (('管箱', '筒体', '封头', '壳体', '罐', '釜', '盖', '本体', '塔', '容器'), (0.78, 0.81, 0.86)),   # 本体：不锈钢
    (('管线', '管道', '管路', '管'), (0.85, 0.66, 0.22)),                        # 管线：黄
]
_COLORS = [(0.72, 0.76, 0.82), (0.62, 0.55, 0.78), (0.80, 0.70, 0.52), (0.50, 0.72, 0.62), (0.78, 0.58, 0.62), (0.55, 0.68, 0.82), (0.82, 0.80, 0.62)]


# 零件怎么做出来（看名字猜，用来在预览里分组、列清单）；前面的先认。给了 info 的按给的
_MAKE_BY_USE = [
    ('钣金件', ('外壳', '机壳', '护罩', '罩壳', '面板', '托板', '底板', '盖板', '隔板', '挡板', '箱体', '仪表盘', '门板', '托盘', '底盘', '安装板', '支板', '压板')),
    ('外购件', ('电机', '减速', '马达', '驱动', '泵', '风机', '压缩机', '阀', '仪表', '压力表', '温度计', '传感', '探头', '轴承', '密封', '螺栓', '螺钉', '螺母',
               '垫圈', '螺柱', '脚轮', '触摸屏', '显示', '电箱', '电柜', '控制', '开关', '接头', '联轴', '加热棒', '视镜', '爆破片', '流量计', '电源')),
    ('机加工', ('法兰', '平盖', '釜盖', '搅拌', '桨', '轴')),
    ('型材焊接', ('机架', '框架', '支腿', '撬', '立柱', '底座', '鞍座', '支架', '支座', '平台', '横梁')),
    ('卷板焊接', ('筒体', '封头', '夹套', '壳体', '管箱', '罐体', '釜体', '内胆', '塔体')),
    ('管件', ('接管', '管口', '管线', '管道', '管路', '盘管', '进口', '出口', '放料', '进料', '出料', '排气', '排液', '放空')),
    ('机加工', ('盖', '块', '座', '环', '套', '柱', '销', '杆')),
]


def _make_for(name):
    for make, words in _MAKE_BY_USE:
        if any(w in name for w in words):
            return make
        if make == '管件' and (name.endswith('口') or name.endswith('管')):
            return make
    return '其他'


def _info_of(name, info):
    """info 里这个零件写的 (材料, 做法)。可以写成 '316L'、('316L', '机加工')、{'材料': '316L', '做法': '机加工'}。"""
    x = (info or {}).get(name)
    material, make = '', ''
    if isinstance(x, str):
        material = x
    elif isinstance(x, (tuple, list)):
        material = str(x[0]) if len(x) > 0 and x[0] else ''
        make = str(x[1]) if len(x) > 1 and x[1] else ''
    elif isinstance(x, dict):
        material = str(x.get('材料') or x.get('material') or x.get('m') or '')
        make = str(x.get('做法') or x.get('make') or x.get('k') or '')
    return material.strip()[:40], (make.strip() or _make_for(name))[:20]


def _stamp(path, meta):
    """把零件的材料、做法写进 STEP 文件开头的一段注释里（预览读它；CAD 软件不看注释，打开不受影响）。"""
    try:
        import base64
        import json
        raw = base64.b64encode(json.dumps(meta, ensure_ascii=True, separators=(',', ':')).encode('ascii')).decode('ascii')
        note = '/* htcad-meta\n' + '\n'.join(raw[i:i + 72] for i in range(0, len(raw), 72)) + '\n*/\n'
        with open(path, 'rb') as fh:
            data = fh.read()
        at = data.find(b'\n') + 1
        if not data.startswith(b'ISO-10303-21') or at <= 0:
            return
        with open(path, 'wb') as fh:
            fh.write(data[:at] + note.encode('ascii') + data[at:])
    except Exception:
        pass


def _rgb(c):
    """'#RRGGBB' 或 (r, g, b)（0–1 或 0–255）→ (r, g, b)，0–1。"""
    if isinstance(c, str):
        h = c.lstrip('#')
        return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    c = tuple(float(x) for x in c)[:3]
    return tuple(x / 255 for x in c) if max(c) > 1 else c


def _color_for(name, i, colors=None):
    if colors and name in colors:
        try:
            return _rgb(colors[name])
        except Exception:
            pass
    if name.endswith('口'):
        return _COLOR_BY_USE[4][1]
    for words, c in _COLOR_BY_USE:
        if any(w in name for w in words):
            return c
    return _COLORS[i % len(_COLORS)]


def build(name, parts, out='out', force=False, colors=None, info=None):
    """检查并导出一个三维模型。parts：{零件名: 零件}（零件是 cadquery 的 Workplane / Shape / Assembly），按装好的位置放好。
    返回一段文字：总尺寸、每个零件的尺寸、发现的问题。检查通过才导出 out/名称三维模型.step（零件名带在文件里）；
    有问题不导出，改好再运行。改了两次还有、又确认不影响的，加 force=True 照样导出，并在回答里告诉用户还有哪些问题。
    颜色按零件名里的用途自动配（本体银色、接口钢色、支撑深灰、电机蓝、阀门红、管线黄……）；要指定就给 colors={零件名: '#RRGGBB'}。
    预览里能按零件上色、点零件清单、拆开看、按做法摆开看，所以零件要分开给、名字写清楚。
    info：每个零件的材料和做法，预览的零件明细里会列出来。info={'筒体': '316L', '机架': ('Q235 方管', '型材焊接'), '电机': ('', '外购件')}。
    材料只写用户说了的或者确定的，不知道就不写；做法不写会按名字猜（卷板焊接、机加工、钣金件、型材焊接、管件、外购件）。"""
    os.makedirs(out, exist_ok=True)
    if not isinstance(parts, dict):
        parts = {'主体': parts}
    items, problems = [], []
    for key, raw in parts.items():
        try:
            s = _shape(raw)
        except Exception as e:
            problems.append(f'「{key}」没建出来：{e}')
            continue
        vol = s.Volume() if s.Solids() else 0.0
        if vol <= 1e-6:
            problems.append(f'「{key}」不是实体（只有面或线，体积是 0）：要拉伸、旋转成实体')
            continue
        if not s.isValid():
            problems.append(f'「{key}」的几何有毛病（自己和自己打架）：检查草图有没有自交、布尔运算的两个零件是不是只贴了一条线')
        items.append((str(key), s, s.BoundingBox(), vol))
    if not items:
        raise ValueError('没有一个零件是好的：' + '；'.join(problems))

    xs = [(b.xmin, b.xmax, b.ymin, b.ymax, b.zmin, b.zmax) for _, _, b, _ in items]
    lo = [min(x[i] for x in xs) for i in (0, 2, 4)]
    hi = [max(x[i] for x in xs) for i in (1, 3, 5)]
    size = [hi[i] - lo[i] for i in range(3)]
    diag = math.sqrt(sum(x * x for x in size)) or 1.0
    tol = max(0.05, diag * 1e-4)

    # 零件之间：贴着的算连着；一个零件大半埋在另一个的实体里要说；谁都不挨着的是悬空
    n = len(items)
    link = {i: set() for i in range(n)}
    checked = 0
    for i in range(n):
        for j in range(i + 1, n):
            ki, si, bi, vi = items[i]
            kj, sj, bj, vj = items[j]
            if _gap(bi, bj) > tol:
                continue
            checked += 1
            if checked > 400:
                break
            try:
                if si.distance(sj) > tol:
                    continue
            except Exception:
                continue
            link[i].add(j); link[j].add(i)
            try:
                common = si.intersect(sj).Volume()
            except Exception:
                common = 0.0
            small, big = ((ki, vi), (kj, vj)) if vi <= vj else ((kj, vj), (ki, vi))
            if common > small[1] * 0.97:
                problems.append(f'「{small[0]}」整个埋在「{big[0]}」的实体里，外面看不到：如果是内件（搅拌、盘管），把「{big[0]}」做成空心的；如果是放错了位置，挪出来')
            elif common > small[1] * 0.4:
                problems.append(f'「{small[0]}」有 {common / small[1] * 100:.0f}% 埋在「{big[0]}」里：位置或尺寸多半不对（接管、支腿只该插进去一小段）')
    seen, groups = set(), []
    for i in range(n):
        if i in seen:
            continue
        g, todo = [], [i]
        while todo:
            k = todo.pop()
            if k in seen:
                continue
            seen.add(k); g.append(k); todo.extend(link[k] - seen)
        groups.append(g)
    groups.sort(key=lambda g: -sum(items[k][3] for k in g))
    main = groups[0]
    for g in groups[1:]:
        for k in g:
            best = None
            for m in sorted(main, key=lambda m: _gap(items[k][2], items[m][2]))[:4]:
                try:
                    d = items[k][1].distance(items[m][1])
                except Exception:
                    continue
                if best is None or d < best[0]:
                    best = (d, items[m][0])
            near = f'，离最近的「{best[1]}」还有 {best[0]:.1f} mm' if best else ''
            problems.append(f'「{items[k][0]}」悬空，没挨着别的零件{near}：把它挪到贴上，或者补上连接它的零件（支架、管子、法兰）')

    path = os.path.join(out, f'{name}三维模型.step')
    exported = force or not problems
    try:
        if not exported:
            raise RuntimeError('有问题，先不导出')
        assy = cq.Assembly(name='model')
        used, meta = set(), {}
        for i, (key, s, _, _) in enumerate(items):
            nm = key
            while nm in used:
                nm += '_'
            used.add(nm)
            assy.add(s, name=nm, color=cq.Color(*_color_for(key, i, colors)))
            material, make = _info_of(key, info)
            meta[nm] = {'m': material, 'k': make}
        (getattr(assy, 'export', None) or assy.save)(path)
        _stamp(path, {'v': 1, 'parts': meta})
    except Exception:
        if exported:
            cq.exporters.export(cq.Compound.makeCompound([s for _, s, _, _ in items]), path)

    f = lambda v: f'{v:.0f}' if abs(v) >= 100 else f'{v:.1f}'
    lines = [f'已导出 {path}' if exported else '还没有导出文件（有问题，见最后）', f'总尺寸（X × Y × Z）：{f(size[0])} × {f(size[1])} × {f(size[2])} mm，共 {n} 个零件', '零件（X × Y × Z，底面高度 z）：']
    for key, _, b, _ in items:
        material, make = _info_of(key, info)
        lines.append(f'  {key}：{f(b.xlen)} × {f(b.ylen)} × {f(b.zlen)}，z = {f(b.zmin)} ~ {f(b.zmax)}，{make}' + (f'，{material}' if material else ''))
    if problems:
        lines.append(f'发现 {len(problems)} 个问题：')
        lines += [f'  {i + 1}. {p}' for i, p in enumerate(problems)]
        lines.append('文件已按 force=True 导出，回答里要告诉用户上面这些问题。' if exported
                     else '把整段代码改好重新运行。改了两次还有、又确认不影响的，build(…, force=True) 照样导出，并在回答里告诉用户还有哪些问题。')
    else:
        lines.append('检查通过：零件都是完好的实体，都连在一起，没有埋在别的零件里的。再对照上面的尺寸看一眼比例合不合理。')
    return '\n'.join(lines)
