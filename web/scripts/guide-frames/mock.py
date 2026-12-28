"""教程画面用的假数据：装成公司服务器（和 RTQEN 客户端的本机入口）回话，够资料夹那几页用。

answer() 回 (状态码, 内容)；内容是 None 表示这个地址没接，服务那头回一个空列表并记一笔（GET /__log 能看到）。
一出戏（scene）一份数据，放在 state['db'] 里，戏里传的、删的、审的都改在这份数据上；换戏就重来。
戏名：staff 普通员工张伟；head 部门主管王建国（多「审核」）；client 张伟开在 RTQEN 客户端里（多本地同步）。
人名、公司名、文件名都是编的。
"""
import io
import json
import re
import time
import zipfile

ME, HEAD, CO1, CO2 = 'u-zhangwei', 'u-wangjianguo', 'u-liting', 'u-chenhao'
DEPT = {'id': 'd-gongyi', 'name': '工艺部'}
PERMS = ['qa.internal', 'qa.public', 'project.search', 'generate.doc', 'translate', 'case.read', 'corpus.upload']
XIEYI, JISUAN, TUZHI, BAOJIA, Y2024 = 'f-xieyi', 'f-jisuan', 'f-tuzhi', 'f-baojia', 'f-2024'
CATS = ['技术协议', '计算书', '图纸', '标准规范', '报价', '产品资料', '操作手册']
MB = 1048576


def frow(id, name, size, at, review='Approved', parse='Parsed', vis='Owner', ver=1, folder=XIEYI, cat='技术协议', **more):
    row = {'id': id, 'folderId': folder, 'title': name.rsplit('.', 1)[0], 'fileName': name, 'fileSize': int(size), 'uploadedAt': at,
           'docCategory': cat, 'customerName': None, 'review': review, 'reviewNote': None,
           'reviewedAt': None if review == 'Pending' else at[:11] + '16:05:00', 'reviewerName': None if review == 'Pending' else '王建国',
           'parseStatus': parse, 'parseError': None, 'visibility': vis, 'classification': 'Internal', 'version': ver, 'olderLive': False,
           'deletedAt': None, 'folderPath': '技术协议', 'shareDepts': None}
    row.update(more)
    return row


