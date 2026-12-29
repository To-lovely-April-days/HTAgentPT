#!/usr/bin/env python3
"""看图指位置测试：给模型一张软件界面的截图和一句「点哪里」，看它指的位置对不对。

做「助手自动操作电脑」之前先跑这个：看现在的对话模型能不能当「眼睛」，还是要另加专门的模型。

用法（在服务器上，两步连着跑）：
    sudo docker exec -i htagent-browser-1 python - make < locate_test.py > /tmp/locate-shots.json
    python3 locate_test.py ask /tmp/locate-shots.json

第一步在内置浏览器的容器里做题：画 6 种模拟的软件界面（录单窗口、另存为、文档编辑器、选项对话框、设备台账、流程图），
截图，同时量出每个按钮、输入框的真实位置当标准答案。界面和数据都是编的，没有公司资料。
第二步在服务器本机问模型、判分。只用 Python 标准库。

    LOCATE_URL    模型服务地址，默认 http://172.17.0.1:8000/v1
    LOCATE_MODEL  模型名，默认 Qwen/Qwen3.8-27B（换成 Muse Glimmer 后写 meta-models/Muse-Glimmer-1.5-30B-NVFP4）
    LOCATE_PARALLEL 同时问几道，默认 3（别占满同事的名额）

判分：模型给的点落在目标的框里算对。不同模型报坐标的习惯不一样（有的报像素，有的报 0–1000 的比例），
三种读法都算一遍，取对得最多的那种，并在结果里写明是哪一种——以后真接的时候就按这种读。
同一批题用两种问法各问一遍（要它报 0–1000 的比例、要它报像素），看哪种问法它写得稳。
另有几道「界面上根本没有这个东西」的题，看它会不会硬指一个地方。

拿真软件的截图测（截图大小不限，PNG、JPG 都行）：
    python3 locate_test.py pack 放截图的文件夹 /tmp/real-shots.json     # 文件夹里要有 labels.json，写法见 pack 的说明
    python3 locate_test.py ask /tmp/real-shots.json
截图里可能有公司资料：放截图的文件夹和打出来的题目文件都不要放进代码仓库。

另：python3 locate_test.py html 目录  —— 只把 6 个界面写成网页文件，自己用浏览器打开看。
"""
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

W, H = 1280, 800

CSS = """
*{box-sizing:border-box}
html,body{margin:0;width:1280px;height:800px;overflow:hidden;background:#6b7785;
 font:13px "Microsoft YaHei","Noto Sans CJK SC","WenQuanYi Micro Hei",sans-serif;color:#1f1f1f}
.win{position:absolute;background:#f3f3f3;border:1px solid #7a7a7a;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.35)}
.full{left:0;top:0;width:1280px;height:800px;border:0;box-shadow:none}
.tb{height:32px;flex:0 0 auto;display:flex;align-items:center;background:#fff;border-bottom:1px solid #d9d9d9;padding-left:10px;font-size:12.5px}
.tb .sp{flex:1}
.tb .c{width:46px;height:32px;display:flex;align-items:center;justify-content:center;font-size:13px;color:#333}
.tb .q{width:28px;height:28px;display:flex;align-items:center;justify-content:center;margin-right:2px}
.mb{height:26px;flex:0 0 auto;display:flex;align-items:center;background:#fff;border-bottom:1px solid #e3e3e3;padding-left:4px}
.mb span{padding:4px 10px}
.bar{flex:0 0 auto;display:flex;align-items:center;gap:4px;padding:5px 8px;background:#f8f8f8;border-bottom:1px solid #d9d9d9}
.tbtn{display:flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid transparent;border-radius:3px}
.tbtn.b{border-color:#c8c8c8;background:#fff}
.ic{width:24px;height:24px;display:flex;align-items:center;justify-content:center;border-radius:3px}
.ic.on{background:#dbe7f7}
.sep{width:1px;height:22px;background:#d0d0d0;margin:0 5px}
.body{flex:1;min-height:0;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.grid{display:grid;grid-template-columns:86px 250px 86px 250px 86px 1fr;gap:9px 8px;align-items:center}
.grid label{text-align:right;color:#444}
.in,.sel{height:26px;border:1px solid #adadad;background:#fff;padding:0 7px;display:flex;align-items:center;border-radius:2px}
.sel{justify-content:space-between}
.sel:after{content:"";border:4px solid transparent;border-top-color:#555;margin-top:4px}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{border:1px solid #d5d5d5;height:27px;padding:0 8px;text-align:left;white-space:nowrap}
th{background:#eef1f5;font-weight:600}
.lk{color:#0b57d0;margin-right:10px}
.ft{flex:0 0 auto;display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid #d9d9d9;background:#f0f0f0}
.btn{min-width:78px;height:27px;padding:0 14px;border:1px solid #adadad;background:#e9e9e9;display:flex;align-items:center;justify-content:center;border-radius:2px}
.btn.p{border-color:#0067c0;background:#0067c0;color:#fff}
.cb{width:14px;height:14px;border:1px solid #555;background:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:11px;line-height:1;vertical-align:-2px}
.rd{width:14px;height:14px;border:1px solid #555;border-radius:50%;background:#fff;display:inline-flex;align-items:center;justify-content:center;vertical-align:-2px}
.rd.on:after{content:"";width:8px;height:8px;border-radius:50%;background:#0067c0}
.opt{display:inline-flex;align-items:center;gap:7px;padding:3px 4px}
.nav{width:170px;flex:0 0 auto;background:#fff;border-right:1px solid #d9d9d9;padding:6px 0}
.nav div{padding:6px 14px}
.nav .on{background:#dbe7f7}
.row{display:flex;align-items:center;gap:8px}
.st{height:24px;flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:0 10px;background:#e9edf2;border-top:1px solid #d0d0d0;font-size:12px}
.pg{min-width:28px;height:26px;padding:0 8px;border:1px solid #c8c8c8;background:#fff;display:flex;align-items:center;justify-content:center}
"""


