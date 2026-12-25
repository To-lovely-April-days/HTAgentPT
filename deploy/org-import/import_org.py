#!/usr/bin/env python3
"""把 org.json（from_dingtalk.py 转出来的）导进系统：部门树、主管、每个人的账号。可以反复跑，钉钉里变了就再导一次。

新账号：账号名 = 姓名拼音，角色「员工」（没有就自动建），口令是你给的默认口令，登录后必须先改。
已有的账号：口令、账号名、角色都不动（改过口令的照旧用自己的，没登录过的还是原来的默认口令），只把部门和职位对上钉钉。
  认人看账号名和姓名两样；账号名对不上但姓名只有一个人叫的，也认作同一个人；拿不准的不建也不改，列出来请你核对。
系统里有、钉钉名单里没有的账号：只列出来，不停用也不删。
同一上级下同名的部门照旧用，不重复建。

用法（在服务器上，项目目录里；要用有「用户管理」权限的账号）：
    export HT_URL=http://localhost:8080 HT_USER=admin
    read -s HT_PASS && export HT_PASS            # 管理员口令，不回显
    read -s DEFAULT_PASS && export DEFAULT_PASS  # 给大家的默认口令，不回显
    python3 deploy/org-import/import_org.py ~/org.json          # 先预览：建几个部门、几个账号、谁换部门、有没有问题（不落库）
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


def login(base):
    """用环境变量里的管理员账号登录，返回（令牌, 默认口令）。"""
    user, pwd, default = os.environ.get('HT_USER'), os.environ.get('HT_PASS'), os.environ.get('DEFAULT_PASS')
    if not (user and pwd and default):
        sys.exit('先设 HT_USER、HT_PASS（管理员）和 DEFAULT_PASS（默认口令），见文件开头的用法')
    r = call(f'{base}/api/auth/login', 'POST', {'username': user, 'password': pwd, 'terminalId': f'org-import-{uuid.uuid4().hex[:8]}'})
    return r['token'], default


def show(r, apply, verb='导入'):
    """把后端回的结果打印出来（导入文件和钉钉同步共用）。"""
    print((f'已{verb}' if apply else '预览（没落库）') + f"：新建部门 {r['deptsCreated']} 个（已有 {r['deptsExisting']} 个），新建账号 {r['usersCreated']} 个，设主管 {r['headsSet']} 个")
    print(f"新账号的角色：{r['roleName']}" + ('（这次新建的）' if r['roleCreated'] else ''))
    for line in r.get('deptChanges') or []:
        print('  · ' + line)
    new = r.get('usersNew') or []
    if new:
        print(f"新建的账号 {len(new)} 个（默认口令，登录后要先改）：" + '、'.join(new))
    if r['usersExisting']:
        print(f"已有的账号（没重建、口令没动）{len(r['usersExisting'])} 个：" + '、'.join(r['usersExisting']))
    moved = r.get('usersMoved') or []
    print(f"换部门的已有账号 {len(moved)} 个" + ('：' if moved else ''))
    for line in moved:
        print('  · ' + line)
    if 'titlesSet' in r:
        print(f"设了职位 {r['titlesSet']} 个账号（新建职位 {r['positionsCreated']} 个）")
    if r.get('avatarsSet'):
        print(f"头像有变化的账号 {r['avatarsSet']} 个（只记下地址，图片在第一次显示时下载到服务器存一份）")
    gone = r.get('notInSource') or []
    if gone:
        print(f"系统里在用、这次名单里没对上的员工账号 {len(gone)} 个（没动，离职的请到「用户管理」里停用）：" + '、'.join(gone))
    if r['problems']:
        print(f"要核对的 {len(r['problems'])} 条：")
    for p in r['problems']:
        print('  · ' + p)
    if not apply:
        print('\n没问题的话加 --apply 再跑一次。')


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if not args:
        sys.exit(__doc__)
    apply = '--apply' in sys.argv
    base = os.environ.get('HT_URL', 'http://localhost:8080').rstrip('/')
    data = json.load(open(args[0], encoding='utf-8'))
    token, default = login(base)
    r = call(f'{base}/api/departments/import?dryRun={"false" if apply else "true"}', 'POST', {'data': data, 'password': default}, token)
    show(r, apply)


if __name__ == '__main__':
    main()