def build(scene):
    files = [
        frow('x-wanhua', '万华 500 mL 高压釜技术协议 v3.docx', 3.4 * MB, '2026-12-09T14:20:00', vis='Department', ver=3),
        frow('x-binhua', '滨化 250 mL 反应釜技术协议.pdf', 1.2 * MB, '2026-12-09T11:05:00', review='Pending', parse='Waiting'),
        frow('x-zkkl', '中科科乐 LDPE 连续聚合装置 技术协议.docx', 5.8 * MB, '2026-12-08T17:40:00', parse='Parsing', vis='Departments', ver=2,
             shareDepts=[{'id': 'd-gongyi', 'name': '工艺部'}, {'id': 'd-sheji', 'name': '设计部'}, {'id': 'd-shouhou', 'name': '售后部'}]),
        frow('x-baojia', '2L 反应釜报价明细.xlsx', 86 * 1024, '2026-12-08T09:30:00', review='Pending', parse='Waiting', ver=2, olderLive=True, cat='报价'),
        frow('x-nilong', '尼龙 66 合成装置技术协议（扫描件）.pdf', 22.4 * MB, '2026-12-07T16:12:00', parse='Failed',
             parseError='扫描件，字没读出来。换一份能选中文字的 PDF 或 Word 再传'),
        frow('x-ppt', '高压釜产品介绍 2025.pptx', 14.1 * MB, '2026-12-05T10:02:00', vis='Company', cat='产品资料'),
    ]
    folders = [
        {'id': XIEYI, 'parentId': None, 'name': '技术协议', 'files': 12, 'pending': 0},
        {'id': Y2024, 'parentId': XIEYI, 'name': '2024 年', 'files': 5, 'pending': 0},
        {'id': JISUAN, 'parentId': None, 'name': '计算书', 'files': 7, 'pending': 0},
        {'id': BAOJIA, 'parentId': None, 'name': '报价', 'files': 9, 'pending': 0},
        {'id': TUZHI, 'parentId': None, 'name': '图纸', 'files': 4, 'pending': 0},
    ]
    if scene == 'head':  # 主管自己的资料夹
        files = []
        folders = [{'id': 'f-guifan', 'parentId': None, 'name': '部门规范', 'files': 6, 'pending': 0}, {'id': 'f-peixun', 'parentId': None, 'name': '培训材料', 'files': 3, 'pending': 0}]
    shared = [
        {'id': 's-gb150', 'fileName': 'GB 150.1-2024 压力容器 第 1 部分：通用要求.pdf', 'fileSize': int(8.6 * MB), 'docCategory': '标准规范', 'sharerId': CO1, 'sharerName': '李婷',
         'sharerDept': '设计部', 'visibility': 'Company', 'shareDepts': [], 'sharedAt': '2026-12-09T09:12:00', 'reviewerName': '赵敏', 'reviewedAt': '2026-12-09T10:30:00', 'parseStatus': 'Parsed'},
        {'id': 's-shouce', 'fileName': '磁力搅拌高压釜操作手册 2025 版.docx', 'fileSize': int(4.2 * MB), 'docCategory': '操作手册', 'sharerId': CO2, 'sharerName': '陈浩',
         'sharerDept': '售后部', 'visibility': 'Company', 'shareDepts': [], 'sharedAt': '2026-12-08T15:40:00', 'reviewerName': '孙立', 'reviewedAt': '2026-12-08T17:02:00', 'parseStatus': 'Parsed'},
        {'id': 's-xuanxing', 'fileName': '反应釜选型对照表.xlsx', 'fileSize': 212 * 1024, 'docCategory': '产品资料', 'sharerId': HEAD, 'sharerName': '王建国',
         'sharerDept': '工艺部', 'visibility': 'Department', 'shareDepts': [DEPT], 'sharedAt': '2026-12-06T11:20:00', 'reviewerName': '王建国', 'reviewedAt': '2026-12-06T11:20:00', 'parseStatus': 'Parsed'},
    ]
    queue = []
    if scene == 'head':
        def q(id, name, size, at, who, vis, cat, depts=None):
            return {'id': id, 'title': name.rsplit('.', 1)[0], 'fileName': name, 'kbId': 'kb', 'kbName': '内部资料', 'classification': 'Internal', 'parseStatus': 'Waiting',
                    'parseError': None, 'fileSize': int(size), 'uploadedAt': at, 'docCategory': cat, 'customerName': None, 'projectNo': None, 'uploadedById': who[0],
                    'review': 'Pending', 'reviewNote': None, 'uploaderName': who[1], 'uploaderRole': '员工', 'reviewHint': None, 'visibility': vis, 'shareDeptNames': depts}
        zw, lq, zl = (ME, '张伟'), ('u-liuqiang', '刘强'), ('u-zhouli', '周丽')
        queue = [
            q('x-falan', '釜盖法兰计算书.docx', 420 * 1024, '2026-12-09T11:20:00', zw, 'Department', '计算书'),
            q('x-binhua', '滨化 250 mL 反应釜技术协议.pdf', 1.2 * MB, '2026-12-09T11:05:00', zw, 'Owner', '技术协议'),
            q('x-baojia', '2L 反应釜报价明细.xlsx', 86 * 1024, '2026-12-08T09:30:00', zw, 'Owner', '报价'),
            q('x-pid', '加氢装置 PID 说明.pdf', 2.6 * MB, '2026-12-08T16:22:00', lq, 'Departments', '图纸', ['工艺部', '设计部']),
            q('x-caozuo', '100L 高压釜操作规程.docx', 1.8 * MB, '2026-12-08T14:10:00', zl, 'Company', '操作手册'),
        ]
    return {'scene': scene, 'files': files, 'folders': folders, 'trash': [], 'shared': shared, 'queue': queue, 'n': 0, 'sync': sync_state()}


