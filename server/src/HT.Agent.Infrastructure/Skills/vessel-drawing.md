---
name: vessel-drawing
title: 三维模型和外形图
category: 图纸与文档
status: enabled
source: own
description: 要出三维模型（STEP，右边能直接转着看）时用：反应釜、换热器、储罐、撬装、机架、管路、零件、支架……什么都可以建，不限于釜。普通立式容器还能同时出外形图（DXF）。管道仪表图、工艺流程图不归这里，用「工艺流程图与管道仪表图」。
---

# 三维模型和外形图

用户要什么就建什么：整台设备、一套撬、一个零件都行。做法是自己用 cadquery 写代码把每个零件建出来、摆到位，交给 htcad.build 检查和导出。不要把所有东西都套成「筒体 + 椭圆封头 + 三条腿」。

## 先想清楚再写代码
1. 这个东西实际长什么样、由哪些零件组成。例：桌面反应釜是筒体 + 下封头 + 筒体法兰 + 平盖 + 盖上的接管和搅拌电机 + 夹套 + 机架，不是上下两个椭圆封头加三条腿；卧式换热器是横放的筒体 + 两头管箱 + 鞍座；泵撬是底座 + 泵 + 电机 + 管线 + 阀门。
2. 尺寸从哪来：用户给的照用；没给的先用 query_projects、search_documents 查同类产品和以往项目；查不到的按常规比例估，回答里列出来标「估」请用户核对。
3. 每个零件多大、放在哪（底面高度、离中心多远、朝哪边）。零件之间不能悬空，按实物的装法放：
   - 要穿过去的（接管穿过盖子和筒壁、搅拌轴穿过平盖、螺栓穿过法兰）就画成真的穿过去，htcad.build 会在被穿过的零件上开出孔
   - 焊在、贴在表面上的（支腿、支座、耳板）贴着表面放，可以顶进去一点（不超过壁厚），build 会把顶进去的一段切齐
   - 套在外面的（法兰套在筒体上、夹套套在筒体外）内孔和里面零件的外径一样大
4. 要像成品，不是几个方块圆柱堆起来：有外壳的设备（台式仪器、控制柜、带罩的撬）把外壳建出来，上面开窗口、接口孔、散热百叶；方的零件把棱倒圆；该有的脚垫、把手、屏幕、按钮、铭牌位都建上。

## 怎么做
用 run_python，一段代码里做完。单位 mm，Z 朝上。
```python
import cadquery as cq, htcad
from htcad import place

D, L = 160, 130                      # 筒体外径、高
parts = {
    '筒体': htcad.shell(D, L, 5),
    '下封头': htcad.head(D, 'ellip', up=False, t=5),
    '筒体法兰': place(htcad.flange(D, od=D + 60, t=14, bolts=8), z=L - 14),
    '平盖': place(htcad.head(D + 60, 'flat', t=16), z=L),
    '夹套': place(htcad.jacket(D, 100, gap=15, t=3), z=10),
    '搅拌电机': place(htcad.motor(60), z=L + 16),
    '搅拌': place(htcad.agitator(10, 136, 70, 'pitched'), z=L + 16),          # 轴顶到电机底面，穿过平盖
    '进气口': place(htcad.nozzle(12, 40, insert=18), x=62, z=L + 16),       # insert 比盖子厚一点：管子穿过盖子
    '测温口': place(htcad.nozzle(12, 40, insert=18), x=-62, z=L + 16),
    '底部放料': place(htcad.nozzle(16, 40, insert=8), z=-D / 4, rx=180),    # 倒过来装在封头最低点，穿过封头的壁
    '机架': place(htcad.frame(300, 300, 260), z=-250),
    '托板': place(cq.Workplane('XY').rect(260, 260).circle(D / 2 + 2).extrude(8), z=2),      # 夹套的底坐在托板上
}
print(htcad.build('2L桌面反应釜', parts, info={'筒体': '316L', '下封头': '316L', '平盖': '316L'}))
```
- parts 是 {零件名: 零件}，零件名写中文、写用途（「进气口」「左鞍座」），一个零件一项，不要全并成一个：预览里按零件上色、有零件清单、能拆开看，全靠这个
- 颜色按零件名里的用途自动配（本体银色、接口钢色、支撑深灰、电机蓝、泵青绿、阀门红、管线黄、仪表米白、外壳浅灰白）；用户指定了颜色就写 build(…, colors={'外壳': '#2F6FDE'})
- 材料和做法写在 info 里，预览的零件明细会按做法分组列出来（几件、材料、尺寸），用户能复制成表格：build(…, info={'筒体': '316L', '机架': ('Q235 方管', '型材焊接'), '搅拌电机': ('', '外购件')})。材料只写用户说了的或查到的，不知道就不写，不要编；做法不写会按名字猜（卷板焊接、机加工、钣金件、型材焊接、管件、外购件）
- 一样的零件有几件（支腿、均布的接管、脚垫）用 ring 或一次建出来放在同一个零件名下，明细里会写「× 几」
- htcad.build 会检查并打印一份报告，**检查通过才导出** out/名称三维模型.step。报告里有：
  - 总尺寸；写了材料的零件的重量
  - 每个零件的尺寸和高度，量出来的最薄处和孔径（「孔 Ø14×8」是 8 个 14 的孔）
  - 自动配好的地方：在哪个零件上开了孔让谁穿过、谁顶进去的一段被切齐了。实物里两个零件不能占同一块地方，所以重叠的地方它会这样处理；不是你要的就改零件的位置重跑
  - 谁挨着谁：每个零件贴着哪些零件
  - 要核对的（不拦导出）：太薄的地方、重心在支撑外面会倒、没能自动配好的重叠
  - 发现的问题（拦导出）：零件坏了、悬空、大半埋在别的零件里
