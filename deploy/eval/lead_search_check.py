#!/usr/bin/env python3
"""找商机探路（二）：直接去招标网站取这条路不通（政府采购网不收程序的访问），改看系统里现成的联网搜索够不够用。

拿「关键词 + 招标公告 / 采购公告 / 采购意向 / 环评公示」去问系统自己的联网搜索（SearXNG，背后是必应、百度、搜狗、360），
看搜回来的是不是最近的、是不是真的公告、来自什么网站。顺带也是第一份手工的线索单。

用法（在服务器上；联网搜索只在容器之间通，所以借内置浏览器的容器跑）：
    sudo docker exec -i htagent-browser-1 python - < lead_search_check.py
    sudo docker exec -i htagent-browser-1 python - 反应釜 加氢装置 < lead_search_check.py     # 换关键词

一共问 9 次搜索，每次隔 6 秒，全程一分多钟。只用 Python 标准库。搜的都是公开信息。
    LEAD_SEARX_URL  联网搜索的地址，默认 http://searxng:8080
    LEAD_ENGINES    用哪几个搜索引擎，默认 bing,360search,baidu,sogou（和助手联网搜索用的一样）
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("LEAD_SEARX_URL", "http://searxng:8080").rstrip("/")
# 用哪几个搜索引擎必须写明：这套联网搜索里引擎默认都是关着的，不写就一个都不用、回 0 条（第一版就漏了这个，9 次全是 0）。
# 写的和助手联网搜索时用的一样（AssistantService.DefaultSearxEngines）
ENGINES = os.environ.get("LEAD_ENGINES", "bing,360search,baidu,sogou")
KINDS = ["招标公告", "采购公告", "采购意向", "环境影响评价 公示"]
# 转载公告、看全文要收费的聚合站：线索要落到原始的发布网站上，这些只当参考
AGGREGATORS = ("bidcenter", "qianlima", "zhaobiao", "chinabidding", "bidnews", "okcis", "jianyu360", "cecbid", "bidizhaobiao", "zbytb", "ebnew",
               "chinabiddingcn", "zhaobiaoziyuan", "infobidding", "bidchance", "gc-zb", "zgazxxw", "baidu.com", "sohu.com", "163.com", "zhihu.com", "1688.com", "alibaba")
ENGINE_NAMES = {"bing": "必应", "baidu": "百度", "sogou": "搜狗", "360search": "360"}


def search(q, time_range=""):
    url = BASE + "/search?" + urllib.parse.urlencode({"format": "json", "language": "zh-CN", "safesearch": "0", "q": q, "engines": ENGINES, **({"time_range": time_range} if time_range else {})})
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "HTLAB-Leads/0.1"}), timeout=40) as r:
            return json.load(r), ""
    except Exception as e:
        return None, str(e)


def host(url):
    return (urllib.parse.urlparse(url).hostname or "").lower()


def kind_of(h):
    """这个网站算哪一类：官方（政府、学校、研究院所）、聚合站、别的。"""
    if any(a in h for a in AGGREGATORS):
        return "聚合"
    if h.endswith((".gov.cn", ".edu.cn", ".ac.cn", ".cas.cn", ".org.cn")) or ".gov." in h:
        return "官方"
    return "其他"


def clean(s, n):
    s = re.sub(r"\s+", " ", s or "").strip()
    return s if len(s) <= n else s[:n] + "…"


def main():
    words = sys.argv[1:] or ["反应釜", "高压釜"]
    print("联网搜索：%s    搜索引擎：%s    关键词：%s\n" % (BASE, ENGINES, "、".join(words)), flush=True)
    seen = {}
    stats = {"官方": 0, "聚合": 0, "其他": 0}
    failed = {}
    first = True
    for w in words[:2]:
        for k in KINDS:
            q = "%s %s" % (w, k)
            if not first:
                time.sleep(6)
            first = False
            data, err = search(q, "month")
            if data is None:
                print("【%s】搜索出错：%s" % (q, err), flush=True)
                if "Name or service" in err or "refused" in err:
                    print("\n联网搜索连不上：看看 searxng 这个容器开着没有（sudo docker ps | grep searxng）。")
                    return 2
                continue
            results = data.get("results") or []
            by = {}
            for r in results:
                by[r.get("engine", "?")] = by.get(r.get("engine", "?"), 0) + 1
            for u in data.get("unresponsive_engines") or []:
                if isinstance(u, list) and u:
                    failed[u[0]] = u[1] if len(u) > 1 else ""
            print("【%s】最近一个月：%d 条（%s）" % (q, len(results), "，".join("%s %d" % (ENGINE_NAMES.get(e, e), n) for e, n in sorted(by.items())) or "没有"), flush=True)
            shown = 0
            for r in results:
                url = r.get("url") or ""
                if not url.startswith("http") or url in seen:
                    continue
                h = host(url)
                cat = kind_of(h)
                seen[url] = cat
                stats[cat] += 1
                if shown < 6:
                    shown += 1
                    date = clean(str(r.get("publishedDate") or ""), 10)
                    print("   [%s] %s —— %s%s\n        %s" % (cat, clean(r.get("title"), 46), h, " —— " + date if date and date != "None" else "", clean(r.get("content"), 70)))
    # 不限时间再搜一次，对比「最近一个月」有没有真的管用
    time.sleep(6)
    q = "%s %s" % (words[0], KINDS[0])
    data, err = search(q)
    if data is not None:
        print("\n【%s】不限时间：%d 条（对比上面限了最近一个月的那一次）" % (q, len(data.get("results") or [])))

    total = sum(stats.values())
    print("\n══ 小结 ══")
    if total == 0 and not failed:
        print("一条都没搜到，搜索引擎也没报错：多半是联网搜索本身没在干活。在系统里让助手联网搜一个词试试，看它搜不搜得到。")
    print("一共搜到 %d 个不重复的网页：官方网站 %d 个，聚合站 %d 个，别的 %d 个" % (total, stats["官方"], stats["聚合"], stats["其他"]))
    if failed:
        print("没回应的搜索引擎：" + "；".join("%s（%s）" % (ENGINE_NAMES.get(e, e), why or "没说原因") for e, why in failed.items()))
    print("看上面每一条：是不是最近的、是不是真的招标 / 采购 / 环评公告、是不是和反应釜这类设备有关。把这一屏整段发回来。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
