#!/usr/bin/env python3
"""找商机之前先探路：公司服务器够不够得着这几个公开的招标、采购、环评网站，按关键词能不能搜到东西。

做「每天自动看招标和环评」之前跑一次。这几个网站有的在公司外面的网络上连不上，有的访问勤了会被挡，
所以要在公司服务器上真连一次；同时把取回来的原始网页存下来，照着它写读取的程序。

用法（在服务器上）：
    python3 lead_sources_check.py                 # 结果存到 /tmp/lead-sources，并打成 /tmp/lead-sources.tar.gz
    python3 lead_sources_check.py 目录 关键词1 关键词2

做的事（一共十来个请求，中间特意隔着等，全程两三分钟）：
    1. 中国政府采购网：按关键词搜最近 30 天的采购公告（标题里有这个词的），搜两个词；再按全文搜一次
    2. 政府采购意向公开系统：公开查询的那一页进不进得去
    3. 全国公共资源交易平台：按关键词搜最近的交易公告
    4. 生态环境部：建设项目环评的受理公示、拟审查公示
访问时照实报自己是 HTLAB-Leads，不装成浏览器；每个网站只问几次。只用 Python 标准库。
取回来的都是公开的公告，没有公司资料。
"""
import datetime
import json
import os
import re
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "HTLAB-Leads/0.1 (company intranet tool; daily check of public tender notices)"
GAP = 25  # 同一个网站两次请求之间隔多少秒（政府采购网访问勤了会回「频繁访问」）


def fetch(url, data=None, timeout=30):
    """返回 (状态码, 内容, 出错的话)。data 给了就是 POST。"""
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode() if data else None, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(), ""
    except urllib.error.HTTPError as e:
        return e.code, e.read() or b"", ""
    except Exception as e:  # 连不上、超时、证书不对
        return 0, b"", str(e)


def text(raw):
    for enc in ("utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


def strip(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html)).strip()


class Report:
    def __init__(self, folder):
        self.folder = folder
        self.rows = []
        os.makedirs(folder, exist_ok=True)

    def save(self, name, raw):
        with open(os.path.join(self.folder, name), "wb") as f:
            f.write(raw)

    def add(self, what, ok, note):
        self.rows.append((what, ok, note))
        print("  [%s] %s —— %s" % ("通" if ok else "不通", what, note), flush=True)


def ccgp_search(rep, kw, fulltext, name):
    today = datetime.date.today()
    start = today - datetime.timedelta(days=30)
    q = {"searchtype": "2" if fulltext else "1", "page_index": "1", "bidSort": "0", "buyerName": "", "projectId": "", "pinMu": "0", "bidType": "0",
         "dbselect": "bidx", "kw": kw, "start_time": start.strftime("%Y:%m:%d"), "end_time": today.strftime("%Y:%m:%d"), "timeType": "6",
         "displayZone": "", "zoneId": "", "pppStatus": "0", "agentName": ""}
    code, raw, err = fetch("https://search.ccgp.gov.cn/bxsearch?" + urllib.parse.urlencode(q))
    rep.save(name, raw)
    html = text(raw)
    what = "政府采购网 · %s搜「%s」" % ("全文" if fulltext else "标题", kw)
    if err or code != 200:
        rep.add(what, False, err or "HTTP %d" % code)
    elif "频繁访问" in html:
        rep.add(what, False, "被挡了：网站说访问太频繁（隔 %d 秒还不够，或者不收程序的访问）" % GAP)
    else:
        m = re.search(r"共找到\s*(\d+)\s*条", strip(html))
        titles = [strip(t) for t in re.findall(r'<a[^>]+href="https?://www\.ccgp\.gov\.cn/[^"]+"[^>]*>(.*?)</a>', html, re.S)]
        titles = [t for t in titles if len(t) >= 8][:3]
        rep.add(what, bool(m), ("共 %s 条；" % m.group(1) if m else "页面取到了，但没认出结果数；") + ("例：" + " / ".join(titles) if titles else "没认出标题"))