- 有问题：照它说的把整段代码改好重跑。改了两次还有、又确认不影响的，写 build(…, force=True) 导出，并在回答里告诉用户还有哪些问题
- 没问题也要把报告当成图看一遍再回答，不对就改了重跑：
  - 比例：接管不该比筒体还粗，支腿不该比设备还高，电机不该比釜还大
  - 孔：该穿过去的零件，对方身上有没有对应的孔（孔径和它的外径一样）；不该有孔的地方有没有被开了孔
  - 连接：该连着的有没有挨着（轴和电机、管线和接口、设备和机架）
  - 最薄处：是不是你想要的壁厚、板厚
- 想单独量两个零件：print(htcad.measure(a, b)) 给出隔多远、重叠多少、相对位置；print(htcad.measure(a)) 给出一个零件的尺寸、最薄处、孔

## 现成的零件（htcad，轴线沿 Z、底面在 z=0，建好用 place 摆）
- shell(od, h, t) 筒体（空心）· head(od, kind, up, t) 封头（空心的一层壳，壁厚 t）：ellip 椭圆、dish 碟形、hemi 半球、cone 锥形、flat 平盖（实心的板，t 是板厚）；up=False 朝下
- flange(pipe_od, od, t, bolts) 法兰（套在管子、筒体外面，内孔等于 pipe_od）· nozzle(od, h, insert) 带法兰的接管（insert：管子往 z=0 下面再伸多长，写成比壁厚多一点就穿过了壁）· jacket(vessel_od, h, gap) 夹套
- legs(n, r, h) 支腿（顶在 z=0 往下）· frame(w, d, h, tube, shelves) 方管机架（中心在原点、底在 z=0）
- motor(d, h) 立式电机带减速机 · agitator(shaft_d, length, blade_d, kind) 搅拌（轴顶在 z=0 往下；paddle、pitched、anchor、turbine）
- pipe([(x, y, z), …], od) 管线
- casing(w, d, h, t, r, windows, vents) 钣金外壳（圆角、底面敞开、里面空）：windows 开口 [(面, u, v, 宽, 高)]，圆孔 (面, u, v, 直径)；vents 散热百叶 [(面, u, v, 宽, 高)]。面是 'top'、'front'、'back'、'left'、'right'；顶面的 u、v 是 X、Y，侧面的 v 是离底面的高度
- block(w, d, h, r) 圆角方块（控制箱、电源盒、垫块）· soften(零件, r) 把棱倒圆（倒不了会自动减小，不报错）
- 标准紧固件（ISO 标准尺寸，M1.6–M56）：screw('M12', 50, kind) 螺栓 / 螺钉（hex 六角头、socket 内六角、button 圆头、countersunk 沉头、set 紧定；头的支承面在 z=0、杆朝下）· nut('M12') 螺母 · washer('M12') 平垫圈 · hole_dia('M12') 该开多大的孔
- 用螺栓连起来的两个零件：孔和螺栓用同一组点，孔就对得上
```python
pts = htcad.circle_points(8, 95)                               # 螺栓孔中心圆半径 95，均布 8 个
flange = htcad.bolt_holes(flange, pts, 'M12')                  # 两个零件都按 M12 打过孔（fit='tap' 是攻丝底孔；axis='X' / 'Y' 换方向）
cover = htcad.bolt_holes(cover, pts, 'M12')
parts['垫圈 M12'] = htcad.washers(pts, 'M12', z=146)           # z 是盖板的顶面
parts['螺栓 M12×50'] = htcad.bolts(pts, 'M12', 50, z=146, washer=True)   # 头压在 z 这个面上，杆朝下；washer=True 给垫圈留出厚度
parts['螺母 M12'] = htcad.nuts(pts, 'M12', z=116)              # z 是下面那块法兰的底面，螺母贴在它下面
```
- place(零件, x, y, z, rx, ry, rz)：先绕原点转再平移。横放：ry=90（轴线转到 X 方向）；倒过来：rx=180
- ring(零件, n, r, z, start)：在半径 r 的圆上均布 n 个
没有现成的就用 cadquery 自己建，常用的几句：
```python
cq.Workplane('XY').box(长, 宽, 高)                          # 方块，中心在原点
cq.Workplane('XY').circle(r).extrude(h)                     # 圆柱，底在 z=0
cq.Workplane('XY').circle(R).circle(r).extrude(h)           # 圆管
cq.Workplane('XY').rect(a, b).extrude(h)                    # 方柱
cq.Workplane('XY').polyline([(0, 0), (60, 0), (60, 8), (8, 8), (8, 50), (0, 50)]).close().extrude(40)   # 型材（角钢）
cq.Workplane('XZ').polyline([(0, 0), (50, 0), (30, 40), (0, 40)]).close().revolve(360, (0, 0, 0), (0, 1, 0))   # 回转体（绕 Z 轴）
a.union(b)   a.cut(b)   a.translate((x, y, z))   a.rotate((0, 0, 0), (0, 0, 1), 角度)
a.faces('>Z').workplane().hole(直径)   a.edges('|Z').fillet(半径)
```

