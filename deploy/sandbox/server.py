"""助手的代码解释器：收一段 Python，在独立进程里跑，返回输出、图和做好的文件。

做文件：请求里的 inputs（对话附件的只读副本）放进 in/；代码把文件写到 out/，跑完收走（最多 3 个，单个 20MB 以内）。

隔离靠三层：
1. 容器：不接外网（compose 里是 internal 网络）、根文件系统只读、去掉全部 capability、限内存/CPU/进程数；
2. 进程：每次一个新的子进程，限 CPU 时间、内存、单文件大小，跑完整个临时目录删掉；
3. 服务：只有 /run 和 /health 两个口，只在容器网络里可见。
"""
import base64
import json
import os
import re
import resource
import shutil
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PRELUDE = r'''
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.rcParams["font.sans-serif"] = ["WenQuanYi Micro Hei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False
# 模型写的代码常自己设 rcParams["font.sans-serif"] = ["SimHei"] 之类，容器里没有这些字体，中文就成了方框：
# 把常见的中文字体名都指到装好的文泉驿微米黑上，写哪个名字都能显示中文
def __cjk_alias():
    import dataclasses
    from matplotlib import font_manager as fm
    wqy = [f for f in fm.fontManager.ttflist if "WenQuanYi" in f.name]
    if not wqy:
        return
    have = {f.name for f in fm.fontManager.ttflist}
    for alias in ("SimHei", "Microsoft YaHei", "Microsoft JhengHei", "SimSun", "NSimSun", "KaiTi", "FangSong", "STSong", "STHeiti", "STKaiti",
                  "Heiti SC", "PingFang SC", "Songti SC", "Noto Sans CJK SC", "Noto Sans SC", "Noto Serif CJK SC", "Source Han Sans SC",
                  "Source Han Serif SC", "WenQuanYi Zen Hei", "Arial Unicode MS", "Droid Sans Fallback"):
        if alias not in have:
            fm.fontManager.ttflist.append(dataclasses.replace(wqy[0], name=alias))
    # 改成衬线、等宽字体的也带上中文（matplotlib 3.6 起一个字体缺字会往后找）
    for key, base in (("font.serif", "DejaVu Serif"), ("font.monospace", "DejaVu Sans Mono")):
        plt.rcParams[key] = [base, wqy[0].name] + [x for x in plt.rcParams[key] if x not in (base, wqy[0].name)]
try:
    __cjk_alias()
except Exception:
    pass
__n = [0]
def __save(*a, **k):
    __n[0] += 1
    plt.savefig(f"out_{__n[0]}.png", dpi=110, bbox_inches="tight")
    plt.close("all")
plt.show = __save
'''
EPILOGUE = r'''
for __i in plt.get_fignums():
    plt.figure(__i)
    __save()
'''

# 报错里的行号按模型写的代码算：main.py 前面垫了 PRELUDE，要减掉这么多行
PRELUDE_LINES = (PRELUDE + "\n").count("\n")
LINE_RE = re.compile(r'File "/?main\.py", line (\d+)')


def own_lines(text):
    return LINE_RE.sub(lambda m: f'File "代码", line {max(1, int(m.group(1)) - PRELUDE_LINES)}', text)


MAX_OUT = 100_000
MAX_IMG = 1_500_000
MAX_FILE = 20 * 1024 * 1024
MAX_FILES = 3
MAX_BODY = 90 * 1024 * 1024          # 带 3 个 20MB 附件（base64）也放得下
FILE_EXT = (".xlsx", ".docx", ".pptx", ".pdf", ".csv", ".dxf", ".step", ".stp")
# 文本类的文件也交回去（网页、文字、代码）：不做成文件卡，但助手替用户操作电脑时要用（比如把写好的 HTML 通过微信发给别人）。
# 交不交给用户、怎么交由服务器定；这里只管带回去，单个最多 2MB、一次最多 5 个，不占上面 3 个文件的名额
TEXT_EXT = (".html", ".htm", ".txt", ".md", ".json", ".svg", ".xml", ".py", ".js", ".css")
MAX_TEXT = 2 * 1024 * 1024
MAX_TEXTS = 5


def safe_name(name):
    """只留文件名本身，去掉路径和奇怪的字符。"""
    name = os.path.basename(str(name or "")).strip().replace("\x00", "")
    return name[:120] or "file"


def limits(cpu_seconds):
    def apply():
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        resource.setrlimit(resource.RLIMIT_AS, (3072 * 1024 * 1024,) * 2)   # 虚拟内存：CadQuery 的几何内核光加载就要 1 GB 多
        resource.setrlimit(resource.RLIMIT_FSIZE, (20 * 1024 * 1024,) * 2)
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        os.setsid()
    return apply


