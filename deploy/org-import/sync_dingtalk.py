#!/usr/bin/env python3
"""和钉钉同步组织架构：后端直接调钉钉的接口，把部门、主管、人员、职位拉过来对上。钉钉里变了就再跑一次。

规则：
- 已有的账号：口令、账号名、角色都不动（改过口令的照旧用自己的，没登录过的还是原来的默认口令），只把部门和职位对上钉钉。
  第一次同步按「账号名 + 姓名」认人，认上了就记下钉钉里的编号；以后按编号认，改名、同音、重名都不会认错。
- 钉钉里新来的人：建账号，账号名 = 姓名全拼（同音的后面加 2、3），口令是你输入的默认口令，登录后必须先改。
- 系统里有、钉钉里没有的账号：只列出来，不停用也不删。
- 部门：钉钉里改名、挪位置，这里跟着改；钉钉里删掉的部门这里不删，只列出来。
- 重名、分不清谁是谁的：不建也不改，列在「要核对的」里（带钉钉编号）。核对后用 --bind 账号名=钉钉编号 指定，可以写多个。

先在钉钉开放平台建一个「企业内部应用」，开通「通讯录部门信息读权限」和「通讯录部门成员读权限」、权限范围选全公司，
把它的 Client ID / Client Secret 写进服务器的 /srv/htagent/config/compose.env（DINGTALK_APP_KEY=…、DINGTALK_APP_SECRET=…），
然后重新 up 一次后端（server-company）。这两个值只放在这个文件里，不要发到群里或别处。

用法（在服务器上，项目目录里；要用有「用户管理」权限的账号）：
    export HT_URL=http://localhost:8080 HT_USER=admin
    read -s HT_PASS && export HT_PASS            # 管理员口令，不回显
    read -s DEFAULT_PASS && export DEFAULT_PASS  # 给新同事的默认口令，不回显（和通知里发的保持一致）
    python3 deploy/org-import/sync_dingtalk.py            # 先预览：谁换部门、新建谁、哪些要核对（不落库）
    python3 deploy/org-import/sync_dingtalk.py --apply    # 确认没问题再真同步
    python3 deploy/org-import/sync_dingtalk.py --bind chenmo2=0123456789 --apply   # 重名的人工指定后再同步
登录会把这个管理员账号在浏览器上的登录挤掉，跑完重新登录即可。只用 Python 标准库。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from import_org import call, login, show  # noqa: E402


def main():
    argv = sys.argv[1:]
    if '-h' in argv or '--help' in argv:
        sys.exit(__doc__)
    apply = '--apply' in argv
    binds = {}
    for i, a in enumerate(argv):
        pair = a[len('--bind='):] if a.startswith('--bind=') else argv[i + 1] if a == '--bind' and i + 1 < len(argv) else None
        if pair is None:
            continue
        if '=' not in pair:
            sys.exit(f'--bind 要写成 账号名=钉钉编号，收到的是：{pair}')
        name, ding_id = pair.split('=', 1)
        binds[name.strip()] = ding_id.strip()
    base = os.environ.get('HT_URL', 'http://localhost:8080').rstrip('/')
    token, default = login(base)
    r = call(f'{base}/api/departments/sync-dingtalk?dryRun={"false" if apply else "true"}', 'POST', {'password': default, 'binds': binds or None}, token)
    show(r, apply, verb='同步')


if __name__ == '__main__':
    main()
