#!/usr/bin/env python3
"""使用教程的画面（web/src/components/guide/*Frames.ts）：在本机把真界面跑起来，配上教程用的假数据，从真界面上取。

    python3 web/scripts/guide-frames.py        # 起一个只在本机能访问的小服务
然后用浏览器打开 http://127.0.0.1:8765/ ，页面自己一章章走完、把画面存回去，显示「存好了」就可以停掉服务。

不需要 node：guide-frames/loader.js 在浏览器里把 web/src 的 TS 当场转了跑（用 node_modules 里的 typescript.js）。
界面改了重新跑一遍就行；教程里要点的东西换了地方、换了名字，改 guide-frames/scenes.js；假数据在 guide-frames/mock.py。
"""
import json, os, re, sys, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HERE = os.path.join(WEB, 'scripts', 'guide-frames')
EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js']
PREFER = ['require', 'production', 'browser', 'default', 'import', 'module']
# 教程讲不到、又牵着一大串依赖的模块可以换成空壳：路径结尾 → window.__stubs 里的名字。现在一个都不用换
STUBS = {}
# 入口是给 node 用的包：指到它给浏览器准备的那一份
ALIAS = {'jszip': 'dist/jszip.min.js'}


def probe(base):
    for e in EXTS:
        if os.path.isfile(base + e):
            return os.path.realpath(base + e)
    meta = os.path.join(base, 'package.json')  # 一个文件夹里自带 package.json 指路的老写法
    if os.path.isfile(meta):
        j = json.load(open(meta, encoding='utf-8'))
        main = j.get('main') or j.get('module')
        if main and os.path.isfile(os.path.join(base, main)):
            return os.path.realpath(os.path.join(base, main))
    return None


def pick(node):
    if isinstance(node, str):
        return node
    if isinstance(node, list):
        return next((r for r in map(pick, node) if r), None)
    if isinstance(node, dict):
        for k in PREFER:
            if k in node:
                r = pick(node[k])
                if r:
                    return r
    return None


def resolve(frm, name):
    if name.startswith('#'):  # 包自己的 "imports"
        got, d = None, os.path.dirname(os.path.realpath(frm))
        while d != os.path.dirname(d):
            meta = os.path.join(d, 'package.json')
            if os.path.isfile(meta):
                target = pick((json.load(open(meta, encoding='utf-8')).get('imports') or {}).get(name))
                got = probe(os.path.join(d, target)) if target else None
                break
            d = os.path.dirname(d)
    elif name.startswith('.') or name.startswith('/'):
        got = probe(os.path.normpath(os.path.join(os.path.dirname(frm), name)) if name.startswith('.') else name)
    else:
        parts = name.split('/')
        pkg = '/'.join(parts[:2]) if name.startswith('@') else parts[0]
        sub = name[len(pkg) + 1:]
        got, d = None, os.path.dirname(os.path.realpath(frm))
        while True:
            root = os.path.join(d, 'node_modules', pkg)
            if os.path.isfile(os.path.join(root, 'package.json')):
                root = os.path.realpath(root)
                meta = json.load(open(os.path.join(root, 'package.json'), encoding='utf-8'))
                exp = meta.get('exports')
                if isinstance(exp, (str, list)) or (isinstance(exp, dict) and exp and not any(k.startswith('.') for k in exp)):
                    exp = {'.': exp}
                key = './' + sub if sub else '.'
                target = ALIAS.get(name) or (pick(exp.get(key)) if isinstance(exp, dict) else None)
                if not target and isinstance(exp, dict):  # "./*" 这种带星号的
                    for k, v in exp.items():
                        if '*' in k and key.startswith(k.split('*')[0]) and key.endswith(k.split('*')[1]):
                            star = key[len(k.split('*')[0]):len(key) - len(k.split('*')[1])]
                            target = (pick(v) or '').replace('*', star) or None
                            if target:
                                break
                if target:
                    got = probe(os.path.join(root, target))
                elif sub:
                    got = probe(os.path.join(root, sub))
                else:
                    main = meta.get('browser') if isinstance(meta.get('browser'), str) else meta.get('main') or meta.get('module') or 'index.js'
                    got = probe(os.path.join(root, main))
                break
            if d == os.path.dirname(d):
                break
            d = os.path.dirname(d)
    if not got:
        return None
    for tail, stub in STUBS.items():
        if got.endswith(tail):
            return 'stub:' + stub
    return got


MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.jpg': 'image/jpeg', '.webp': 'image/webp'}
LOG = []


class H(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def send(self, code, body=b'', kind='text/plain; charset=utf-8'):
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'max-age=3600' if self.path.startswith('/__file') and 'node_modules' in self.path else 'no-store'); self.end_headers(); self.wfile.write(body)

    def file(self, full):
        if not os.path.isfile(full):
            return self.send(404)
        self.send(200, open(full, 'rb').read(), MIME.get(os.path.splitext(full)[1], 'application/octet-stream'))

    def body(self):
        n = int(self.headers.get('Content-Length', '0') or 0)
        return self.rfile.read(n) if n else b''

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        p = u.path
        if p == '/__resolve':
            got = resolve(q['from'], q['id'])
            return self.send(200, got) if got else self.send(404, f"找不到 {q['id']}（从 {q['from']}）")
        if p == '/__file':
            full = os.path.realpath(q['path'])
            return self.file(full) if full.startswith(os.path.realpath(WEB) + os.sep) else self.send(403)
        if p == '/__got':
            return self.send(200, json.dumps({'files': {k: {n: len(v) for n, v in f.items()} for k, f in GOT.items()}, 'bad': BAD}, ensure_ascii=False), 'application/json')
        if p == '/__view':  # 看一张存好的画面：环境和教程窗口里一样（不带 drive.css）
            css = ''.join(open(os.path.join(WEB, 'src/styles', n + '.css'), encoding='utf-8').read() + '\n' for n in ['fonts', 'global', 'preview', 'home', 'admin-home', 'kit', 'guide', 'front'])
            frame = GOT.get(q.get('file', 'driveFrames.ts'), {}).get(q.get('frame', ''), '<p>没有这张</p>')
            return self.send(200, f'<!doctype html><meta charset="utf-8"><title>{q.get("frame")}</title><style>{css}</style><style>html,body{{height:auto;overflow:auto;background:#777}}</style>'
                             f'<div class="gd-stage" style="width:1440px;height:900px;margin:0"><div class="gd-cam" style="width:1440px;height:900px"><div class="gd-fr on">{frame}</div></div></div>', MIME['.html'])
        if p == '/__sheet':  # 一个文件里的画面缩小了排在一起看
            css = ''.join(open(os.path.join(WEB, 'src/styles', n + '.css'), encoding='utf-8').read() + '\n' for n in ['fonts', 'global', 'preview', 'home', 'admin-home', 'kit', 'guide', 'front'])
            k = float(q.get('k', '0.3'))
            names = [n for n in GOT.get(q.get('file', 'driveFrames.ts'), {}) if not q.get('only') or n in q['only'].split(',')]
            cells = ''.join(f'<figure style="margin:0"><figcaption style="font:600 13px sans-serif;color:#fff;padding:2px 0">{n}</figcaption><div style="width:{1440 * k}px;height:{900 * k}px;overflow:hidden">'
                            f'<div class="gd-stage" style="width:1440px;height:900px;margin:0;transform:scale({k});transform-origin:0 0"><div class="gd-cam" style="width:1440px;height:900px"><div class="gd-fr on">'
                            f'{GOT[q.get("file", "driveFrames.ts")][n]}</div></div></div></div></figure>' for n in names)
            return self.send(200, f'<!doctype html><meta charset="utf-8"><title>画面一览</title><style>{css}</style><style>html,body{{height:auto;overflow:auto;background:#555}}</style>'
                             f'<div style="display:flex;flex-wrap:wrap;gap:10px;padding:10px">{cells}</div>', MIME['.html'])
        if p.startswith('/__gf/'):
            return self.file(os.path.join(HERE, os.path.basename(p)))
        if p == '/__log':
            return self.send(200, json.dumps(LOG, ensure_ascii=False), 'application/json')
        if p.startswith('/api/') or p.startswith('/__rtqen/'):
            return self.mock('GET', p, q, None)
        pub = os.path.normpath(os.path.join(WEB, 'public', p.lstrip('/')))
        if pub.startswith(os.path.join(WEB, 'public') + os.sep) and os.path.isfile(pub):
            return self.file(pub)
        if os.path.splitext(p)[1]:
            return self.send(404)
        page = open(os.path.join(HERE, 'index.html'), encoding='utf-8').read()  # /chat、/files 这些都是同一页
        self.send(200, page.replace('__WEBQ__', urllib.parse.quote(WEB)).replace('__WEB__', WEB.replace('\\', '/')), MIME['.html'])

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        raw = self.body()
        if u.path == '/__start':
            GOT.clear(); del BAD[:]
            return self.send(200, '')
        if u.path == '/__frames':  # 一出戏演完交上来的画面，先攒着
            got = json.loads(raw.decode('utf-8'))
            GOT.setdefault(q['file'], {}).update(got['frames']); BAD.extend(got['bad'])
            return self.send(200, '')
        if u.path == '/__save':
            return self.send(200, save(GOT) + ('；位置对不上的：' + '、'.join(BAD[:12]) if BAD else ''))
        if u.path == '/__scene':
            return self.send(200, scene(q.get('name', '')))
        self.mock(self.command, u.path, q, raw)

    do_PATCH = do_PUT = do_DELETE = do_POST

    def mock(self, method, path, q, raw):
        import importlib.util
        spec = importlib.util.spec_from_file_location('gf_mock', os.path.join(HERE, 'mock.py'))  # 每次现读：改假数据不用重启
        m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
        code, out = m.answer(STATE, method, path, q, raw)
        LOG.append(f'{method} {path}{"?" + urllib.parse.urlencode(q) if q else ""} → {code}{"" if out is not None else " (没接)"}')
        if isinstance(out, (bytes, str)):
            return self.send(code, out)
        self.send(code, json.dumps(out if out is not None else [], ensure_ascii=False), 'application/json')


