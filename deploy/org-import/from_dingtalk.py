#!/usr/bin/env python3
"""把钉钉导出的「组织架构全览.html」转成导入用的 org.json，顺带出一份账号名单 accounts.csv 给人核对、分发。

只能在 Mac 上跑（拼音用系统自带的汉字转拼音，不用装包）。用法：
    python3 deploy/org-import/from_dingtalk.py ~/Desktop/Project/组织架构全览.html out/
产出（含员工姓名，别提交到仓库）：
    out/org.json      部门树（含主管）、每个人的账号名、所在部门、职位（导出里有才带）→ 交给 import_org.py 导入
    out/accounts.csv  姓名、账号名、部门、备注（姓名整理过的、同音加了数字的、跳过的都写在备注里）

规则：
- 账号名 = 姓名拼音（小写、连写），姓是多音字的按姓氏读音（单 shan、查 zha、翟 zhai……）；同音的后面加 2、3；
- 名字里带的手机号、公司前缀去掉（「广州霍桐张三」→ 张三）；括号里的说明留在显示名里（同名的两个人靠它区分）；
- 名字里带「测试」的当测试账号跳过；
- 一个人在几个部门：他当主管的那个部门优先，否则取第一个；全部部门也一起带上，系统里已有的账号现在的部门是其中之一就不挪；
- 职位：导出里这个人有职位才带上（2026-12-08 那份导出里所有人都没有职位）；
- 每个部门的主管取钉钉里标的第一个主管；公司本身是最上面一层部门，各分公司挂在它下面。
"""
import csv
import json
import os
import re
import subprocess
import sys

SURNAME = {'单': 'shan', '查': 'zha', '朴': 'piao', '翟': 'zhai', '曾': 'zeng', '解': 'xie', '区': 'ou', '仇': 'qiu', '乐': 'yue',
           '盖': 'ge', '缪': 'miao', '覃': 'qin', '尉': 'yu', '秘': 'bi', '种': 'chong', '繁': 'po', '卜': 'bu', '员': 'yun', '沈': 'shen'}
PREFIX = re.compile(r'^(?:.*?-)?(?:广州分公司销售|霍桐仪器|安徽霍桐|广州霍桐|北京霍桐|上海霍桐|安庆霍桐|山西霍桐)-?')


def pinyin_all(texts):
    """用 macOS 的汉字转拼音（Foundation 的 Mandarin→Latin），一次转一批，返回每个字之间用空格隔开的拼音。"""
    js = ('ObjC.import("Foundation");'
          'var a=JSON.parse(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("PY_IN")));'
          'JSON.stringify(a.map(function(s){var n=$.NSString.stringWithString(s);'
          'var t=n.stringByApplyingTransformReverse($.NSStringTransformMandarinToLatin,false);'
          't=t.stringByApplyingTransformReverse($.NSStringTransformStripDiacritics,false);return ObjC.unwrap(t);}))')
    out = subprocess.run(['osascript', '-l', 'JavaScript', '-e', js], capture_output=True, text=True, check=True,
                         env={**os.environ, 'PY_IN': json.dumps(texts, ensure_ascii=False)})
    return json.loads(out.stdout)


def clean(name):
    """去掉手机号、公司前缀；返回（显示名, 用来转拼音的部分, 备注）。"""
    raw = name
    n = re.sub(r'[\s]*[0-9*]{6,}$', '', name).strip()          # 结尾的手机号、打码手机号
    n = PREFIX.sub('', n).strip()
    note = '' if n == raw else f'原名「{raw}」'
    base = re.sub(r'（.*?）|\(.*?\)', '', n).strip()            # 括号里的说明不进账号名
    return n, base, note


def main(src, outdir):
    s = open(src, encoding='utf-8').read()
    d = json.loads(re.search(r'const DATA = (\{.*?\});\s*\n', s, flags=re.S).group(1))
    persons, depts = d['persons'], d['depts']
    by_name = {p['name']: pid for pid, p in persons.items()}
    managed = {}                                                  # 人 → 他当主管的部门
    for x in depts:
        for m in x['managers'][:1]:
            if m in by_name:
                managed.setdefault(by_name[m], []).append(x['id'])

    people, skipped = [], []
    for pid, p in persons.items():
        if '测试' in p['name']:
            skipped.append((p['name'], '测试账号，跳过'))
            continue
        disp, base, note = clean(p['name'])
        dept = next((k for k in p['depts'] if k in managed.get(pid, [])), p['depts'][0] if p['depts'] else None)
        if len(p['depts']) > 1:
            note = (note + '；' if note else '') + f"在 {len(p['depts'])} 个部门，归到「{next(x['name'] for x in depts if x['id'] == dept)}」"
        title = (p.get('title') or p.get('job') or '').strip() or None
        people.append({'key': pid, 'displayName': disp, 'base': base, 'deptKey': dept, 'deptKeys': list(p['depts']), 'title': title, 'note': note})

    pys = pinyin_all([x['base'] for x in people])
    taken = {}
    for x, py in zip(people, pys):
        parts = [w for w in re.split(r'[\s·]+', py.lower()) if w]
        if re.fullmatch(r'[一-鿿]{2,4}', x['base']) and x['base'][0] in SURNAME and parts:
            parts[0] = SURNAME[x['base'][0]]
        u = re.sub(r'[^a-z0-9]', '', ''.join(parts)) or 'user'
        u = u[:30]
        n = taken.get(u, 0) + 1
        taken[u] = n
        if n > 1:
            x['note'] = (x['note'] + '；' if x['note'] else '') + f'和别人同音，账号名后面加了 {n}'
            u = f'{u}{n}'
        x['username'] = u
        if not re.fullmatch(r'[一-鿿（）()]{2,12}', x['displayName']):
            x['note'] = (x['note'] + '；' if x['note'] else '') + '名字不是常规中文名，请核对'

    # 公司本身也在部门列表里（最上面那层，没有上级）：照钉钉的样子，各分公司挂在它下面
    out_depts = [{'key': x['id'], 'name': x['name'], 'parentKey': None if x['parent'] in (None, '') else str(x['parent']),
                  'headKey': by_name.get(x['managers'][0]) if x['managers'] else None} for x in depts]
    os.makedirs(outdir, exist_ok=True)
    with open(os.path.join(outdir, 'org.json'), 'w', encoding='utf-8') as f:
        json.dump({'company': d['meta']['org'], 'departments': out_depts,
                   'users': [{k: x[k] for k in ('key', 'username', 'displayName', 'deptKey', 'deptKeys', 'title')} for x in people]}, f, ensure_ascii=False, indent=1)
    path = {x['id']: x['path'].split(' / ', 1)[-1] for x in depts}
    with open(os.path.join(outdir, 'accounts.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['姓名', '账号名', '部门', '职位', '备注'])
        for x in sorted(people, key=lambda x: path.get(x['deptKey'], '')):
            w.writerow([x['displayName'], x['username'], path.get(x['deptKey'], ''), x['title'] or '', x['note']])
        for n, why in skipped:
            w.writerow([n, '', '', '', why])
    titled = sum(1 for x in people if x['title'])
    print(f"部门 {len(out_depts)} 个，账号 {len(people)} 个（带职位的 {titled} 个），跳过 {len(skipped)} 个 → {outdir}")


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
