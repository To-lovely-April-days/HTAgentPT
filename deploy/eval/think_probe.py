#!/usr/bin/env python3
"""量一量对话模型「想」要用掉多少长度：同一个问题按每一档思考强度各问一遍，看想了多少、答了多少、用了多久。

为什么要量：模型想的也算在回答长度里。想得多的模型，上下文里剩下的地方不够时，正文写到一半就到了上限
（界面上是「回答写到长度上限停了」）。换模型以后先跑一遍，按量出来的数定：深度档用哪一档强度、上下文要开多大。

用法（在服务器上，直接问模型服务，不经过助手，不用登录）：
    python3 /srv/htagent/app/deploy/eval/think_probe.py

    PROBE_URL   模型服务地址，默认 http://172.17.0.1:8000/v1
    PROBE_MAX   每次最多让它写多少（想的加答的），默认 16000

一共问 8 次（2 个问题 × 4 档），一次只问一个，不占满同事的名额；最高那一档每次可能要一两分钟。只用 Python 标准库。
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

URL = os.environ.get("PROBE_URL", "http://172.17.0.1:8000/v1").rstrip("/")
ROOT = URL[:-3] if URL.endswith("/v1") else URL
MAX = int(os.environ.get("PROBE_MAX", "16000"))

QUESTIONS = [
    ("简单", "反应釜的设计压力和操作压力有什么区别？"),
    ("要动脑", "一台 5 立方的加氢反应釜，操作压力 6 MPa、温度 180 ℃，介质里有氢气和少量氯离子。筒体选什么材质？说明理由，列出要注意的地方。"),
]

SAMPLE_ZH = ("高压加氢反应釜的选材要同时考虑氢腐蚀、氢脆、介质腐蚀和强度。操作温度超过二百摄氏度、氢分压较高时，碳钢会发生高温氢腐蚀，"
             "要按纳尔逊曲线选用铬钼钢；介质里有氯离子时，奥氏体不锈钢有应力腐蚀开裂的风险，可以改用双相钢或者镍基合金，"
             "也可以在铬钼钢基材上堆焊不锈钢。筒体壁厚按设计压力和设计温度下的许用应力计算，并留出腐蚀裕量。"
             "法兰密封面、搅拌轴封、接管补强这些位置要单独核算。制造完成后要做焊后热处理、无损检测和水压试验，资料随设备交付。") * 2
SAMPLE_JSON = json.dumps({"kind": "datasheet", "title": "R-101 加氢反应釜", "data": {"rows": [
    {"item": "设计压力", "value": "6.6", "unit": "MPa"}, {"item": "设计温度", "value": "200", "unit": "℃"},
    {"item": "筒体材质", "value": "S31603", "unit": ""}, {"item": "容积", "value": "5", "unit": "m3"}]}}, ensure_ascii=False) * 6


def post(url, body, timeout=600):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def get(url, timeout=10):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.load(r)


def count(model, text):
    """这段文字是多少个 token（模型服务自己的分词器）；算不了返回 None。"""
    if not text:
        return 0
    try:
        return int(post(ROOT + "/tokenize", {"model": model, "prompt": text}, 30).get("count") or 0) or None
    except Exception:
        return None


def ask(model, glimmer, effort, question):
    body = {"model": model, "max_tokens": MAX, "messages": [{"role": "user", "content": question}]}
    if glimmer:
        body.update({"reasoning_effort": effort, "temperature": 1.0, "top_p": 0.95, "top_k": 64})
    else:   # Qwen3.8：强度写在对话模板参数里
        body.update({"temperature": 1.0, "top_p": 0.95, "top_k": 20,
                     "chat_template_kwargs": {"enable_thinking": True, "reasoning_effort": effort}})
    t = time.time()
    d = post(URL + "/chat/completions", body)
    sec = time.time() - t
    ch = d["choices"][0]
    m = ch.get("message") or {}
    think = m.get("reasoning") or m.get("reasoning_content") or ""
    answer = m.get("content") or ""
    usage = d.get("usage") or {}
    total = usage.get("completion_tokens") or 0
    think_tok = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
    if not think_tok:
        think_tok = count(model, think)
    if think_tok is None:   # 分词接口用不了：按字数的比例分
        think_tok = round(total * len(think) / max(1, len(think) + len(answer)))
    return {"sec": sec, "total": total, "think_tok": think_tok, "think_chars": len(think), "answer_chars": len(answer),
            "finish": ch.get("finish_reason"), "prompt": usage.get("prompt_tokens") or 0}


def main():
    try:
        models = get(URL + "/models")["data"]
    except Exception as e:
        print("连不上模型服务 %s：%s" % (URL, e))
        return 1
    model = models[0]["id"]
    ctx = next((m.get("max_model_len") for m in models if m.get("max_model_len")), None)
    glimmer = "glimmer" in model.lower()
    efforts = ["low", "medium", "high", "xhigh"] if glimmer else ["low", "medium", "xhigh"]
    print("模型：%s   上下文：%s   每次最多写 %d" % (model, ctx or "没报", MAX))

    print("\n═══ 几个字一个 token（系统粗估时按中文 1.3 个字一个 token）═══")
    for name, text in (("中文说明文字", SAMPLE_ZH), ("表格、卡片这类 JSON", SAMPLE_JSON)):
        n = count(model, text)
        print("  %s：%d 个字 → %s" % (name, len(text), "%d 个 token，%.2f 个字一个" % (n, len(text) / n) if n else "分词接口用不了，没量出来"))

    print("\n═══ 每一档想多少（系统里：快速 = low，标准 = medium，深度 = xhigh）═══")
    rows = []
    for qname, q in QUESTIONS:
        print("\n问题（%s）：%s" % (qname, q))
        print("  %-7s %8s %8s %8s %8s %8s  %s" % ("强度", "想(token)", "答(token)", "想占", "用时", "每秒", "怎么停的"))
        for e in efforts:
            try:
                r = ask(model, glimmer, e, q)
            except urllib.error.HTTPError as ex:
                print("  %-7s 出错：%s %s" % (e, ex.code, ex.read().decode("utf-8", "replace")[:200]))
                continue
            except Exception as ex:
                print("  %-7s 出错：%s" % (e, ex))
                continue
            ans = max(0, r["total"] - r["think_tok"])
            share = r["think_tok"] / r["total"] if r["total"] else 0
            stop = {"stop": "写完了", "length": "到上限被截断"}.get(r["finish"], str(r["finish"]))
            print("  %-7s %8d %8d %7.0f%% %7.0f秒 %8.0f  %s" % (e, r["think_tok"], ans, share * 100, r["sec"], r["total"] / max(0.1, r["sec"]), stop))
            rows.append((qname, e, r))
            sys.stdout.flush()

    if rows and ctx:
        print("\n═══ 放到上下文里看 ═══")
        for e in efforts:
            mine = [r for _, ee, r in rows if ee == e]
            if not mine:
                continue
            worst = max(r["think_tok"] for r in mine)
            print("  %-7s 最多一次想了 %d 个 token，是上下文（%d）的 %.0f%%" % (e, worst, ctx, worst * 100.0 / ctx))
        print("  助手查了几轮资料以后，留给回答的地方常常只有上下文的八分之一到四分之一（%d 到 %d 个 token）。" % (ctx // 8, ctx // 4))
        print("  哪一档想的比这个数还多，哪一档就容易「回答写到长度上限停了」。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
