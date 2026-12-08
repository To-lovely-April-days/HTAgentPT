#!/usr/bin/env python3
"""把 org.json（from_dingtalk.py 转出来的）导进系统：部门树、主管、每个人的账号。

新账号：账号名 = 姓名拼音，角色「员工」（没有就自动建），口令是你给的默认口令，登录后必须先改。
同一上级下同名的部门、已有的账号名照旧用，不重复建；可以重跑。

用法（在服务器上，项目目录里；要用有「用户管理」权限的账号）：
    export HT_URL=http://localhost:8080 HT_USER=admin
    read -s HT_PASS && export HT_PASS            # 管理员口令，不回显
    read -s DEFAULT_PASS && export DEFAULT_PASS  # 给大家的默认口令，不回显
    python3 deploy/org-import/import_org.py ~/org.json          # 先预览：建几个部门、几个账号、有没有问题（不落库）
    python3 deploy/org-import/import_org.py ~/org.json --apply  # 确认没问题再真导
登录会把这个管理员账号在浏览器上的登录挤掉，跑完重新登录即可。只用 Python 标准库。
"""
import json
import os
import sys
import urllib.error
import urllib.request
import uuid


def call(url, method, body=None, token=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header('Content-Type', 'application/json')
    req.add_header('X-Terminal-Id', 'org-import')
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get('message')
        except Exception:
            msg = None
        sys.exit(f'出错（HTTP {e.code}）：{msg or e.reason}')


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if not args:
        sys.exit(__doc__)
    apply = '--apply' in sys.argv
    base = os.environ.get('HT_URL', 'http://localhost:8080').rstrip('/')
    user, pwd, default = os.environ.get('HT_USER'), os.environ.get('HT_PASS'), os.environ.get('DEFAULT_PASS')
    if not (user and pwd and default):
        sys.exit('先设 HT_USER、HT_PASS（管理员）和 DEFAULT_PASS（默认口令），见文件开头的用法')
    data = json.load(open(args[0], encoding='utf-8'))
    login = call(f'{base}/api/auth/login', 'POST', {'username': user, 'password': pwd, 'terminalId': f'org-import-{uuid.uuid4().hex[:8]}'})
    token = login['token']
    r = call(f'{base}/api/departments/import?dryRun={"false" if apply else "true"}', 'POST', {'data': data, 'password': default}, token)
    print(('已导入' if apply else '预览（没落库）') + f"：新建部门 {r['deptsCreated']} 个（已有 {r['deptsExisting']} 个），新建账号 {r['usersCreated']} 个，设主管 {r['headsSet']} 个")
    print(f"新账号的角色：{r['roleName']}" + ('（这次新建的）' if r['roleCreated'] else ''))
    if r['usersExisting']:
        print(f"已有的账号（没重建、口令没动）{len(r['usersExisting'])} 个：" + '、'.join(r['usersExisting']))
    for p in r['problems']:
        print('  · ' + p)
    if not apply:
        print('\n没问题的话加 --apply 再跑一次。')


if __name__ == '__main__':
    main()