def main():
    args = sys.argv[1:]
    folder = args[0] if args else "/tmp/lead-sources"
    words = args[1:] or ["反应釜", "高压釜"]
    rep = Report(folder)
    print("结果存到 %s。关键词：%s。全程两三分钟，中间在等是正常的。\n" % (folder, "、".join(words)), flush=True)

    print("一、中国政府采购网（各级政府、高校、研究院所的采购公告）", flush=True)
    code, raw, err = fetch("https://www.ccgp.gov.cn/robots.txt", timeout=20)
    rep.save("ccgp-robots.txt", raw)
    rep.add("政府采购网 · 给程序定的规矩（robots.txt）", code in (200, 404), "没有这个文件，网站没写规矩" if code == 404 else (err or "HTTP %d，%d 字节" % (code, len(raw))))
    for i, kw in enumerate(words[:2]):
        time.sleep(GAP if i else 3)
        ccgp_search(rep, kw, False, "ccgp-title-%d.html" % (i + 1))
    time.sleep(GAP)
    ccgp_search(rep, words[0], True, "ccgp-fulltext.html")

    print("\n二、采购意向公开（买之前 30 天左右先公开打算买什么，是最早的信号）", flush=True)
    time.sleep(GAP)
    code, raw, err = fetch("https://www.ccgp.gov.cn/", timeout=30)
    rep.save("ccgp-home.html", raw)
    # 公开查询的那一页。2026-12-30 从公司外面的网络试：回 406 和一段给浏览器跑的验证（网站挡程序），这种不硬过，只记下来
    code, raw, err = fetch("http://cgyx.ccgp.gov.cn/cgyx/pub/index", timeout=30)
    rep.save("cgyx-index.html", raw)
    page = text(raw)
    if err:
        rep.add("采购意向公开系统的查询页", False, err)
    elif code != 200 or "#ENCODED#" in page or len(raw) < 2000:
        rep.add("采购意向公开系统的查询页", False, "HTTP %d，%d 字节：网站先要过一道给浏览器的验证，不收程序的访问。这个来源不用" % (code, len(raw)))
    else:
        rep.add("采购意向公开系统的查询页", True, "HTTP %d，%d 字节，标题：%s" % (code, len(raw), strip((re.search(r"<title>(.*?)</title>", page, re.S) or [None, ""])[1])[:40]))

    print("\n三、全国公共资源交易平台（各地的工程、货物招标公告）", flush=True)
    code, raw, err = fetch("https://www.ggzy.gov.cn/robots.txt", timeout=20)
    rep.save("ggzy-robots.txt", raw)
    rep.add("公共资源交易平台 · 给程序定的规矩（robots.txt）", code in (200, 404), "没有这个文件" if code == 404 else (err or "HTTP %d，%d 字节" % (code, len(raw))))
    today = datetime.date.today()
    begin = (today - datetime.timedelta(days=30)).isoformat()
    form = {"TIMEBEGIN_SHOW": begin, "TIMEEND_SHOW": today.isoformat(), "TIMEBEGIN": begin, "TIMEEND": today.isoformat(), "SOURCE_TYPE": "1",
            "DEAL_TIME": "06", "DEAL_CLASSIFY": "00", "DEAL_STAGE": "0000", "DEAL_PROVINCE": "0", "DEAL_CITY": "0", "DEAL_PLATFORM": "0",
            "BID_PLATFORM": "0", "DEAL_TRADE": "0", "isShowAll": "1", "PAGENUMBER": "1", "FINDTXT": words[0]}
    code, raw, err = fetch("https://deal.ggzy.gov.cn/ds/deal/dealList_find.jsp", data=form)
    rep.save("ggzy-find.json", raw)
    note = err or "HTTP %d，%d 字节" % (code, len(raw))
    ok = False
    try:
        data = json.loads(text(raw))
        items = data.get("data") or []
        ok = isinstance(items, list)
        note = "共 %s 条；例：%s" % (data.get("ttlrow", "?"), " / ".join(strip(str(x.get("title", "")))[:40] for x in items[:3]) or "这一页是空的")
    except (ValueError, AttributeError):
        note += "；回来的不是预想的格式，开头：" + strip(text(raw))[:80]
    rep.add("公共资源交易平台 · 搜「%s」" % words[0], ok, note)

    print("\n四、生态环境部（建设项目环评：有新项目要上，就要买设备）", flush=True)
    for label, path, name in (("受理公示", "/ywgz/hjyxpj/jsxmhjyxpj/xmslqk/", "mee-accept.html"), ("拟审查公示", "/ywgz/hjyxpj/jsxmhjyxpj/nscxmgs/", "mee-review.html")):
        code, raw, err = fetch("https://www.mee.gov.cn" + path)
        rep.save(name, raw)
        found = re.findall(r'<a[^>]+href="(\./\d{6}/t\d+_\d+\.shtml)"[^>]*>([^<]{8,90})', text(raw))
        rep.add("生态环境部 · " + label, code == 200 and bool(found), err or "HTTP %d；%d 条；最新：%s" % (code, len(found), found[0][1].strip() if found else "没认出条目"))
        if found and label == "受理公示":
            time.sleep(3)
            code, raw, err = fetch("https://www.mee.gov.cn" + path + found[0][0][2:])
            rep.save("mee-accept-detail.html", raw)
            rep.add("生态环境部 · 最新一期受理公示的正文", code == 200, err or "HTTP %d，%d 字节" % (code, len(raw)))
        time.sleep(3)

    good = sum(1 for _, ok, _ in rep.rows if ok)
    print("\n══ 小结：%d 项里 %d 项通 ══" % (len(rep.rows), good))
    for what, ok, note in rep.rows:
        if not ok:
            print("  不通：%s —— %s" % (what, note))
    with open(os.path.join(folder, "summary.json"), "w", encoding="utf-8") as f:
        json.dump([{"what": w, "ok": ok, "note": n} for w, ok, n in rep.rows], f, ensure_ascii=False, indent=1)
    tar = folder.rstrip("/") + ".tar.gz"
    with tarfile.open(tar, "w:gz") as t:
        t.add(folder, arcname=os.path.basename(folder.rstrip("/")))
    print("\n取回来的网页打成了一个包：%s（把这个文件发回来，照着它写读取的程序）" % tar)


if __name__ == "__main__":
    main()
