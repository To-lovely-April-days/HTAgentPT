#!/usr/bin/env python3
"""图像服务：给助手的「画图、改图」工具用（形象、海报、配图这类要好看的图；工程图不走这里）。

模型是 FLUX.2 klein 4B（Apache 2.0，可商用；别换成 9B，那个是非商用许可）。
- 平时模型放在内存里，不占显卡；出图那几秒才上显卡（实测峰值约 9 GB，按 10 GB 留），出完就还回去。
- 一次只出一张，同时来的请求排队，不会把显存撑爆。
- 只用标准库起服务，不另装网页框架；torch、PIL 用对话模型那套环境里现成的，diffusers 单独装在旁边的 lib 目录。

接口（只在 Docker 网桥地址上听，和对话模型一样只给后端容器用）：
  GET  /healthz     -> {"ok": true, "busy": false, "model": "..."}
  POST /v1/images   <- {"prompt": "英文要求", "image": "base64，可不带", "width": 1024, "height": 1024, "n": 2, "seed": 可不带}
                    -> {"images": ["base64 PNG", ...], "width": 1024, "height": 1024, "seeds": [...], "seconds": 14.2}
  出错时返回 {"error": "原因"}：400 是请求不对，503 是显存不够（过一会儿再试）。

启动（见 deploy/ubuntu24-workstation.md「画图、改图」一节）：
  PYTHONPATH=/srv/htagent/imagegen/lib /srv/htagent/vllm/bin/python server.py --model /srv/htagent/models/FLUX.2-klein-4B --host <网桥地址> --port 8003
本机不带模型试接口：python server.py --fake
"""
import argparse
import base64
import io
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

MAX_SIDE = 1024          # 长边最多这么大（模型在这个尺寸效果最好）
MIN_SIDE = 256
MAX_N = 4                # 一次请求最多出几张
MAX_PROMPT = 2000
MAX_BODY = 30 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 40_000_000


class Bad(Exception):
    """请求不对（400）。"""


class NoMemory(Exception):
    """显存不够（503）。"""


def fit(w, h):
    """按原来的宽高比把长边放到 MAX_SIDE，宽高取 16 的倍数。"""
    k = MAX_SIDE / max(w, h)
    return tuple(max(MIN_SIDE, min(MAX_SIDE, round(x * k / 16) * 16)) for x in (w, h))


def decode_image(b64):
    try:
        im = Image.open(io.BytesIO(base64.b64decode(b64, validate=False)))
        im.load()
    except Exception as e:  # 不是图片、图片坏了、太大
        raise Bad("带来的图片打不开：%s" % type(e).__name__)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        white = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(white, im)   # 透明的地方铺白底
    im = im.convert("RGB")
    return im.resize(fit(*im.size), Image.LANCZOS)


class Engine:
    def __init__(self, model_dir, fake):
        self.lock = threading.Lock()
        self.busy = False
        self.fake = fake
        self.name = "fake" if fake else os.path.basename(os.path.normpath(model_dir))
        if fake:
            return
        import torch
        from diffusers import Flux2KleinPipeline
        self.torch = torch
        self.pipe = Flux2KleinPipeline.from_pretrained(model_dir, torch_dtype=torch.bfloat16)
        self.pipe.enable_model_cpu_offload()   # 用到哪一块才放上显卡

    def generate(self, prompt, image, width, height, seeds):
        with self.lock:            # 一次只出一张，其它请求在这儿排队
            self.busy = True
            try:
                return [self._one(prompt, image, width, height, s) for s in seeds]
            finally:
                self.busy = False
                self._release()

    def _one(self, prompt, image, width, height, seed):
        if self.fake:
            time.sleep(0.2)
            return Image.new("RGB", (width, height), (seed % 200 + 30, 60, 90))
        torch = self.torch
        kw = dict(prompt=prompt, width=width, height=height, guidance_scale=1.0, num_inference_steps=4,
                  generator=torch.Generator(device="cuda").manual_seed(seed))
        if image is not None:
            kw["image"] = image
        try:
            return self.pipe(**kw).images[0]
        except torch.cuda.OutOfMemoryError:
            raise NoMemory("显卡这会儿腾不出地方出图（可能正在解析文件），过一会儿再试")

    def _release(self):
        """出完图把显卡还回去：模型挪回内存，清掉显存缓存。"""
        if self.fake:
            return
        try:
            self.pipe.maybe_free_model_hooks()
        except Exception:
            pass
        self.torch.cuda.empty_cache()


def handle(engine, body):
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise Bad("没有写要求（prompt）")
    prompt = prompt.strip()[:MAX_PROMPT]
    image = decode_image(body["image"]) if isinstance(body.get("image"), str) and body["image"] else None
    w, h = body.get("width"), body.get("height")
    if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
        width, height = fit(w, h)
    elif image is not None:
        width, height = image.size
    else:
        width, height = MAX_SIDE, MAX_SIDE
    n = body.get("n")
    n = min(MAX_N, max(1, n)) if isinstance(n, int) else 1
    seed = body.get("seed")
    if not isinstance(seed, int):
        seed = int.from_bytes(os.urandom(4), "big")
    seeds = [(seed + i) % (2 ** 31) for i in range(n)]
    t = time.time()
    images = engine.generate(prompt, image, width, height, seeds)
    out = []
    for im in images:
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        out.append(base64.b64encode(buf.getvalue()).decode("ascii"))
    seconds = round(time.time() - t, 1)
    # 日志里不记要求的原文，只记大小和用时
    print("出图 %d 张 %dx%d %s 用时 %.1f 秒" % (n, width, height, "改图" if image is not None else "画图", seconds), flush=True)
    return {"images": out, "width": width, "height": height, "seeds": seeds, "seconds": seconds}


def make_handler(engine):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):   # 自带的访问日志不要
            pass

        def send(self, code, obj):
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/healthz":
                self.send(200, {"ok": True, "busy": engine.busy, "model": engine.name})
            else:
                self.send(404, {"error": "没有这个地址"})

        def do_POST(self):
            if self.path != "/v1/images":
                self.send(404, {"error": "没有这个地址"})
                return
            try:
                size = int(self.headers.get("Content-Length") or 0)
                if size <= 0 or size > MAX_BODY:
                    raise Bad("请求是空的或者太大")
                body = json.loads(self.rfile.read(size))
                if not isinstance(body, dict):
                    raise Bad("请求格式不对")
                self.send(200, handle(engine, body))
            except Bad as e:
                self.send(400, {"error": str(e)})
            except (ValueError, UnicodeDecodeError):
                self.send(400, {"error": "请求格式不对"})
            except NoMemory as e:
                self.send(503, {"error": str(e)})
            except Exception as e:   # 别的错：记下来，告诉对方没出成
                print("出图出错：%s: %s" % (type(e).__name__, e), flush=True)
                self.send(500, {"error": "图没出成（%s）" % type(e).__name__})
    return H


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="/srv/htagent/models/FLUX.2-klein-4B")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8003)
    ap.add_argument("--fake", action="store_true", help="不载模型，出纯色图，只用来试接口")
    a = ap.parse_args()
    engine = Engine(a.model, a.fake)
    print("图像服务已启动：http://%s:%d  模型 %s" % (a.host, a.port, engine.name), flush=True)
    ThreadingHTTPServer((a.host, a.port), make_handler(engine)).serve_forever()


if __name__ == "__main__":
    main()
