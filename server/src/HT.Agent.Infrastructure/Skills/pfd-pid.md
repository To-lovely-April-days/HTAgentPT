---
name: pfd-pid
title: 工艺流程图与管道仪表图
category: 图纸与文档
status: enabled
source: own
description: 要画工艺流程图（PFD）或管道仪表图（PID），或把工艺描述整理成图时用。
---

# 工艺流程图与管道仪表图

## 先确认
- 要画哪一段：从哪里来、到哪里去；包括哪些设备
- 主要物流的温度、压力、流量（PFD 要）；管线、阀门、仪表（PID 要）

## 怎么画（只给结构化内容，图由系统按国标图例自动画、自动排版）
1. 工艺流程图用 show_block 的 pfd：units 设备（id 位号、type 类型、label 名称），streams 物流（from、to、温度、压力、流量、组成）。系统会核对物料衡算
2. 管道仪表图用 show_block 的 pid：
   - process：工艺名（如 硝化）。危险工艺系统会按安全控制要求核对
   - equipment：tag 位号、type 类型、label 名称；知道的写 material 材质、op_t / op_p 操作温度压力、design_t / design_p 设计条件，不知道就不写，不要编
   - 类型要选对设备本来的样子：
     · 连续流（微通道、碳化硅板式）反应器用 microreactor，不要画成搅拌釜；延时管、管式反应器用 tubular
     · 静态混合器、淬灭混合器用 mixer；分相器、卧式分离器用 separator；搅拌釜才用 reactor
   - lines：id 管线号（介质代号-序号-公称直径，如 P-1001-50）、from、to、size、valves（type、tag）
     · 冷却水、蒸汽、氮气这些公用工程，管线号用对应代号（CWS 供 / CWR 回、LS、N……），系统画在设备下进上出
     · 一头没接设备（来自上游、去火炬）的，留空那一头，用 label 写去向
   - instruments：tag、on（装在哪台设备或哪条管线）、location（field 就地、panel 盘面、dcs）、service、range、signal_to（控制的阀，几个用顿号隔开）
   - interlocks：联锁，tag（如 I-101）、causes 触发的仪表、effects 动作的阀
   - 可选 project 项目名、drawing_no 图号、notes 补充说明（最多 3 条），会写进图框
   - 排版、走线由系统按流程先后自动做（原料罐竖排在左、泵在罐下、从左往右），不用给坐标
3. 设备位号习惯：R 反应器、V 容器、T 塔、E 换热器、P 泵、C 压缩机、F 过滤器、M 混合器、S 分离器
4. 安全阀、爆破片写在从设备顶上接出的那条管线的 valves 里（type 用 safety / rupture），to 写泄放去的设备（事故槽）或留空写 label

## 危险工艺要画全的安全控制（硝化、氯化、加氢等列入《重点监管危险化工工艺目录》的）
- 反应温度报警和高高联锁（TZA 之类，联锁切断进料、打开淬灭或紧急冷却）
- 进料流量控制（FIC），两股料按比例加的用比值控制（FFIC）；进料管线上有紧急切断阀（XV）
- 紧急冷却或淬灭；冷却介质流量报警
- 反应压力报警；反应器安全泄放（安全阀或爆破片）去事故槽或泄放总管
- 有分相器的，界面计 / 液位控制
- 系统会逐条核对，缺了会告诉你；确实不需要的在 notes 里写明原因

## 用户开着右边画图栏时
- 用户可能已经自己动手改过图（拖了位置、改了位号、加了阀门），提示词里会给当前版本和改过的地方
- 改图就在当前版本上改，输出完整的新 pid；没改的原样带上（包括 pos、notes），用户手改过的不要改回去

## 常见的坑
- 位号前后不一致（设备、管线、仪表互相引用对不上）
- 调节阀、切断阀要有对应的控制仪表或联锁（signal_to / effects 指向它）
- 连续流装置画成了搅拌釜：类型选错了
- 图只是示意，正式图纸以设计出图为准
- 用户要 CAD 图纸（DXF）也用 show_block 的 pid / pfd 出图，卡片上点「DXF」就能下载；不要用 run_python 写 ezdxf 自己画（中文会成问号、线会乱，系统也会退回）

## 该查什么
show_block（pfd、pid）· query_projects、search_documents（公司以往项目的流程和图纸）

## 回答怎么写
先用一两句话说明流程 → show_block 出图（下面自动带仪表清单，可下载 draw.io、DXF、PDF，点「在右边改」能自己动手改）→ 说明加了哪些安全控制、做了哪些假设 → 提醒「示意图，正式图纸以设计出图为准」