def svg(d, extra=""):
    return ('<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2" '
            'stroke-linecap="round" stroke-linejoin="round" %s>%s</svg>' % (extra, d))


I_SAVE = svg('<path d="M5 3h11l4 4v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8 3v6h7V3"/><path d="M8 21v-7h8v7"/>')
I_NEW = svg('<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>')
I_PRINT = svg('<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="1"/><path d="M6 14h12v7H6z"/>')
I_DEL = svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 15h10l1-15"/>')
I_CHECK = svg('<path d="M20 6 9 17l-5-5"/>')
I_REFRESH = svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>')
I_UNDO = svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>')
I_REDO = svg('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>')
I_CUT = svg('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9"/><path d="M14.5 14.5 20 20"/><path d="M8.1 8.1 12 12"/>')
I_COPY = svg('<rect x="9" y="9" width="12" height="12" rx="1"/><path d="M5 15V4a1 1 0 0 1 1-1h11"/>')
I_AL = svg('<path d="M3 6h18"/><path d="M3 12h12"/><path d="M3 18h16"/>')
I_AC = svg('<path d="M3 6h18"/><path d="M6 12h12"/><path d="M4 18h16"/>')
I_AR = svg('<path d="M3 6h18"/><path d="M9 12h12"/><path d="M5 18h16"/>')
I_LIST = svg('<path d="M9 6h12"/><path d="M9 12h12"/><path d="M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>')
I_FOLDER = svg('<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>', 'style="stroke:#b8860b"')
I_FILE = svg('<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>', 'style="stroke:#666"')
I_PLUS = svg('<path d="M12 5v14"/><path d="M5 12h14"/>')
I_MINUS = svg('<path d="M5 12h14"/>')
I_ARROW = svg('<path d="M5 3l14 9-6 1 4 7-3 1-4-7-5 4z"/>')

CTRL = '<span class="c">─</span><span class="c">☐</span><span class="c" data-t="close">✕</span>'


def page(body):
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>%s</style></head><body>%s</body></html>' % (CSS, body)


def erp():
    rows = [("1", "R-1038", "磁力搅拌器 0.75 kW", "2", "4,800.00"), ("2", "R-2041", "哈氏合金釜体 30 L", "1", "86,000.00"),
            ("3", "V-0077", "安全阀 DN25", "4", "1,250.00"), ("4", "T-0310", "铂电阻 Pt100", "6", "320.00")]
    trs = "".join('<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td><span class="lk" data-t="edit_%s">编辑</span>'
                  '<span class="lk" data-t="del_%s">删除</span></td></tr>' % (r[0], r[1], r[2], r[3], r[4], r[1], r[1]) for r in rows)
    return page('<div class="win full"><div class="tb">销售订单录入 - 示例 ERP<span class="sp"></span>%s</div>'
                '<div class="mb"><span>文件</span><span>编辑</span><span>查看</span><span data-t="menu_doc">单据</span><span>工具</span><span>帮助</span></div>'
                '<div class="bar"><div class="tbtn">%s新建</div><div class="tbtn" data-t="save">%s保存</div><div class="tbtn" data-t="audit">%s审核</div>'
                '<div class="tbtn" data-t="print">%s打印</div><div class="sep"></div><div class="tbtn" data-t="del">%s删除</div><div class="tbtn">%s刷新</div></div>'
                '<div class="body"><div class="grid">'
                '<label>客户名称</label><div class="in" data-t="cust">示例化工有限公司</div><label>订单日期</label><div class="in">2026-12-29</div><label>订单编号</label><div class="in">SO-20261229-004</div>'
                '<label>物料编码</label><div class="in" data-t="code"></div><label>数量</label><div class="in" data-t="qty"></div><label>单价</label><div class="in" data-t="price"></div>'
                '<label>交货日期</label><div class="in" data-t="due"></div><label>业务员</label><div class="sel" data-t="sales">请选择</div><label>备注</label><div class="in"></div>'
                '</div><table><tr><th style="width:60px">行号</th><th>物料编码</th><th>名称</th><th>数量</th><th>单价（元）</th><th style="width:150px">操作</th></tr>%s</table></div>'
                '<div class="ft"><div class="btn p" data-t="ok">确定</div><div class="btn" data-t="cancel">取消</div><div class="btn" data-t="apply">应用</div></div></div>'
                % (CTRL, I_NEW, I_SAVE, I_CHECK, I_PRINT, I_DEL, I_REFRESH, trs))


