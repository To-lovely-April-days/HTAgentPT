# 从 draw.io 的 P&ID 图形库生成 web/src/pages/chat/blocks/pid/pidSymbols.ts。
# 图形库：https://github.com/jgraph/drawio/tree/v24.7.17/src/main/webapp/stencils/pid （JGraph License 2.0，见 web/public/licenses/drawio-pid-stencils.txt）
# 用法：先把上面目录里的 vessels.xml、pumps.xml 等下载到一个目录，然后
#   python3 web/scripts/pid-stencils.py <放 xml 的目录> > web/src/pages/chat/blocks/pid/pidSymbols.ts
import sys, os, xml.etree.ElementTree as ET

# (代号, 文件, draw.io 里的名字, 中文说明)
PICK = [
    ('jacketed', 'vessels', 'Jacketed Mixing Vessel', '带夹套搅拌釜'),
    ('vessel', 'vessels', 'Vessel (Dished Ends, Legs)', '立式容器（椭圆封头、支腿）'),
    ('column', 'vessels', 'Tower With Packing', '填料塔'),
    ('tank', 'vessels', 'Tank (Conical Roof)', '锥顶储罐'),
    ('filter', 'filters', 'Liquid Filter (Bag, Candle, Cartridge)', '液体过滤器（滤袋 / 滤芯）'),
    ('exchanger', 'heat_exchangers', 'Heat Exchanger (Straight Tubes)', '管壳式换热器（直管）'),
    ('pump', 'pumps', 'Centrifugal Pump 2', '离心泵'),
    ('compressor', 'compressors', 'Compressor', '压缩机'),
    ('mixer', 'mixers', 'In-Line Static Mixer', '管道静态混合器'),
    ('gate', 'valves', 'Gate Valve', '闸阀'),
    ('ball', 'valves', 'Ball Valve', '球阀'),
    ('butterfly', 'valves', 'Butterfly Valve 1', '蝶阀'),
    ('check', 'valves', 'Check Valve 1', '止回阀'),
    ('needle', 'valves', 'Needle', '针阀'),
    ('pneumatic', 'valves', 'Pneumatic Operated', '气动执行机构'),
    ('psv', 'valves', 'Safety PSV 1', '安全阀'),
    ('rupture', 'fittings', 'Rupture Disc', '爆破片'),
]
# 生成后的小改动：止回阀的圆点和箭头填黑（图上太小，白的看不清）；气动执行机构只取膜头
DARK = {('check', 1), ('check', 2)}
ONLY_D = {'pneumatic': ('M 29 20 A 20 20 0 0 1 69 20 Z', '气动执行机构：draw.io「Pneumatic Operated」上面的膜头（原图形阀体、膜头、阀杆在一条路径里，这里只取膜头，阀体和阀杆另画）')}


def f(v):
    s = ('%.2f' % float(v)).rstrip('0').rstrip('.')
    return '0' if s == '-0' else s


