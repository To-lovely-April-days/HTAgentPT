---
name: vessel-drawing
title: 三维模型和外形图
category: 图纸与文档
status: enabled
source: own
description: 要出三维模型（STEP，右边能直接转着看）时用：反应釜、换热器、储罐、泵、撬装、机架、管路、仪器、零件、支架……什么都可以建，不限于釜。普通立式容器还能同时出外形图（DXF）。管道仪表图、工艺流程图不归这里，用「工艺流程图与管道仪表图」。
---

# 三维模型和外形图

用户要什么就建什么：整台设备、一套撬、一个零件都行。做法是按实物的样子，自己用 cadquery 把每个零件画出来、摆到位，交给 htcad.build 检查和导出。每台设备都不一样，形状要从这台设备本身来，不要每次拿同一套形状去拼。

## 先确认：想清楚再写代码
1. 实物长什么样、由哪些零件组成，每个零件是怎么做出来的，就照那个做法画：
   - 车出来、卷出来的（筒体、轴、法兰、手轮、旋钮、泵壳、电机壳）：画半个剖面，回转
   - 板、型材、支架、筋板：画截面，拉伸
   - 钣金外壳、箱体、罩：实心块倒圆后抽壳，再开窗、开孔
   - 弯管、盘管、提手：圆截面沿一条线扫
   - 一头大一头小、方变圆（变径、料斗、风口）：放样
2. 形状和尺寸从哪来：用户给的照用；没给的先用 query_projects、search_documents 查同类产品、以往项目、外购件的样本；查不到的按常规结构估，回答里列出来标「估」。
3. 自己做的零件画到能拿去做：真实的壁厚和板厚、螺栓孔、沉孔、地脚孔、筋板、倒角圆角。外购件（电机、泵、阀门、仪表、轴承）画出它自己的外形和安装尺寸——带散热筋和接线盒的电机、带手轮的阀——不是一个圆柱加一个方块；info 里标「外购件」。
4. 零件之间不能悬空，按实物的装法放：要穿过去的（接管穿过盖子、轴穿过平盖、螺栓穿过法兰）就画成真的穿过去，build 会在被穿过的零件上开孔；焊在、贴在表面的贴着放，可以顶进去一点（不超过壁厚）；套在外面的内孔和里面零件的外径一样大。
5. 要像成品：该有的外壳、脚垫、把手、屏幕、按钮、铭牌位都画上。