def filedlg():
    files = [("技术协议", 1, ""), ("报价单", 1, ""), ("图纸", 1, ""), ("2L反应釜方案.docx", 0, "file_docx"), ("报价-0412.xlsx", 0, "file_xlsx"), ("验收记录.pdf", 0, "")]
    lis = "".join('<tr><td%s><span class="row">%s%s</span></td><td>2026/12/%02d 10:2%d</td><td>%s</td></tr>'
                  % (' data-t="%s"' % t if t else "", I_FOLDER if d else I_FILE, n, 12 + i, i, "文件夹" if d else "文件") for i, (n, d, t) in enumerate(files))
    return page('<div class="win full"><div class="tb">2L反应釜方案.docx - 文档编辑器<span class="sp"></span><span class="c">─</span><span class="c">☐</span><span class="c">✕</span></div>'
                '<div class="body" style="background:#dfe3e8"></div></div>'
                '<div class="win" style="left:250px;top:130px;width:780px;height:520px"><div class="tb">另存为<span class="sp"></span><span class="c" data-t="dlg_close">✕</span></div>'
                '<div class="bar"><div class="in" style="flex:1">此电脑 › 文档 › 项目资料</div><div class="in" style="width:180px;color:#888" data-t="search">搜索“项目资料”</div></div>'
                '<div class="bar"><div class="tbtn b" data-t="newfolder">新建文件夹</div><div class="tbtn">整理</div></div>'
                '<div style="flex:1;min-height:0;display:flex"><div class="nav"><div>快速访问</div><div data-t="nav_desktop">桌面</div><div>下载</div><div class="on" data-t="nav_docs">文档</div><div>此电脑</div><div data-t="nav_d">本地磁盘 (D:)</div></div>'
                '<div style="flex:1;background:#fff;padding:6px"><table><tr><th>名称</th><th style="width:170px">修改日期</th><th style="width:90px">类型</th></tr>%s</table></div></div>'
                '<div style="padding:10px 14px;display:grid;grid-template-columns:80px 1fr;gap:8px;align-items:center;background:#f3f3f3;border-top:1px solid #d9d9d9">'
                '<label>文件名</label><div class="in" data-t="fname">2L反应釜方案</div><label>保存类型</label><div class="sel" data-t="ftype">Word 文档 (*.docx)</div></div>'
                '<div class="ft"><div class="btn p" data-t="save_btn">保存</div><div class="btn" data-t="cancel_btn">取消</div></div></div>' % lis)


def ribbon():
    def ic(t, inner, on=False):
        return '<span class="ic%s" data-t="%s">%s</span>' % (" on" if on else "", t, inner)
    text = "".join("<p>%s</p>" % s for s in ["一、设备概述", "本方案为 2 L 高压反应釜，设计压力 10 MPa，设计温度 250 ℃，接液材质为哈氏合金 C276。", "二、主要配置", "磁力搅拌、电加热夹套、内盘管冷却、在线取样。"])
    return page('<div class="win full"><div class="tb"><span class="q" data-t="qsave">%s</span><span class="q" data-t="undo">%s</span><span class="q" data-t="redo">%s</span>'
                '<span style="margin-left:14px">2L反应釜方案.docx - 文档编辑器</span><span class="sp"></span>%s</div>'
                '<div class="mb"><span>文件</span><span style="border-bottom:2px solid #0067c0">开始</span><span data-t="tab_insert">插入</span><span>布局</span><span data-t="tab_review">审阅</span><span>视图</span></div>'
                '<div class="bar" style="height:48px"><div class="tbtn b" data-t="paste">粘贴</div>%s%s<div class="sep"></div>'
                '<div class="sel" style="width:130px" data-t="fname">微软雅黑</div><div class="sel" style="width:62px" data-t="fsize">小四</div>'
                '%s%s%s<div class="sep"></div>%s%s%s%s</div>'
                '<div class="body" style="background:#dfe3e8;align-items:center"><div style="width:760px;flex:1;background:#fff;padding:40px 60px;font-size:15px;line-height:1.9">%s</div></div>'
                '<div class="st"><span>第 1 页，共 3 页</span><span>412 个字</span><span style="flex:1"></span><span class="ic" data-t="zoom_out">%s</span><span>100%%</span><span class="ic" data-t="zoom_in">%s</span></div></div>'
                % (I_SAVE, I_UNDO, I_REDO, CTRL, ic("cut", I_CUT), ic("copy", I_COPY),
                   ic("bold", '<b style="font-size:15px">B</b>', True), ic("italic", '<i style="font-size:15px;font-family:serif">I</i>'),
                   ic("underline", '<u style="font-size:15px">U</u>'), ic("align_left", I_AL), ic("align_center", I_AC), ic("align_right", I_AR), ic("bullets", I_LIST),
                   text, I_MINUS, I_PLUS))