def convert(sh):
    parts, cur, st, stack = [], [], {'fill': None, 'dash': False}, []

    def shape_el(el):
        t = el.tag
        if t == 'path':
            lx = ly = 0.0
            for c in el:
                a = c.attrib
                if c.tag in ('move', 'line'):
                    cur.append('%s %s %s' % ('M' if c.tag == 'move' else 'L', f(a['x']), f(a['y']))); lx, ly = float(a['x']), float(a['y'])
                elif c.tag == 'quad':
                    x1, y1, x2, y2 = [float(a[k]) for k in ('x1', 'y1', 'x2', 'y2')]
                    c1 = (lx + 2 / 3 * (x1 - lx), ly + 2 / 3 * (y1 - ly)); c2 = (x2 + 2 / 3 * (x1 - x2), y2 + 2 / 3 * (y1 - y2))
                    cur.append('C %s %s %s %s %s %s' % tuple(map(f, (c1[0], c1[1], c2[0], c2[1], x2, y2)))); lx, ly = x2, y2
                elif c.tag == 'curve':
                    cur.append('C ' + ' '.join(f(a[k]) for k in ('x1', 'y1', 'x2', 'y2', 'x3', 'y3'))); lx, ly = float(a['x3']), float(a['y3'])
                elif c.tag == 'arc':
                    cur.append('A %s %s %s %d %d %s %s' % (f(a['rx']), f(a['ry']), f(a.get('x-axis-rotation', 0)), int(float(a['large-arc-flag'])),
                                                          int(float(a['sweep-flag'])), f(a['x']), f(a['y'])))
                    lx, ly = float(a['x']), float(a['y'])
                elif c.tag == 'close':
                    cur.append('Z')
        elif t in ('rect', 'roundrect'):
            x, y, w, h = [float(el.get(k) or 0) for k in ('x', 'y', 'w', 'h')]
            cur.append('M %s %s L %s %s L %s %s L %s %s Z' % tuple(map(f, (x, y, x + w, y, x + w, y + h, x, y + h))))
        elif t == 'ellipse':
            x, y, w, h = [float(el.get(k) or 0) for k in ('x', 'y', 'w', 'h')]
            rx, ry, cy = w / 2, h / 2, y + h / 2
            cur.append('M %s %s A %s %s 0 1 0 %s %s A %s %s 0 1 0 %s %s Z' % tuple(map(f, (x, cy, rx, ry, x + w, cy, rx, ry, x, cy))))

    for blk in ('background', 'foreground'):
        b = sh.find(blk)
        if b is None:
            continue
        for el in b:
            t = el.tag
            if t in ('path', 'rect', 'roundrect', 'ellipse'):
                shape_el(el)
            elif t in ('stroke', 'fill', 'fillstroke'):
                if cur:
                    parts.append({'m': {'stroke': 's', 'fill': 'f', 'fillstroke': 'fs'}[t], 'd': ' '.join(cur), 'fill': st['fill'], 'dash': st['dash']})
                cur.clear()
            elif t == 'fillcolor':
                st['fill'] = el.get('color')
            elif t == 'dashed':
                st['dash'] = el.get('dashed') == '1'
            elif t == 'save':
                stack.append(dict(st))
            elif t == 'restore' and stack:
                st.update(stack.pop())
    return parts


def main(src):
    roots = {}
    L = ['// 设备、阀门的图形：取自 draw.io 的 P&ID 图形库（jgraph/drawio v24.7.17，src/main/webapp/stencils/pid/*.xml，',
         '// Copyright (c) JGraph Ltd，JGraph License 2.0 = Apache License 2.0 加一条：不得用于和 Atlassian Confluence / Jira 集成的应用或插件）。',
         '// 有改动：图形描述换成 svg 路径（坐标是原图形自己的单位，画的时候再缩放到位）；止回阀的圆点和箭头填黑；气动执行机构只取膜头。',
         '// 许可全文见 web/public/licenses/drawio-pid-stencils.txt（随前端一起发布）。微通道反应器、管式反应器、分相器 draw.io 没有，仍用自己画的。',
         '// 这个文件由 web/scripts/pid-stencils.py 生成，改图形请改脚本，不要手改路径。', '',
         "/** m：s 只描边，fs 白底描边，f 只填；dash 虚线；dark 填黑。 */",
         "export interface SymPart { m: 's' | 'f' | 'fs'; d: string; dash?: boolean; dark?: boolean }",
         'export interface Sym { w: number; h: number; p: SymPart[] }', '', 'export const SYM: Record<string, Sym> = {']
    for key, fn, name, cn in PICK:
        if fn not in roots:
            roots[fn] = ET.parse(os.path.join(src, fn + '.xml')).getroot()
        sh = next(s for s in roots[fn].iter('shape') if s.get('name') == name)
        w, h = float(sh.get('w')), float(sh.get('h'))
        if key in ONLY_D:
            d, note = ONLY_D[key]
            L.append('  // ' + note)
            L.append("  %s: { w: %s, h: %s, p: [\n    { m: 'fs', d: '%s' },\n  ] }," % (key, '%g' % w, '%g' % h, d))
            continue
        out = []
        for i, p in enumerate(convert(sh)):
            o = "{ m: '%s', d: '%s'" % (p['m'], p['d'])
            if p['dash']:
                o += ', dash: true'
            if p['fill'] in ('#000000', 'stroke') or (key, i) in DARK:
                o += ', dark: true'
            out.append(o + ' }')
        L.append('  // %s：draw.io「%s」' % (cn, name))
        L.append('  %s: { w: %s, h: %s, p: [\n    %s,\n  ] },' % (key, '%g' % w, '%g' % h, ',\n    '.join(out)))
    L.append('};')
    sys.stdout.write('\n'.join(L) + '\n' + TAIL)


TAIL = open(__file__.replace('pid-stencils.py', 'pid-stencils.tail.ts'), encoding='utf-8').read()

if __name__ == '__main__':
    main(sys.argv[1])