def run(code, timeout, inputs=()):
    work = tempfile.mkdtemp(prefix="run-", dir="/tmp")
    started = time.time()
    try:
        os.makedirs(os.path.join(work, "in"))
        os.makedirs(os.path.join(work, "out"))
        for item in list(inputs)[:MAX_FILES]:
            dst = os.path.join(work, "in", safe_name(item.get("name")))
            with open(dst, "wb") as f:
                f.write(base64.b64decode(item.get("data") or ""))
            os.chmod(dst, 0o444)                      # 只读副本：改附件要另存到 out/
        with open(os.path.join(work, "main.py"), "w", encoding="utf-8") as f:
            f.write(PRELUDE + "\n" + code + "\n" + EPILOGUE)
        env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": work, "MPLCONFIGDIR": work, "PYTHONIOENCODING": "utf-8", "LANG": "C.UTF-8"}
        try:
            p = subprocess.run([sys.executable, "-I", "main.py"], cwd=work, env=env, capture_output=True,
                               timeout=timeout, preexec_fn=limits(timeout))
            out = p.stdout.decode("utf-8", "replace")[:MAX_OUT]
            err = p.stderr.decode("utf-8", "replace")
            error = None
            if p.returncode != 0:
                # 只留最后一段报错，前面的路径对人没用
                error = own_lines("\n".join(err.strip().splitlines()[-12:]).replace(work, "")) or f"进程退出码 {p.returncode}"
        except subprocess.TimeoutExpired:
            out, error = "", f"运行超过 {timeout} 秒，被停掉了"
        images = []
        for name in sorted(os.listdir(work)):
            if name.startswith("out_") and name.endswith(".png") and len(images) < 3:
                data = open(os.path.join(work, name), "rb").read()
                if len(data) <= MAX_IMG:
                    images.append("data:image/png;base64," + base64.b64encode(data).decode())
        files, skipped, texts = [], [], 0
        outdir = os.path.join(work, "out")
        for name in sorted(os.listdir(outdir)):
            path = os.path.join(outdir, name)
            if not os.path.isfile(path):
                continue
            size = os.path.getsize(path)
            if name.lower().endswith(TEXT_EXT):
                if size > MAX_TEXT:
                    skipped.append(f"{name}（超过 2MB）")
                elif texts >= MAX_TEXTS:
                    skipped.append(f"{name}（文本类的一次最多 {MAX_TEXTS} 个）")
                else:
                    texts += 1
                    with open(path, "rb") as f:
                        files.append({"name": name, "size": size, "data": base64.b64encode(f.read()).decode()})
            elif not name.lower().endswith(FILE_EXT):
                skipped.append(f"{name}（只收 xlsx、docx、pptx、pdf、csv）")
            elif size > MAX_FILE:
                skipped.append(f"{name}（超过 20MB）")
            elif len(files) - texts >= MAX_FILES:
                skipped.append(f"{name}（一次最多 {MAX_FILES} 个）")
            else:
                with open(path, "rb") as f:
                    files.append({"name": name, "size": size, "data": base64.b64encode(f.read()).decode()})
        return {"stdout": out, "error": error, "images": images, "files": files, "skipped": skipped,
                "seconds": round(time.time() - started, 2)}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def read_body(handler, limit):
    """读请求体：带 Content-Length 的按长度读；分块发来的（Transfer-Encoding: chunked）逐块拼起来。超过 limit 返回 None。"""
    if (handler.headers.get("Transfer-Encoding") or "").lower() == "chunked":
        out = bytearray()
        while True:
            size = int(handler.rfile.readline().strip().split(b";")[0] or b"0", 16)
            if size == 0:
                handler.rfile.readline()
                return bytes(out)
            out += handler.rfile.read(size)
            handler.rfile.readline()
            if len(out) > limit:
                return None
    n = int(handler.headers.get("Content-Length") or 0)
    if n > limit:
        return None
    return handler.rfile.read(n) if n else b""


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self._send(404, {"error": "not found"})
        raw = read_body(self, MAX_BODY)
        if raw is None:
            return self._send(413, {"error": "代码和附件太大"})
        try:
            body = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            return self._send(400, {"error": "不是 JSON"})
        code = str(body.get("code") or "")
        timeout = max(5, min(int(body.get("timeout") or 30), 120))
        if len(code) > 200_000:
            return self._send(413, {"error": "代码太长"})
        inputs = body.get("inputs") or []
        if not isinstance(inputs, list):
            return self._send(400, {"error": "inputs 要是列表"})
        self._send(200, run(code, timeout, inputs))

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