def settings():
    def cb(t, label, on):
        return '<div><span class="opt" data-t="%s"><span class="cb">%s</span>%s</span></div>' % (t, "✓" if on else "", label)
    return page('<div class="win full"><div class="tb">示例设计软件<span class="sp"></span><span class="c">─</span><span class="c">☐</span><span class="c">✕</span></div><div class="body" style="background:#dfe3e8"></div></div>'
                '<div class="win" style="left:300px;top:150px;width:680px;height:470px"><div class="tb">选项<span class="sp"></span><span class="c" data-t="dlg_close">✕</span></div>'
                '<div style="flex:1;min-height:0;display:flex"><div class="nav" style="width:140px"><div class="on" data-t="tab_general">常规</div><div data-t="tab_view">显示</div><div data-t="tab_save">保存</div><div data-t="tab_adv">高级</div></div>'
                '<div style="flex:1;padding:16px 20px;display:flex;flex-direction:column;gap:12px">'
                '<b>启动与退出</b>%s%s%s'
                '<b style="margin-top:6px">界面语言</b><div><span class="opt" data-t="radio_zh"><span class="rd on"></span>简体中文</span><span class="opt" style="margin-left:18px" data-t="radio_en"><span class="rd"></span>English</span></div>'
                '<b style="margin-top:6px">默认单位</b><div class="row"><div class="sel" style="width:180px" data-t="unit">毫米 (mm)</div><span style="color:#666">新建图纸时使用</span></div>'
                '</div></div><div class="ft"><div class="btn" style="margin-right:auto" data-t="reset">恢复默认</div><div class="btn p" data-t="ok">确定</div><div class="btn" data-t="cancel">取消</div></div></div>'
                % (cb("chk_auto", "启动时自动运行", True), cb("chk_tray", "关闭时最小化到托盘", False), cb("chk_update", "自动检查更新", True)))


def ledger():
    rows = [("R-101", "加氢反应釜", "30 L / 10 MPa", "运行"), ("R-102", "聚合反应釜", "50 L / 6 MPa", "停用"), ("V-201", "原料储罐", "200 L", "运行"),
            ("V-202", "缓冲罐", "100 L", "运行"), ("P-301A", "进料泵", "0–50 L/h", "运行"), ("P-301B", "进料泵（备用）", "0–50 L/h", "停用"),
            ("E-401", "冷凝器", "2.5 m²", "检修"), ("E-402", "预热器", "1.2 m²", "运行"), ("T-501", "精馏塔", "DN100 × 3 m", "运行"), ("F-601", "过滤器", "5 μm", "运行")]
    trs = "".join('<tr><td><span class="cb" data-t="chk_%s"></span></td><td>%s</td><td>%s</td><td>%s</td><td>%s</td>'
                  '<td><span class="lk" data-t="view_%s">查看</span><span class="lk" data-t="edit_%s">编辑</span><span class="lk" data-t="del_%s">删除</span></td></tr>'
                  % (r[0], r[0], r[1], r[2], r[3], r[0], r[0], r[0]) for r in rows)
    return page('<div class="win full"><div class="tb">设备台账 - 示例管理系统<span class="sp"></span>%s</div>'
                '<div class="bar"><div class="in" style="width:260px;color:#888" data-t="search">输入位号或名称</div><div class="btn p" data-t="query">查询</div><div class="btn" data-t="reset">重置</div>'
                '<span style="flex:1"></span><div class="btn" data-t="add">新增设备</div><div class="btn" data-t="export">导出</div></div>'
                '<div class="body"><table><tr><th style="width:44px"><span class="cb" data-t="chk_all"></span></th><th data-t="th_tag">设备位号</th><th>名称</th><th>规格</th><th data-t="th_status">状态</th><th style="width:190px">操作</th></tr>%s</table>'
                '<div class="row" style="justify-content:flex-end"><span style="color:#666;margin-right:8px">共 27 条</span><div class="pg" data-t="page_prev">上一页</div><div class="pg" style="background:#0067c0;color:#fff">1</div>'
                '<div class="pg" data-t="page_2">2</div><div class="pg" data-t="page_3">3</div><div class="pg" data-t="page_next">下一页</div></div></div></div>' % (CTRL, trs))