def profile(scene):
    head = scene == 'head'
    return {'userId': HEAD if head else ME, 'id': HEAD if head else ME, 'username': 'wangjianguo' if head else 'zhangwei', 'displayName': '王建国' if head else '张伟',
            'roleCode': 'staff', 'roleName': '部门主管' if head else '员工', 'companyId': 'c1', 'companyName': '', 'classifications': ['Internal', 'Public'],
            'permissions': PERMS, 'customerNo': None, 'driveOnly': False, 'mustChangePassword': False, 'avatar': None}


def people(db):
    head = db['scene'] == 'head'
    me = {'id': HEAD if head else ME, 'name': '王建国' if head else '张伟', 'pending': 0 if head else sum(1 for f in db['files'] if f['review'] == 'Pending')}
    groups = [{'deptId': DEPT['id'], 'deptName': DEPT['name'], 'people': [
        {'id': ME, 'name': '张伟', 'pending': sum(1 for r in db['queue'] if r['uploaderName'] == '张伟')},
        {'id': 'u-liuqiang', 'name': '刘强', 'pending': sum(1 for r in db['queue'] if r['uploaderName'] == '刘强')},
        {'id': 'u-zhouli', 'name': '周丽', 'pending': sum(1 for r in db['queue'] if r['uploaderName'] == '周丽')}]}] if head else []
    return {'me': me, 'myDept': DEPT['name'], 'autoApprove': head, 'approverName': None if head else '王建国', 'canReview': head, 'groups': groups, 'myDeptId': DEPT['id']}


# ── RTQEN 客户端的本机入口（只有 client 这出戏里有） ──
def sync_state():
    tops = [{'id': XIEYI, 'name': '技术协议', 'files': 12, 'picked': True}, {'id': JISUAN, 'name': '计算书', 'files': 7, 'picked': True},
            {'id': BAOJIA, 'name': '报价', 'files': 9, 'picked': True}, {'id': TUZHI, 'name': '图纸', 'files': 4, 'picked': False}]
    now = int(time.time())
    return {'phase': 'syncing', 'text': '正在同步', 'detail': '', 'user': '张伟', 'approver': '王建国', 'autoApprove': False,
            'root': 'D:\\RTQEN 资料夹\\张伟', 'enabled': True, 'paused': False, 'tops': tops, 'rootFiles': False, 'rootCount': 0,
            'skipped': [{'path': '报价/新农化工报价单.xlsx', 'reason': '文件加密了', 'detail': '被加密软件加过密，没上传。先解密再放进来'}],
            'log': [{'time': now - 1500, 'path': '计算书/釜体强度计算书.docx', 'text': '上传了新版本'},
                    {'time': now - 3300, 'path': '技术协议/万华 500 mL 高压釜技术协议 v3.docx', 'text': '下载到电脑'},
                    {'time': now - 5400, 'path': '报价/旧报价单.xlsx', 'text': '电脑上删了，这边放进最近删除'}],
            'current': {'path': '计算书/釜盖法兰计算书.docx', 'up': True, 'done': 260000, 'total': 420000}, 'confirm': None, 'tracked': 28, 'lastOk': now - 1500}


def rtqen(db, method, path, raw):
    if db['scene'] != 'client':
        return 404, ''
    s = db['sync']
    if path == '/__rtqen/ping':
        return 200, 'rtqen'
    if path == '/__rtqen/sync/status':
        return 200, {'sync': s, 'defaultParent': 'D:\\', 'defaultRoot': 'D:\\RTQEN 资料夹\\张伟', 'copyTag': '（电脑上的）', 'trashName': '回收站', 'direct': True}
    body = json.loads(raw.decode('utf-8') or '{}') if raw else {}
    if path == '/__rtqen/sync/picks':
        for t in s['tops']:
            was, t['picked'] = t['picked'], t['id'] in body.get('picks', [])
            if t['picked'] and not was:  # 刚点了「同步到电脑」的那个：正在往电脑上下载
                s['current'] = {'path': t['name'] + '/反应釜总装图 A1.pdf', 'up': False, 'done': 4100000, 'total': 6600000}
        return 200, {}
    return 200, {}