STATE = {'scene': ''}
GOT, BAD = {}, []


def scene(name):
    STATE.clear(); STATE['scene'] = name
    del LOG[:]
    return name


def save(got):
    out = []
    for fname, frames in got.items():
        if not re.fullmatch(r'[a-z]+Frames\.ts', fname):
            raise SystemExit('文件名不对：' + fname)
        head = HEADS[fname]
        lines = head + ['/* eslint-disable */', 'export const FRAMES: Record<string, string> = {'] + \
            [f'  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},' for k, v in frames.items()] + ['};', '']
        full = os.path.join(WEB, 'src/components/guide', fname)
        open(full, 'w', encoding='utf-8').write('\n'.join(lines))
        out.append(f'{fname} {len(frames)} 张 {os.path.getsize(full) // 1024} KB')
    return '；'.join(out)


HEADS = {
    'driveFrames.ts': [
        '// 资料夹教程的画面：从真界面上取的 1440 × 900 静态画面（主界面外框 + 资料夹），样式全写在元素上，不靠样式文件。',
        '// 生成器是 web/scripts/guide-frames.py，这里不手改；界面改了重新生成。',
        '// 打开教程时才加载（单独一个包，平时不占首页的下载）。每个可以点的地方带 data-g="名字"，教程的光标按它找位置。',
    ],
    'syncFrames.ts': [
        '// 使用教程「把文件夹同步到电脑」那一章的画面：和 driveFrames.ts 一样从真界面上取的，只是开在 RTQEN 桌面客户端里的样子。',
        '// 生成器是 web/scripts/guide-frames.py，这里不手改。只在客户端里看得到这一章，所以单独一个包。',
    ],
}

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f'用浏览器打开 http://127.0.0.1:{port}/ ，页面显示「存好了」以后按 Ctrl+C 停掉')
    ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