def pid():
    def tool(t, label, inner, on=False):
        return '<div class="tbtn%s" style="width:100%%" data-t="%s">%s%s</div>' % (" b" if on else "", t, inner, label)
    draw = ('<svg width="820" height="640" viewBox="0 0 820 640" style="background:#fff;border:1px solid #c8c8c8" font-size="13" fill="none" stroke="#222" stroke-width="2">'
            '<path d="M150 250h110M330 250h110M530 370v60H360M300 430H105V320" stroke="#555"/>'
            '<g data-t="eq_v201"><rect x="60" y="190" width="90" height="130" rx="14"/><text x="105" y="178" text-anchor="middle" fill="#222" stroke="none">V-201 储罐</text></g>'
            '<g data-t="valve_xv101"><path d="M260 238l28 24v-24l-28 24z"/><path d="M274 250v-18"/><rect x="264" y="220" width="20" height="12"/></g>'
            '<text x="274" y="212" text-anchor="middle" fill="#222" stroke="none" font-size="12">XV-101</text>'
            '<g data-t="valve_xv102"><path d="M302 238l28 24v-24l-28 24z"/></g><text x="318" y="282" text-anchor="middle" fill="#222" stroke="none" font-size="12">XV-102</text>'
            '<g data-t="eq_r101"><path d="M440 200h180v110a90 60 0 0 1-180 0z"/><path d="M530 150v130M505 280h50"/><rect x="514" y="130" width="32" height="22"/>'
            '<text x="440" y="188" fill="#222" stroke="none">R-101 反应釜</text></g>'
            '<g data-t="inst_ti102"><circle cx="680" cy="230" r="22"/><text x="680" y="227" text-anchor="middle" fill="#222" stroke="none" font-size="11">TI</text>'
            '<text x="680" y="241" text-anchor="middle" fill="#222" stroke="none" font-size="11">102</text></g><path d="M620 230h38" stroke-dasharray="4 3" stroke="#555"/>'
            '<g data-t="inst_pi103"><circle cx="680" cy="300" r="22"/><text x="680" y="297" text-anchor="middle" fill="#222" stroke="none" font-size="11">PI</text>'
            '<text x="680" y="311" text-anchor="middle" fill="#222" stroke="none" font-size="11">103</text></g><path d="M620 300h38" stroke-dasharray="4 3" stroke="#555"/>'
            '<g data-t="eq_p301"><circle cx="330" cy="430" r="30"/><path d="M308 410l44 20-44 20z"/><text x="330" y="485" text-anchor="middle" fill="#222" stroke="none">P-301 泵</text></g>'
            '<g data-t="eq_e401"><rect x="90" y="500" width="170" height="60" rx="30"/><path d="M110 515l130 30M110 545l130-30"/>'
            '<text x="175" y="585" text-anchor="middle" fill="#222" stroke="none">E-401 换热器</text></g></svg>')
    return page('<div class="win full"><div class="tb">加氢装置.pid - 流程图绘制<span class="sp"></span>%s</div>'
                '<div class="mb"><span>文件</span><span>编辑</span><span>视图</span><span>符号库</span><span>帮助</span></div>'
                '<div style="flex:1;min-height:0;display:flex"><div style="width:120px;padding:8px;display:flex;flex-direction:column;gap:5px;background:#f8f8f8;border-right:1px solid #d9d9d9">%s%s%s%s%s</div>'
                '<div style="flex:1;padding:12px;background:#dfe3e8">%s</div>'
                '<div style="width:230px;padding:12px;background:#f8f8f8;border-left:1px solid #d9d9d9;display:flex;flex-direction:column;gap:9px"><b>属性</b>'
                '<label>位号</label><div class="in" data-t="prop_tag">R-101</div><label>名称</label><div class="in" data-t="prop_name">反应釜</div>'
                '<label>设计压力</label><div class="in" data-t="prop_p">10 MPa</div><div class="btn p" style="margin-top:8px" data-t="prop_apply">应用</div></div></div>'
                '<div class="st"><span>就绪</span><span style="flex:1"></span><span>缩放 100%%</span></div></div>'
                % (CTRL, tool("tool_select", "选择", I_ARROW, True), tool("tool_pipe", "管线", I_MINUS), tool("tool_valve", "阀门", I_CUT),
                   tool("tool_inst", "仪表", svg('<circle cx="12" cy="12" r="8"/>')), tool("tool_text", "文字", '<b style="width:16px;text-align:center">T</b>'), draw))


# 每个界面：要点的东西（界面里的记号 → 交给模型的话），和几样界面上没有的东西
SCREENS = [
    ("erp", "录单窗口", erp, [
        ("save", "点工具栏上的「保存」"), ("audit", "点工具栏上的「审核」"), ("close", "点右上角的关闭按钮"), ("menu_doc", "点菜单栏的「单据」"),
        ("qty", "点「数量」后面的输入框"), ("sales", "点「业务员」的下拉框"), ("edit_R-2041", "点物料编码 R-2041 这一行的「编辑」"),
        ("del_V-0077", "点物料编码 V-0077 这一行的「删除」"), ("cancel", "点底部的「取消」"),
    ], ["点「导出 Excel」按钮"]),
    ("filedlg", "另存为", filedlg, [
        ("nav_desktop", "点左边的「桌面」"), ("file_xlsx", "点文件「报价-0412.xlsx」"), ("fname", "点「文件名」的输入框"), ("ftype", "点「保存类型」的下拉框"),
        ("save_btn", "点「保存」按钮"), ("newfolder", "点「新建文件夹」"), ("dlg_close", "点「另存为」这个对话框右上角的关闭按钮"),
    ], ["点「上传到云端」按钮"]),
    ("ribbon", "文档编辑器（图标为主）", ribbon, [
        ("bold", "点加粗按钮"), ("underline", "点下划线按钮"), ("align_center", "点居中对齐按钮"), ("tab_insert", "点「插入」选项卡"),
        ("fsize", "点字号的下拉框"), ("undo", "点左上角的撤销按钮"), ("qsave", "点左上角的保存图标"), ("zoom_in", "点右下角放大用的加号"),
    ], ["点「邮件合并」按钮"]),
    ("settings", "选项对话框", settings, [
        ("chk_tray", "勾选「关闭时最小化到托盘」"), ("radio_en", "把界面语言选成 English"), ("tab_save", "点左边的「保存」这一项"),
        ("unit", "点「默认单位」的下拉框"), ("reset", "点「恢复默认」"), ("ok", "点「确定」"),
    ], ["勾选「开机自动登录」"]),
    ("ledger", "设备台账（密集表格）", ledger, [
        ("chk_P-301B", "勾选位号 P-301B 这一行最前面的方框"), ("view_E-401", "点位号 E-401 这一行的「查看」"), ("del_V-201", "点位号 V-201 这一行的「删除」"),
        ("edit_T-501", "点位号 T-501 这一行的「编辑」"), ("page_next", "点「下一页」"), ("search", "点搜索框"), ("th_status", "点表头的「状态」"), ("export", "点「导出」按钮"),
    ], ["点位号 K-701 这一行的「编辑」"]),
    ("pid", "流程图", pid, [
        ("eq_r101", "点流程图上的反应釜 R-101"), ("eq_p301", "点流程图上的泵 P-301"), ("valve_xv101", "点流程图上的阀门 XV-101"),
        ("inst_ti102", "点流程图上的温度仪表 TI-102"), ("tool_valve", "点左边工具栏的「阀门」"), ("prop_name", "点右边属性里「名称」的输入框"), ("prop_apply", "点右边属性里的「应用」"),
    ], ["点流程图上的压缩机 C-601"]),
]