def listing(db, owner, folder, q):
    files = [f for f in db['files'] if f['folderId'] == folder]
    folders = [f for f in db['folders'] if f['parentId'] == folder]
    return {'ownerId': owner, 'ownerName': '王建国' if db['scene'] == 'head' else '张伟', 'mine': True, 'folders': folders, 'files': files}


def upload(db, raw, headers):
    m = re.search(rb'name="file"; filename="((?:[^"\\]|\\.)*)"', raw)
    name = m.group(1).decode('utf-8') if m else '文件'
    def field(k):
        g = re.search(rb'name="' + k.encode() + rb'"\r\n\r\n([^\r]*)', raw)
        return g.group(1).decode('utf-8') if g else None
    size = {'GB 150.3-2024 压力容器 第 3 部分.pdf': 12.6 * MB, '釜盖法兰计算书.docx': 420 * 1024, '材料清单.xlsx': 86 * 1024}.get(name, 3.6 * MB)
    time.sleep(2.4 if name.startswith('GB') else 0.4)  # 第一个传得慢一点，让「正在上传」停得住，好取那一张画面
    replace = field('replaceId')
    db['n'] += 1
    if replace:
        old = next(f for f in db['files'] if f['id'] == replace)
        old.update({'review': 'Pending', 'parseStatus': 'Waiting', 'version': old['version'] + 1, 'olderLive': True, 'uploadedAt': '2026-12-10T09:1%d:00' % db['n'],
                    'fileName': name, 'reviewedAt': None, 'reviewerName': None})
        return 200, old
    cat = '标准规范' if name.startswith('GB') else '计算书' if '计算书' in name else '技术协议'
    row = frow('x-new%d' % db['n'], name, size, '2026-12-10T09:1%d:00' % db['n'], review='Pending', parse='Waiting', vis=field('visibility') or 'Owner',
               folder=field('folderId'), cat=cat)
    db['files'].insert(0, row)
    return 200, row


def docx(which=''):
    """一份很小的 Word 文件（审核那一章中间显示的原文）。which 是文件的编号：滨化那份给技术协议，别的给计算书。"""
    def p(text, bold=False, size=21, center=False, after=120):
        jc = '<w:jc w:val="center"/>' if center else ''
        b = '<w:b/>' if bold else ''
        return (f'<w:p><w:pPr>{jc}<w:spacing w:after="{after}" w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr>'
                f'<w:rFonts w:ascii="SimSun" w:eastAsia="SimSun" w:hAnsi="SimSun"/>{b}<w:sz w:val="{size}"/></w:rPr><w:t xml:space="preserve">{text}</w:t></w:r></w:p>')
    def row(cells, bold=False):
        return '<w:tr>' + ''.join(f'<w:tc><w:tcPr><w:tcW w:w="2200" w:type="dxa"/></w:tcPr>{p(c, bold, 20, after=40)}</w:tc>' for c in cells) + '</w:tr>'
    border = ''.join(f'<w:{k} w:val="single" w:sz="4" w:space="0" w:color="888888"/>' for k in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
    calc = (p('釜盖法兰计算书', True, 36, True, 240) + p('设备：2 L 磁力搅拌高压反应釜　　编制：张伟　　日期：2026-12-09', size=20, center=True, after=320)
            + p('1　设计条件', True, 24) + p('设计压力 10.0 MPa，设计温度 250 ℃，介质为氢气与有机溶剂，腐蚀裕量 1.0 mm。釜盖与筒体采用法兰连接，金属缠绕垫片密封，主螺栓 8 根。')
            + p('2　垫片与螺栓载荷', True, 24) + p('按 GB/T 150.3 第 7 章计算垫片压紧力和操作状态下所需的最小螺栓载荷，取两者较大值作为螺栓设计载荷。')
            + f'<w:tbl><w:tblPr><w:tblW w:w="8800" w:type="dxa"/><w:tblBorders>{border}</w:tblBorders></w:tblPr>'
            + row(['项目', '符号', '数值', '单位'], True) + row(['垫片有效密封宽度', 'b', '6.3', 'mm']) + row(['垫片压紧力作用中心圆直径', 'DG', '128', 'mm'])
            + row(['预紧状态螺栓载荷', 'Wa', '182.4', 'kN']) + row(['操作状态螺栓载荷', 'Wp', '236.7', 'kN']) + '</w:tbl>'
            + p('', after=160) + p('3　法兰应力校核', True, 24) + p('轴向应力、径向应力、环向应力及其组合均小于材料在设计温度下的许用应力，法兰强度满足要求，计算结果见附表。'))
    deal = (p('滨化 250 mL 反应釜技术协议', True, 36, True, 240) + p('甲方：滨化新材料有限公司　　乙方：本公司　　日期：2026-12-09', size=20, center=True, after=320)
            + p('1　供货范围', True, 24) + p('乙方向甲方提供 250 mL 磁力搅拌高压反应釜 1 套，含釜体、磁力搅拌、电加热套、控制柜和一套备用密封件。')
            + p('2　主要技术参数', True, 24)
            + f'<w:tbl><w:tblPr><w:tblW w:w="8800" w:type="dxa"/><w:tblBorders>{border}</w:tblBorders></w:tblPr>'
            + row(['项目', '参数', '备注'], True) + row(['设计压力', '20 MPa', '工作压力 ≤ 16 MPa']) + row(['设计温度', '350 ℃', '电加热'])
            + row(['接液材质', '哈氏合金 C276', '釜体、搅拌桨']) + row(['搅拌转速', '0 ~ 1500 r/min', '磁力耦合']) + '</w:tbl>'
            + p('', after=160) + p('3　验收', True, 24) + p('出厂前做 1.25 倍设计压力的水压试验和气密性试验，甲方可到厂见证；到货后双方按本协议第 2 条逐项验收。'))
    body = deal if which == 'x-binhua' else calc
    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
           + body + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1500" w:bottom="1440" w:left="1500" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" '
                   'ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" '
                   'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" '
                   'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/document.xml', doc)
    return buf.getvalue()