## 怎么做
用 run_python，一段代码里做完（每次运行都是全新的环境，改就整段重跑）。单位 mm，Z 朝上。下面这个例子只是示范怎么写，外形不要照抄：
```python
import cadquery as cq, htcad
from htcad import place

W, D, T, H = 150, 52, 14, 70           # 底板长、宽、厚，轴心高
bore, outer = 47, 78                   # 轴承孔、座体外圆
base = (cq.Workplane('XY').box(W, D, T, centered=(True, True, False)).edges('|Z').fillet(10)
        .faces('>Z').workplane().pushPoints([(-58, 0), (58, 0)]).cboreHole(13, 24, 4))      # 两个地脚孔，带沉台
body = (cq.Workplane('XZ').moveTo(-outer / 2, T).lineTo(-outer / 2, H).threePointArc((0, H + outer / 2), (outer / 2, H))
        .lineTo(outer / 2, T).close().extrude(20, both=True))                                # 画侧面的轮廓，前后各拉 20
rib = cq.Workplane('XZ').polyline([(outer / 2, T), (W / 2 - 22, T), (outer / 2, H - 8)]).close().extrude(5, both=True)
seat = base.union(body).union(rib).union(rib.mirror('YZ'))                                   # 筋板画一边，另一边镜像
seat = seat.cut(cq.Workplane('XZ').workplane(offset=-20).center(0, H).circle(bore / 2).extrude(40))   # 轴承孔打通
seat = seat.faces('>Z').workplane().hole(6, 20)                                              # 注油孔
pts = htcad.circle_points(4, 27, start=45)
parts = {
    '轴承座': seat,
    '轴承 6204': cq.Workplane('XZ').workplane(offset=-7).center(0, H).circle(bore / 2).circle(10).extrude(14),   # 外购件画外形
    '压盖': cq.Workplane('XZ').workplane(offset=20).center(0, H).circle(outer / 2 - 4).circle(13).extrude(6),
    '螺钉 M5×16': place(htcad.bolts(pts, 'M5', 16, kind='socket'), rx=90, y=-26, z=H),      # 竖着建好再放倒；穿过压盖拧进座体，孔自动配
}
print(htcad.build('轴承座', parts, info={'轴承座': ('HT250', '铸造后机加工'), '压盖': ('Q235', '机加工')}))
```
- parts 是 {零件名: 零件}，零件名写中文、写用途，一个零件一项，不要全并成一个：预览里按零件上色、有零件清单、能拆开看，全靠这个。一样的零件有几件，并在同一个零件名下，明细里会写「× 几」
- 颜色按零件名里的用途自动配；用户指定了就写 build(…, colors={'外壳': '#2F6FDE'})
- info 写材料和做法：{'筒体': '316L', '机架': ('Q235 方管', '型材焊接'), '电机': ('', '外购件')}。材料只写用户说了的或查到的，不知道就不写；做法不写会按名字猜
- htcad.build 会检查并打印报告，**检查通过才导出** out/名称三维模型.step。报告里有总尺寸和重量、每个零件的尺寸和量出来的最薄处、孔径（「孔 Ø14×8」是 8 个 14 的孔）、自动配好的地方（开了哪些孔、切齐了哪里）、谁挨着谁、要核对的（太薄、会倒）、发现的问题（零件坏了、悬空、大半埋在别的零件里）
- 有问题：照它说的把整段代码改好重跑。改了几次同一个问题还在、又确认不影响的，写 build(…, force=True) 导出，并在回答里告诉用户
- 没问题也要把报告当成图看一遍：比例对不对，该穿过去的地方对方有没有孔，该连着的有没有挨着，最薄处是不是想要的壁厚。有明显不对的改了重跑，每次只改不对的地方；没有就直接写回答
- 想单独量：print(htcad.measure(a, b)) 两个零件隔多远、重叠多少；print(htcad.measure(a)) 一个零件的尺寸、最薄处、孔

## 常用的画法（都是 cadquery，下面每一句都能直接运行）
```python
import cadquery as cq
cq.Workplane('XY').polyline([(0, 0), (60, 0), (60, 8), (8, 8), (8, 50), (0, 50)]).close().extrude(40)             # 拉伸：任意截面（这里是角钢）
cq.Workplane('XZ').polyline([(150, 400), (150, 0), (25, -120), (25, -160), (19, -160), (19, -118), (144, 2), (144, 400)]).close().revolve(360, (0, 0, 0), (0, 1, 0))   # 回转：半个剖面带壁厚，绕 Z 轴（这里是锥底罐）
cq.Workplane('XY').polyline([(0, 0), (0, 70), (8, 78), (150, 78), (158, 70), (158, 0)]).close().revolve(360, (0, 0, 0), (1, 0, 0))   # 横放的回转件：(沿轴线的位置, 半径)，绕 X 轴
cq.Workplane('XY').box(200, 120, 80).edges('|Z').fillet(10).faces('>Z').shell(-2)                                   # 抽壳：去掉顶面，留 2 厚的壳
cq.Workplane('XY').rect(120, 80).workplane(offset=100).circle(30).loft()                                           # 放样：方变圆
path = cq.Workplane('XZ').moveTo(0, 0).lineTo(0, 100).threePointArc((14.6, 135.4), (50, 150)).lineTo(150, 150)
cq.Workplane('XY').circle(16).circle(13).sweep(path)                                                               # 扫掠：弯管
cq.Workplane('XY').center(60, 0).circle(6).sweep(cq.Workplane('XY').add(cq.Wire.makeHelix(30, 180, 60)), isFrenet=True)   # 盘管：螺距 30、高 180、半径 60
plate = cq.Workplane('XY').circle(100).extrude(12).faces('>Z').workplane().polarArray(80, 0, 360, 8).hole(14)      # 一圈均布的孔
plate.faces('>Z').workplane().rarray(20, 20, 3, 3).hole(6)                                                         # 一排排的孔
cq.Workplane('YZ').workplane(offset=95).center(0, 60).rarray(1, 9, 1, 7).slot2D(90, 3.5).extrude(10)               # 7 条散热长孔的刀，拿去 cut
fin = cq.Workplane('XY').box(132, 3, 10, centered=(False, True, False)).translate((13, 0, 76))
fin.rotate((0, 0, 0), (1, 0, 0), 15)                                                                               # 散热筋画一条，循环着转一圈并起来
a = cq.Workplane('XY').box(80, 60, 20).edges('|Z').fillet(6).faces('>Z').edges().chamfer(1)                        # 圆角、倒角
a.union(a.mirror('YZ'))   # 还有 a.cut(b)、a.translate((x, y, z))、a.rotate(起点, 终点, 角度)
```