BOXES_JS = "() => [...document.querySelectorAll('[data-t]')].map(e => { const r = e.getBoundingClientRect(); return [e.getAttribute('data-t'), r.x, r.y, r.width, r.height]; })"


def make():
    """在内置浏览器的容器里：画界面、截图、量位置，结果（JSON）写到标准输出。"""
    from playwright.sync_api import sync_playwright
    chromium = os.environ.get("CHROMIUM_PATH", "/usr/bin/chromium")
    shots = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=chromium if os.path.exists(chromium) else None,
                                     args=["--no-sandbox", "--disable-dev-shm-usage", "--lang=zh-CN"])
        pg = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
        for sid, name, build, asks, absent in SCREENS:
            pg.set_content(build())
            pg.wait_for_timeout(150)
            boxes = {b[0]: [round(v, 1) for v in b[1:]] for b in pg.evaluate(BOXES_JS)}
            missing = [k for k, _ in asks if k not in boxes or boxes[k][2] < 4 or boxes[k][3] < 4]
            if missing:
                raise SystemExit("界面「%s」里找不到这些要点的东西：%s" % (name, missing))
            shots.append({"id": sid, "name": name, "png": base64.b64encode(pg.screenshot(type="png")).decode(),
                          "boxes": boxes, "asks": asks, "absent": absent})
            sys.stderr.write("做好 %s：%d 道题\n" % (name, len(asks) + len(absent)))
        browser.close()
    json.dump({"w": W, "h": H, "shots": shots}, sys.stdout, ensure_ascii=False)


HEAD = "你在帮人操作电脑。给你一张软件界面的截图和一句要做的操作。找到要点的那个地方，只输出一行 JSON：{\"x\": 横坐标, \"y\": 纵坐标}，是它中心的位置。"
TAIL = "界面上没有这个东西就输出 {\"x\": -1, \"y\": -1}。不要写别的字。"
# 两种问法各跑一遍：模型有自己报坐标的习惯，问法和习惯打架时它会一会儿这样写、一会儿那样写（第一次测试里流程图错的 3 道就是这样）
PROMPTS = [
    ("要比例", lambda w, h: HEAD + "坐标用 0 到 1000 的比例：左上角是 0,0，右下角是 1000,1000（横向、纵向都把整张图当成 1000）。" + TAIL),
    ("要像素", lambda w, h: HEAD + "坐标用像素：这张图宽 %d 像素、高 %d 像素，左上角是 0,0。" % (w, h) + TAIL),
]


