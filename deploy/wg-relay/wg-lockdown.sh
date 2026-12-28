#!/usr/bin/env bash
# 公司服务器上用：收紧「从通道（wg0）进来的人」能碰到什么。见 deploy/ubuntu24-workstation.md 第 19.6 节。要用 root 运行。
# 不收紧的话，连上通道的人除了网页（8080），还够得着这台服务器上别的端口：数据库、模型接口、SSH。
#
#   wg-lockdown.sh on [--ssh 通道地址] [端口 …]   只放行这些端口（不写就是 8080）；--ssh 是另外允许这一个通道地址用 SSH 登录服务器
#   wg-lockdown.sh off                            放开，回到没收紧的样子
#   wg-lockdown.sh status                         现在收紧了没有、放行了什么
#
# 做法：在 /etc/wireguard/wg0.conf 里加几条随通道开关的防火墙规则（都带 wg-lock 标记），然后把通道重启一下（断几秒）。
# 通道要是因此起不来，自动把配置改回去、把通道重新拉起来。只管从 wg0 进来的流量，公司内网的访问一点不受影响。
set -euo pipefail

IF=wg0
CONF="${WG_CONF:-/etc/wireguard/$IF.conf}"
MARK="-m comment --comment wg-lock"

die() { echo "没做成：$*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "要用 root 运行（前面加 sudo）"; }
need_conf() { [ -f "$CONF" ] || die "没找到 $CONF：这台机器还没接上通道"; }

# 去掉以前加的那几行
strip() { grep -v -e 'wg-lock' "$1" || true; }

# 把通道停掉、换上新配置、再启动；起不来就换回旧的
swap() {
  local new="$1" bak
  bak="$(mktemp "$(dirname "$CONF")/.wg0.bak.XXXXXX")"
  cp -p "$CONF" "$bak"
  systemctl stop "wg-quick@$IF" >/dev/null 2>&1 || true
  install -m 600 "$new" "$CONF"
  rm -f "$new"
  if systemctl start "wg-quick@$IF" >/dev/null 2>&1; then
    rm -f "$bak"
    return 0
  fi
  echo "通道没启动起来，原因看下面几行；配置已经改回原样：" >&2
  journalctl -u "wg-quick@$IF" -n 12 --no-pager 2>/dev/null | sed 's/^/    /' >&2 || true
  systemctl stop "wg-quick@$IF" >/dev/null 2>&1 || true
  install -m 600 "$bak" "$CONF"
  rm -f "$bak"
  systemctl start "wg-quick@$IF" >/dev/null 2>&1 || echo "原来的配置也没启动起来：sudo systemctl status wg-quick@$IF 看原因" >&2
  return 1
}

cmd_on() {
  need_root; need_conf
  local ssh_from="" ports=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --ssh) ssh_from="${2:-}"; shift 2 || die "--ssh 后面要写一个通道地址，比如 10.8.0.3" ;;
      *) ports+=("$1"); shift ;;
    esac
  done
  [ ${#ports[@]} -gt 0 ] || ports=(8080)
  local p
  for p in "${ports[@]}"; do
    case "$p" in ""|*[!0-9]*) die "端口要写数字：$p" ;; esac
    [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "端口不对：$p"
  done
  if [ -n "$ssh_from" ]; then
    case "$ssh_from" in *[!0-9.]*|"") die "--ssh 后面要写通道里的一个地址，比如 10.8.0.3" ;; esac
  fi
  have_chain() { iptables -S "$1" >/dev/null 2>&1; }
  have_chain INPUT || die "没有 iptables，或者用不了"
  local docker=""
  if have_chain DOCKER-USER; then docker=1; fi

  # 规则是一条条插到最前面的，所以先写的在下面：最后一条 DROP 兜底，放行的在它上面
  local up=() down=() spec
  add() { spec="$1"; up+=("PostUp = iptables -I $spec"); down+=("PostDown = iptables -D $spec || true"); }
  add "INPUT -i %i $MARK -j DROP"
  add "INPUT -i %i -p icmp $MARK -j ACCEPT"
  add "INPUT -i %i -m conntrack --ctstate ESTABLISHED,RELATED $MARK -j ACCEPT"
  for p in "${ports[@]}"; do add "INPUT -i %i -p tcp --dport $p $MARK -j ACCEPT"; done
  if [ -n "$ssh_from" ]; then add "INPUT -i %i -s $ssh_from -p tcp --dport 22 $MARK -j ACCEPT"; fi
  if [ -n "$docker" ]; then
    # 网页这类跑在容器里的服务，流量不走 INPUT，走 Docker 的转发：在它留给用户的链里按「原本要去的端口」放行
    # 开机时通道和 Docker 一起启动，通道常常先到：那时 DOCKER-USER 这条链还没有，下面的规则加不上，
    # wg-quick 就把通道整个撤掉，重启一次服务器外面就全进不来了。所以先等 Docker 把链建出来，最多等 60 秒；
    # 60 秒还没有（Docker 没起来）就自己先建一条空的，Docker 起来以后会接着用，里面的规则不会被它清掉。
    up+=("PostUp = n=0; until iptables -S DOCKER-USER >/dev/null 2>&1 || [ \$n -ge 300 ]; do sleep 0.2; n=\$((n+1)); done; iptables -S DOCKER-USER >/dev/null 2>&1 || iptables -N DOCKER-USER; : wg-lock")
    add "DOCKER-USER -i %i $MARK -j DROP"
    for p in "${ports[@]}"; do add "DOCKER-USER -i %i -p tcp -m conntrack --ctorigdstport $p $MARK -j RETURN"; done
  fi

  local new
  new="$(mktemp "$(dirname "$CONF")/.wg0.new.XXXXXX")"
  # 新的几行放在 [Interface] 那一段的最后（第一个 [Peer] 前面）
  {
    strip "$CONF" | awk '/^\[Peer\]/ { exit } { line[++n] = $0 } END { while (n > 0 && line[n] == "") n--; for (i = 1; i <= n; i++) print line[i] }'
    echo "# wg-lock：从通道进来的只能访问 ${ports[*]}${ssh_from:+；$ssh_from 可以用 SSH}。用 wg-lockdown.sh 改，不要手改"
    printf '%s\n' "${up[@]}"
    printf '%s\n' "${down[@]}"
    echo
    strip "$CONF" | awk 'found || /^\[Peer\]/ { found = 1; print }'
  } > "$new"
  swap "$new" || exit 1
  echo "收紧了：从通道进来的只能访问端口 ${ports[*]}${ssh_from:+，另外 $ssh_from 可以用 SSH 登录}；别的端口（数据库、模型接口等）都够不着。"
  [ -n "$docker" ] || echo "注意：没找到 Docker 的 DOCKER-USER 链，只管住了直接跑在这台机器上的服务。"
  echo "公司内网的访问不受影响。要放开：$0 off"
}

cmd_off() {
  need_root; need_conf
  grep -q 'wg-lock' "$CONF" || { echo "本来就没收紧"; return 0; }
  local new
  new="$(mktemp "$(dirname "$CONF")/.wg0.new.XXXXXX")"
  # 先停通道（按现在的配置把规则删掉），再换成没有那几行的配置
  strip "$CONF" > "$new"
  swap "$new" || exit 1
  echo "放开了：从通道进来的人现在能访问这台服务器上所有对外开着的端口。"
}

cmd_status() {
  need_root; need_conf
  if grep -q 'wg-lock' "$CONF"; then grep '^# wg-lock' "$CONF" | sed 's/^# wg-lock：/收紧了：/'; else echo "没收紧"; fi
  echo "现在生效的规则："
  { iptables -S INPUT 2>/dev/null; iptables -S DOCKER-USER 2>/dev/null; } | grep 'wg-lock' | sed 's/^/  /' || echo "  （没有）"
}

case "${1:-}" in
  on) shift; cmd_on "$@" ;;
  off) cmd_off ;;
  status) cmd_status ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