def answer(state, method, path, q, raw):
    scene = state.get('scene') or 'staff'
    if 'db' not in state:
        state['db'] = build(scene)
    db = state['db']
    if path.startswith('/__rtqen/'):
        return rtqen(db, method, path, raw)
    body = {}
    if raw and raw[:1] in (b'{', b'['):
        body = json.loads(raw.decode('utf-8'))
    m = re.fullmatch(r'/api/drive/([^/]+)/(items|folders)', path)
    if m and method == 'GET':
        return 200, listing(db, m.group(1), q.get('folderId'), q.get('q')) if m.group(2) == 'items' else db['folders']
    m = re.fullmatch(r'/api/drive/files/([^/]+)', path)
    if m:
        f = next((x for x in db['files'] if x['id'] == m.group(1)), None)
        if method == 'PATCH' and f:
            for k in ('visibility', 'docCategory'):
                if k in body:
                    f[k] = body[k]
            if 'name' in body:
                f['fileName'] = body['name']
            return 200, f
        if method == 'DELETE' and f:
            db['files'].remove(f); f['deletedAt'] = '2026-12-10T09:30:00'; db['trash'].insert(0, f)
            return 204, ''
    m = re.fullmatch(r'/api/drive/trash/([^/]+)/restore', path)
    if m and method == 'POST':
        f = next((x for x in db['trash'] if x['id'] == m.group(1)), None)
        if f:
            db['trash'].remove(f); f['deletedAt'] = None; f['review'] = 'Pending'; db['files'].insert(0, f)
        return 204, ''
    if path == '/api/approvals/files/approve' or path == '/api/approvals/files/reject':
        ids = body.get('docIds') or []
        db['queue'] = [r for r in db['queue'] if r['id'] not in ids]
        return 200, {}
    table = {
        ('GET', '/api/auth/me'): lambda: profile(scene),
        ('GET', '/api/drive/people'): lambda: people(db),
        ('GET', '/api/drive/trash'): lambda: db['trash'],
        ('GET', '/api/drive/departments'): lambda: [dict(DEPT, parentId=None, members=14), {'id': 'd-sheji', 'name': '设计部', 'parentId': None, 'members': 11},
                                                    {'id': 'd-shouhou', 'name': '售后部', 'parentId': None, 'members': 9}, {'id': 'd-xiaoshou', 'name': '销售部', 'parentId': None, 'members': 16}],
        ('GET', '/api/drive/shared'): lambda: [r for r in db['shared'] if q.get('kind', 'all') == 'all' or (r['visibility'] == 'Company') == (q.get('kind') == 'company')],
        ('GET', '/api/vocab/doc_category'): lambda: [{'id': 'v%d' % i, 'vocabKey': 'doc_category', 'value': v, 'aliases': None, 'isActive': True} for i, v in enumerate(CATS)],
        ('GET', '/api/approvals/files'): lambda: db['queue'],
        ('GET', '/api/approvals/summary'): lambda: {'isApprover': scene == 'head', 'isAdmin': False, 'isHead': scene == 'head', 'files': len(db['queue']), 'customers': 0},
        ('GET', '/api/signups'): lambda: [],
        ('GET', '/api/lit-tasks'): lambda: [],
        ('GET', '/api/chat-projects'): lambda: [],
        ('GET', '/api/qa-sessions'): lambda: [
            {'id': 'q1', 'title': '2L 桌面反应釜的选型', 'createdAt': '2026-12-09T15:02:00', 'updatedAt': '2026-12-09T15:20:00', 'projectId': None},
            {'id': 'q2', 'title': '尼龙 66 聚合的温度曲线', 'createdAt': '2026-12-08T10:11:00', 'updatedAt': '2026-12-08T10:40:00', 'projectId': None},
            {'id': 'q3', 'title': '高压釜密封形式对比', 'createdAt': '2026-12-05T09:30:00', 'updatedAt': '2026-12-05T09:52:00', 'projectId': None}],
    }
    table.update({
        # 对话首页要的几样
        ('GET', '/api/discover/interests'): lambda: {'picked': True, 'interests': ['连续流反应器', '高压加氢', '聚合反应工程']},
        ('GET', '/api/discover/topics'): lambda: [],
        ('GET', '/api/discover/recommend'): lambda: {'more': True, 'items': [
            {'title': t, 'tag': g, 'meta': m, 'url': '#', 'cover': None, 'kind': 'paper'} for t, g, m in [
                ('连续流微反应器内硝化反应的传热强化与放大规律', '连续流反应器', '2025 · 期刊论文'), ('高压釜式加氢反应器气液传质的数值模拟', '高压加氢', '2025 · 期刊论文'),
                ('尼龙 66 连续聚合过程的停留时间分布研究', '聚合反应工程', '2024 · 期刊论文'), ('磁力密封搅拌釜在高压加氢中的可靠性评估', '高压加氢', '2024 · 期刊论文'),
                ('微通道反应器中强放热反应的安全边界', '连续流反应器', '2024 · 期刊论文'), ('LDPE 高压聚合反应器的温度分布与控制', '聚合反应工程', '2023 · 期刊论文'),
                ('实验室高压釜的快开结构与密封设计综述', '高压加氢', '2023 · 综述'), ('连续流工艺替代间歇釜的技术经济比较', '连续流反应器', '2023 · 期刊论文')]]},
        ('GET', '/api/home/week'): lambda: {'show': False, 'from': '2026-12-01', 'to': '2026-12-07', 'questions': 0, 'files': 0, 'lookups': 0, 'hardest': None},
        ('GET', '/api/chat/levels'): lambda: {'default': 'auto', 'userChoice': True, 'deepAvailable': True, 'contextTokens': 32000},
    })
    fn = table.get((method, path))
    if fn:
        return 200, fn()
    if method == 'GET' and re.fullmatch(r'/api/files/[^/]+', path):  # 审核时中间直接看的原文
        return 200, docx(path.rsplit('/', 1)[1])
    if method == 'POST' and path == '/api/drive/files':
        return upload(db, raw, None)
    return 200, None