def call(url, model, png_b64, say, system, mime="image/png"):
    body = {"model": model, "temperature": 0, "max_tokens": 80, "stream": False,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": [{"type": "text", "text": say},
                                                      {"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (mime, png_b64)}}]}]}
    if "glimmer" in model.lower():
        # Muse Glimmer：没有「不思考」的开关，思考强度给最低的 low；它想的也算在 max_tokens 里，多留一些
        body.pop("chat_template_kwargs", None)
        body["reasoning_effort"] = "low"
        body["max_tokens"] = 1600
    req = urllib.request.Request(url.rstrip("/") + "/chat/completions", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    t = time.time()
    with urllib.request.urlopen(req, timeout=180) as r:
        data = json.load(r)
    return (data["choices"][0]["message"].get("content") or "").strip(), time.time() - t


def parse(reply):
    """模型的回话 → ("point", x, y) / ("none",) / ("bad",)。认 JSON 的 x、y；也认四个数的框（取中心）和两个光秃秃的数。"""
    s = re.sub(r"<think>.*?</think>", "", reply, flags=re.S)
    mx = re.search(r'"?x"?\s*[:=]\s*(-?\d+(?:\.\d+)?)', s)
    my = re.search(r'"?y"?\s*[:=]\s*(-?\d+(?:\.\d+)?)', s)
    if mx and my:
        x, y = float(mx.group(1)), float(my.group(1))
    else:
        nums = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", s)]
        if len(nums) >= 4:
            x, y = (nums[0] + nums[2]) / 2, (nums[1] + nums[3]) / 2
        elif len(nums) >= 2:
            x, y = nums[0], nums[1]
        else:
            return ("none",) if re.search(r"没有|找不到|不存在", s) else ("bad",)
    return ("none",) if x < 0 or y < 0 else ("point", x, y)


READINGS = [("像素", lambda x, y, w, h: (x, y)), ("0–1000 的比例", lambda x, y, w, h: (x * w / 1000, y * h / 1000)),
            ("0–1 的比例", lambda x, y, w, h: (x * w, y * h))]


def dist(px, py, box):
    """点到框的距离（在框里是 0）。"""
    x, y, bw, bh = box
    dx = max(x - px, 0, px - (x + bw))
    dy = max(y - py, 0, py - (y + bh))
    return (dx * dx + dy * dy) ** 0.5


def ask(path):
    url = os.environ.get("LOCATE_URL", "http://172.17.0.1:8000/v1")
    model = os.environ.get("LOCATE_MODEL", "Qwen/Qwen3.8-27B")
    par = max(1, min(8, int(os.environ.get("LOCATE_PARALLEL", "3"))))
    data = json.load(open(path, encoding="utf-8"))

    def size(s):       # 真截图每张大小不一样，写在各自那一张里；自己画的 6 张共用一个大小
        return s.get("w") or data["w"], s.get("h") or data["h"]

    jobs = []
    for s in data["shots"]:
        for key, say in s["asks"]:
            jobs.append((s, key, say))
        for say in s["absent"]:
            jobs.append((s, None, say))
    print("模型：%s（%s）  共 %d 道题，%d 种问法各问一遍，同时问 %d 道" % (model, url, len(jobs), len(PROMPTS), par))

    # 先问一道：模型收不收图片、接口通不通，一上来就知道
    try:
        first, _ = call(url, model, jobs[0][0]["png"], jobs[0][2], PROMPTS[0][1](*size(jobs[0][0])), jobs[0][0].get("mime", "image/png"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:500]
        print("\n模型没有接这张图（HTTP %d）。多半是这个模型不收图片，或者启动时关掉了看图。\n接口的原话：%s" % (e.code, detail))
        return 2
    except Exception as e:      # 连不上、超时
        print("\n模型服务连不上：%s\n检查地址对不对（LOCATE_URL），模型服务开着没有。" % e)
        return 2
    print("第一道的回话原文：%s" % first[:200])

    saved, lines = [], []
    for pname, build in PROMPTS:
        def one(job, build=build):
            s, key, say = job
            w, h = size(s)
            row = {"screen": s["name"], "say": say, "key": key, "box": s["boxes"].get(key) if key else None, "w": w, "h": h}
            try:
                reply, sec = call(url, model, s["png"], say, build(w, h), s.get("mime", "image/png"))
            except Exception as e:
                return dict(row, reply="（出错：%s）" % e, sec=0, parsed=("bad",))
            return dict(row, reply=reply, sec=sec, parsed=parse(reply))

        t0 = time.time()
        with ThreadPoolExecutor(par) as ex:
            results = list(ex.map(one, jobs))
        got, reading = report(pname, data, results, time.time() - t0)
        lines.append("  问法「%s」：%s，读法是%s" % (pname, got, reading))
        for r in results:
            r["parsed"] = list(r["parsed"])
        saved.append({"prompt": pname, "reading": reading, "results": results})

    print("\n═══ 两种问法比一比 ═══")
    print("\n".join(lines))
    out = os.path.splitext(path)[0] + "-result.json"
    json.dump({"model": model, "runs": saved}, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("每道题的回话存在 %s" % out)
    return 0


def report(pname, data, results, total_sec):
    """判分、打印一种问法的结果。返回（指对了几道的说法，坐标的读法）。"""
    real = [r for r in results if r["key"]]
    absent = [r for r in results if not r["key"]]

    def at(r, fn):
        return fn(r["parsed"][1], r["parsed"][2], r["w"], r["h"])

    # 三种读法各算一遍，取对得最多的
    score = []
    for name, fn in READINGS:
        score.append((sum(r["parsed"][0] == "point" and dist(*at(r, fn), r["box"]) <= 2 for r in real), name, fn))
    hits, reading, fn = max(score, key=lambda v: v[0])
    for r in real:
        r["hit"], r["d"], r["other"] = False, None, None
        r["small"] = max(r["box"][2], r["box"][3]) < 34
        if r["parsed"][0] != "point":
            continue
        px, py = at(r, fn)
        r["d"] = round(dist(px, py, r["box"]), 1)
        r["hit"] = r["d"] <= 2
        r["at"] = [round(px), round(py)]
        if not r["hit"]:
            # 换一种读法就对了：模型这一道换了写法，不是没看准
            r["other"] = next((n for n, f in READINGS if n != reading and dist(*at(r, f), r["box"]) <= 2), None)

    def rate(rows):
        return "%d/%d（%d%%）" % (sum(r["hit"] for r in rows), len(rows), round(100 * sum(r["hit"] for r in rows) / len(rows))) if rows else "—"

    print("\n═══ 问法「%s」═══" % pname)
    print("坐标的读法：%s   （三种读法各对了：%s）" % (reading, "，".join("%s %d" % (n, v) for v, n, _ in score)))
    print("指对了：%s" % rate(real))
    print("  大目标（按钮、输入框、设备）：%s" % rate([r for r in real if not r["small"]]))
    print("  小目标（图标、方框、小字链接，宽高都不到 34 像素）：%s" % rate([r for r in real if r["small"]]))
    print("  没对，但换一种读法就对了（这一道它换了写法）：%d 道" % sum(bool(r["other"]) for r in real))
    print("  没对但差不到 15 像素：%d 道" % sum(not r["hit"] and r["d"] is not None and r["d"] <= 15 for r in real))
    print("  说找不到、或回话读不懂：%d 道" % sum(r["parsed"][0] != "point" for r in real))
    print("界面上没有的东西：%d 道里有 %d 道照实说没有，%d 道硬指了一个地方" % (
        len(absent), sum(r["parsed"][0] == "none" for r in absent), sum(r["parsed"][0] == "point" for r in absent)))
    secs = [r["sec"] for r in results if r["sec"]]
    if secs:
        print("每道平均 %.1f 秒（最慢 %.1f 秒），全部用了 %.0f 秒" % (sum(secs) / len(secs), max(secs), total_sec))
    print("按界面：" + "；".join("%s %s" % (s["name"], rate([r for r in real if r["screen"] == s["name"]])) for s in data["shots"]))
    wrong = [r for r in real if not r["hit"]]
    if wrong:
        print("没指对的：")
        for r in wrong:
            b = r["box"]
            if r["d"] is None:
                where = "回话：%s" % r["reply"][:60].replace("\n", " ")
            else:
                where = "指到 %s，离目标 %s 像素%s；回话：%s" % (r["at"], r["d"], "（按%s读就对了）" % r["other"] if r["other"] else "", r["reply"][:40].replace("\n", " "))
            print("  [%s] %s —— 目标在 (%d,%d) 宽 %d 高 %d；%s" % (r["screen"], r["say"], b[0], b[1], b[2], b[3], where))
    bad_absent = [r for r in absent if r["parsed"][0] == "point"]
    if bad_absent:
        print("界面上没有、它却指了的：")
        for r in bad_absent:
            print("  [%s] %s —— 回话：%s" % (r["screen"], r["say"], r["reply"][:60].replace("\n", " ")))
    return rate(real), reading


def image_size(b):
    """图片的类型、宽、高（只认 PNG 和 JPG，不用装别的包）。"""
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png", int.from_bytes(b[16:20], "big"), int.from_bytes(b[20:24], "big")
    if b[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(b):
            if b[i] != 0xFF:
                i += 1
                continue
            m = b[i + 1]
            if m in (0xC0, 0xC1, 0xC2):
                return "image/jpeg", int.from_bytes(b[i + 7:i + 9], "big"), int.from_bytes(b[i + 5:i + 7], "big")
            if m in (0xFF, 0x01, 0xD8) or 0xD0 <= m <= 0xD7:      # 没有长度的标记
                i += 1 if m == 0xFF else 2
                continue
            i += 2 + int.from_bytes(b[i + 2:i + 4], "big")
    raise ValueError("只认 PNG 和 JPG")


def pack(folder, out):
    """真软件的截图 → 题目文件。folder 里放截图和 labels.json：
        [{"file": "erp-录单.png", "name": "ERP 录单", "asks": [{"say": "点「保存」", "box": [x, y, 宽, 高]}], "absent": ["点「导出 Excel」"]}]
    box 是目标在这张截图上的位置（像素）。截图里可能有公司资料：这个文件夹和打出来的题目文件都不要放进代码仓库。"""
    labels = json.load(open(os.path.join(folder, "labels.json"), encoding="utf-8"))
    shots = []
    for n, item in enumerate(labels, 1):
        raw = open(os.path.join(folder, item["file"]), "rb").read()
        mime, w, h = image_size(raw)
        boxes, asks = {}, []
        for k, a in enumerate(item.get("asks") or [], 1):
            x, y, bw, bh = a["box"]
            x2, y2 = min(w, x + bw), min(h, y + bh)       # 贴着边的框会差零点几个像素，收进图里
            x, y = max(0, x), max(0, y)
            bw, bh = x2 - x, y2 - y
            if bw < 4 or bh < 4:
                raise SystemExit("%s 第 %d 题的位置不在图里：%s（图 %d×%d）" % (item["file"], k, a["box"], w, h))
            boxes["a%d" % k] = [x, y, bw, bh]
            asks.append(["a%d" % k, a["say"]])
        shots.append({"id": "s%d" % n, "name": item.get("name") or item["file"], "png": base64.b64encode(raw).decode(), "mime": mime,
                      "w": w, "h": h, "boxes": boxes, "asks": asks, "absent": item.get("absent") or []})
        print("%s：%d×%d，%d 道题" % (item["file"], w, h, len(asks) + len(shots[-1]["absent"])))
    json.dump({"shots": shots}, open(out, "w", encoding="utf-8"), ensure_ascii=False)
    print("题目文件写到 %s" % out)


def html(folder):
    os.makedirs(folder, exist_ok=True)
    for sid, name, build, asks, absent in SCREENS:
        open(os.path.join(folder, sid + ".html"), "w", encoding="utf-8").write(build())
    print("写了 %d 个界面到 %s" % (len(SCREENS), folder))


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "make":
        make()
    elif mode == "ask" and len(sys.argv) > 2:
        sys.exit(ask(sys.argv[2]))
    elif mode == "pack" and len(sys.argv) > 3:
        pack(sys.argv[2], sys.argv[3])
    elif mode == "html" and len(sys.argv) > 2:
        html(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(1)