## 帮手（htcad）
- place(零件, x, y, z, rx, ry, rz)：先绕原点转再平移。横放 ry=90，倒过来 rx=180 · ring(零件, n, r, z, start)：在半径 r 的圆上均布 n 个 · soften(零件, r)：把棱倒圆，倒不了会自动减小
- 标准紧固件（ISO 尺寸，M1.6–M56，用的是开源的标准件库）：screw('M12', 50, kind)（hex、socket、button、countersunk、set；头的支承面在 z=0、杆朝下）· nut('M12') · washer('M12') · hole_dia('M12')
- 成组的：pts = htcad.circle_points(8, 95)；bolts(pts, 'M12', 50, z=盖板顶面, washer=True)、nuts(pts, 'M12', z=下法兰底面)、washers(pts, 'M12', z=…)；htcad.bolt_holes(零件, pts, 'M12') 在零件上按同一组点打孔（fit='tap' 攻丝底孔，axis='X' / 'Y' 换方向）
- head(od, kind, up, t)：标准封头的形状（ellip 椭圆、dish 碟形、hemi 半球、cone 锥形；up=False 朝下，这时顶面在 z=0）。封头的曲线不好手画，用它；别的都自己画

## 普通立式容器要外形图（DXF）
用户要 CAD 外形图、管口方位图，而且设备就是「筒体 + 上下椭圆封头」的立式容器时，用 htcad.vessel，一次出 DXF 和 STEP：
```python
import htcad
print(htcad.vessel('30L加氢釜', D=300, L=420, jacket=(30, 60, 420),
    nozzles=[('N1', 0, 0, 60, '搅拌轴'), ('N2', 45, 90, 22, '进气口'), ('N6', None, 0, 32, '底部放料')], leg_h=180))
```
jacket=(间隙, 起始高度, 结束高度)；nozzles 每项 (位号, 方位角°, 离中心 mm, 外径 mm, 用途)，方位角 None 的在底部中心。别的形状只出三维模型，没有 DXF，要如实告诉用户。

## 常见的坑
- 不管什么设备都拿同一套形状拼，电机、泵、阀门画成圆柱加方块
- 'XZ' 平面的正方向朝 -Y：workplane(offset=20) 是往 -Y 走 20；'YZ' 朝 +X
- 圆角、倒角选不到边会报错：在并起来之前、形状还简单的时候做；半径比板厚大也会失败，用 htcad.soften
- 接管只是放在盖子、筒壁的表面上：壁上不会有孔，要让管子真的穿过壁
- 外购件别嵌进薄壁里一半：要么整个穿过去，要么贴着内表面放
- 原地打转：改了重跑、报的还是同一个问题，说明这样改没用，换个做法
- 编造没有依据的尺寸；把外形模型当制造图（壁厚没做强度计算，焊缝、公差都不在这里）

## 该查什么
run_python · query_projects、search_documents（同类产品的尺寸、结构，外购件样本）

## 回答怎么写
一句话说明建了什么（三维模型在右边能直接转着看，有零件明细，可以拖「拆开」看里面、点「摆开」按做法分组看，也能下载 STEP）→ 由哪些零件组成 → 关键尺寸（写了材料的说一下大约多重）→ 哪些尺寸是查到的、用户给的、估的 → 提醒「外形示意，正式图纸以设计出图为准；壁厚按强度计算另算」。管口多的列一张管口表（位号、用途、规格、位置）。