## 普通立式容器要外形图（DXF）
用户要 CAD 外形图、管口方位图，而且设备就是「筒体 + 上下椭圆封头」的立式容器时，用 htcad.vessel，一次出 DXF 外形图和 STEP：
```python
import htcad
print(htcad.vessel('30L加氢釜', D=300, L=420, jacket=(30, 60, 420),
    nozzles=[('N1', 0, 0, 60, '搅拌轴'), ('N2', 45, 90, 22, '进气口'), ('N6', None, 0, 32, '底部放料')], leg_h=180))
```
jacket=(间隙, 起始高度, 结束高度)；nozzles 每项 (位号, 方位角°, 离中心 mm, 外径 mm, 用途)，方位角 None 的在底部中心。别的形状目前只出三维模型，没有 DXF，要如实告诉用户。

## 常见的坑
- 没想清楚实物长什么样就套模板
- 零件摆错高度：封头朝下时它的顶面在 z=0；倒过来的接管（rx=180）是从 z=0 往下长
- 接管只是放在盖子、筒壁的表面上：壁上不会有孔。要写 insert 让管子穿过壁
- 支腿、支座顶进容器太深，穿透了壁：容器上会被开出口子。贴着外表面放
- 零件放在机架中间的空当上（机架只有四周的梁）：要加托板、底板
- 一段代码里没做完：每次运行都是全新的环境，改就整段重跑
- 编造没有依据的尺寸；把外形模型当制造图（壁厚没做强度计算，焊缝、公差都不在这里）

## 该查什么
run_python · query_projects、search_documents（同类产品的尺寸、结构）

## 回答怎么写
一句话说明建了什么（三维模型在右边能直接转着看，有零件明细，可以拖「拆开」看里面、点「摆开」按做法分组看，也能下载 STEP）→ 由哪些零件组成 → 关键尺寸（写了材料的说一下大约多重）→ 哪些尺寸是查到的、用户给的、估的 → 提醒「外形示意，正式图纸以设计出图为准；壁厚按强度计算另算」。管口多的列一张管口表（位号、用途、规格、位置）。
