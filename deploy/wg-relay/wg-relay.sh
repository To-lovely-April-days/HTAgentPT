#!/usr/bin/env bash
# 云服务器上的 WireGuard 中转，不装 Docker（云服务器上已经跑着别的业务、不想动它的防火墙和容器时用）。
# 见 deploy/ubuntu24-workstation.md 第 19.5 节。要用 root 运行；系统内核要带 WireGuard（5.6 以上都带）。
#
#   wg-relay.sh check                      只看不改：这台机器能不能装、会碰到什么
#   wg-relay.sh init <公网地址> [限速]     装好并启动。限速写成 3mbit 这样，不写就不限
#   wg-relay.sh add <名字>                 加一个人（或公司服务器），打印配置文件在哪；装了 qrencode 顺便出二维码
#   wg-relay.sh del <名字>                 删掉一个人，他的配置立刻失效
#   wg-relay.sh list                       都有谁、谁连着（最近一次握手是多久以前）
#   wg-relay.sh rate <限速|off>            改限速（如 5mbit），马上生效；off 是不限
#   wg-relay.sh only <通道地址|off>        通道里的人只能和这一个地址（公司服务器）通，人和人之间不通；off 是放开
#   wg-relay.sh remove                     整个撤掉，机器回到装之前的样子（密钥和配置打包留一份在 /root）
#
# 它动的东西只有这些：
#   · 一个软件包 wireguard-tools（没有后台服务）
#   · 一个虚拟网卡 wg0（10.8.0.1/24），监听 UDP 51820
#   · 系统的转发开关 net.ipv4.ip_forward（通道开着时为 1，撤掉时改回原来的值）
#   · 防火墙里加几条规则，通道关掉时自己删掉：只让通道里的互相通；别的一律不转发；
#     通道里的人碰不到这台机器自己的服务（网站、数据库、面板都碰不到，只能 ping）
#   · 开着 firewalld 的：放行 UDP 51820，把 wg0 放进 block 区并允许它区内转发
# 不碰 nginx、数据库和别的服务，不重启任何东西。
set -euo pipefail

DIR="${WG_DIR:-/etc/wireguard}"
IF=wg0
CONF="$DIR/$IF.conf"
STATE="$DIR/relay"
NET=10.8.0
PORT=51820

die() { echo "没做成：$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
need_root() { [ "$(id -u)" = 0 ] || die "要用 root 运行（前面加 sudo）"; }
need_init() { [ -f "$CONF" ] || die "还没装：先运行 $0 init <公网地址>"; }
fw_on() { have firewall-cmd && [ "$(firewall-cmd --state 2>/dev/null)" = running ]; }
# 对外的那个网卡在 firewalld 的哪个区（放行端口要加在那个区）
wan_zone() {
  local dev zone
  dev="$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')"
  zone="$(firewall-cmd --get-zone-of-interface="$dev" 2>/dev/null || true)"
  [ -n "$zone" ] || zone="$(firewall-cmd --get-default-zone)"
  echo "$zone"
}
# 改了 wg0.conf 以后让它生效，不断开已经连着的人
apply() {
  if ip link show "$IF" >/dev/null 2>&1; then
    wg syncconf "$IF" <(wg-quick strip "$IF")
  fi
}
# 把通道加的防火墙规则和限速都拿掉（有几条删几条，没有也不报错），转发开关改回装之前的值。
# 通道正常关掉时 wg0.conf 里的 PostDown 已经做过这些；这里是给没正常关掉的情况兜底（启动到一半失败、网卡被别人删了）
rules_off() {
  local spec
  local mark="-m comment --comment wg-relay"   # 每条规则都带这个标记，只删自己加的
  for spec in "FORWARD -i $IF -o $IF $mark -j ACCEPT" "FORWARD $mark -j DROP" \
              "INPUT -i $IF -m conntrack --ctstate ESTABLISHED,RELATED $mark -j ACCEPT" "INPUT -i $IF -p icmp $mark -j ACCEPT" "INPUT -i $IF $mark -j DROP"; do
    # shellcheck disable=SC2086
    while iptables -C $spec 2>/dev/null; do iptables -D $spec 2>/dev/null || break; done
  done
  only_off
  tc qdisc del dev "$IF" root 2>/dev/null || true
  if [ -f "$STATE/ip_forward.was" ]; then sysctl -q -w "net.ipv4.ip_forward=$(cat "$STATE/ip_forward.was")" || true; fi
}
# 把「只能和公司服务器通」那条现在生效的规则拿掉（按标记找，有几条删几条）
only_off() {
  local spec
  # 一条都没有时 grep 的返回值不是 0，不能让它把整个脚本带停
  { iptables -S FORWARD 2>/dev/null || true; } | { grep -- '--comment wg-relay-only' || true; } | sed 's/^-A /-D /' | while read -r spec; do
    # shellcheck disable=SC2086
    iptables $spec 2>/dev/null || true
  done
}
fw_off() {
  [ -f "$STATE/firewalld.zone" ] && fw_on || return 0
  local zone p
  zone="$(cat "$STATE/firewalld.zone")"
  for p in "" "--permanent"; do
    firewall-cmd $p --zone="$zone" --remove-port="$PORT/udp" >/dev/null 2>&1 || true
    firewall-cmd $p --zone=block --remove-interface="$IF" >/dev/null 2>&1 || true
    firewall-cmd $p --zone=block --remove-forward >/dev/null 2>&1 || true
  done
}
# 公网地址只要地址本身：前面的 http://、后面的斜杠和端口都去掉；剩下的只能是字母、数字、点和横线（IP 或域名）
clean_endpoint() {
  local e="${1:-}"
  e="${e#*://}"; e="${e%%/*}"; e="${e%%:*}"
  case "$e" in ""|*[!A-Za-z0-9.-]*) die "公网地址写得不对：只写 IP 或域名，比如 203.0.113.9" ;; esac
  echo "$e"
}
check_rate() {
  case "${1:-}" in *[0-9]kbit|*[0-9]mbit) ;; *) die "限速要写成 3mbit 或 800kbit 这样" ;; esac
  have tc || die "要限速得有 tc 命令（装 iproute-tc）"
}
# 名字：不能有空格、斜杠、# 和方括号，别的都行（中文也行）
check_name() {
  local n="${1:-}"
  [ -n "$n" ] || die "要写名字，比如：$0 add zhangsan"
  case "$n" in *[[:space:]/\\\#\[\]]*) die "名字里不能有空格、斜杠、# 和方括号" ;; esac
  [ "${#n}" -le 40 ] || die "名字太长（最多 40 个字）"
}

cmd_check() {
  echo "== 系统和内核"
  ( . /etc/os-release 2>/dev/null && echo "${NAME:-?} ${VERSION:-}" ) || true
  uname -r
  echo "== 内核带不带 WireGuard"
  if modinfo wireguard >/dev/null 2>&1 || [ -d /sys/module/wireguard ]; then echo "带"; else echo "不带（这个办法用不了）"; fi
  echo "== 命令行工具"
  if have wg && have wg-quick; then echo "已经装了"
  elif have dnf; then dnf -q info wireguard-tools 2>/dev/null | grep -E '^(Name|Version|Repository|名称|版本|仓库)' || echo "软件源里没找到 wireguard-tools"
  elif have yum; then yum -q info wireguard-tools 2>/dev/null | grep -E '^(Name|Version|Repo|名称|版本|仓库)' || echo "软件源里没找到 wireguard-tools"
  elif have apt-get; then apt-cache policy wireguard-tools 2>/dev/null | sed -n 1,3p
  else echo "不认识这个系统的装包命令"; fi
  echo "== 防火墙"
  if fw_on; then echo "firewalld 开着，对外网卡在 $(wan_zone) 区，版本 $(firewall-cmd --version 2>/dev/null)"; else echo "firewalld 没开"; fi
  if have iptables; then iptables -V; else echo "没有 iptables 命令（这个办法用不了）"; fi
  echo "== UDP $PORT 有没有被占"
  ss -lnu 2>/dev/null | grep -E ":$PORT\b" || echo "没被占"
  echo "== 转发开关现在是"
  sysctl -n net.ipv4.ip_forward
  echo "== 限速和二维码要用的命令"
  have tc && echo "tc 有" || echo "tc 没有（不能限速，要限速先装 iproute-tc）"
  have qrencode && echo "qrencode 有" || echo "qrencode 没有（手机不能扫码，只能导入文件；要扫码先装 qrencode）"
  echo "== 装过没有"
  [ -f "$CONF" ] && echo "装过了：$CONF" || echo "没装过"
}

cmd_init() {
  need_root
  local endpoint="${1:-}" rate="${2:-}"
  [ -n "$endpoint" ] || die "要写这台云服务器的公网地址：$0 init <公网地址> [限速，如 3mbit]"
  endpoint="$(clean_endpoint "$endpoint")"
  [ ! -e "$CONF" ] || die "已经装过了（$CONF 在）。要重装先运行 $0 remove"
  if [ -n "$rate" ]; then check_rate "$rate"; fi
  have iptables || die "没有 iptables 命令"
  if ! have wg || ! have wg-quick; then
    echo "装 wireguard-tools …"
    if have dnf; then dnf install -y wireguard-tools
    elif have yum; then yum install -y wireguard-tools
    elif have apt-get; then apt-get install -y wireguard-tools
    else die "不认识这个系统的装包命令，请先自己装好 wireguard-tools"; fi
  fi
  modprobe wireguard 2>/dev/null || [ -d /sys/module/wireguard ] || die "内核里没有 WireGuard 模块"

  umask 077
  mkdir -p "$STATE/clients"
  local priv pub was
  priv="$(wg genkey)"
  pub="$(printf '%s' "$priv" | wg pubkey)"
  was="$(sysctl -n net.ipv4.ip_forward)"
  printf '%s\n' "$endpoint" > "$STATE/endpoint"
  printf '%s\n' "$pub" > "$STATE/server.pub"
  printf '%s\n' "$was" > "$STATE/ip_forward.was"
  {
    echo "[Interface]"
    echo "Address = $NET.1/24"
    echo "ListenPort = $PORT"
    echo "PrivateKey = $priv"
    echo "# 只让通道里的互相通（公司服务器 ↔ 远程的人），别的一律不转发；通道里的人碰不到这台机器自己的服务（只能 ping）"
    echo "PostUp = sysctl -q -w net.ipv4.ip_forward=1"
    echo "PostUp = iptables -I FORWARD 1 -i %i -o %i -m comment --comment wg-relay -j ACCEPT"
    echo "PostUp = iptables -I FORWARD 2 -m comment --comment wg-relay -j DROP"
    echo "PostUp = iptables -I INPUT 1 -i %i -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment wg-relay -j ACCEPT"
    echo "PostUp = iptables -I INPUT 2 -i %i -p icmp -m comment --comment wg-relay -j ACCEPT"
    echo "PostUp = iptables -I INPUT 3 -i %i -m comment --comment wg-relay -j DROP"
    if [ -n "$rate" ]; then
      echo "# 限速：经这台机器转的流量最多占这么多带宽，不挤机器上原有的业务"
      echo "PostUp = tc qdisc replace dev %i root tbf rate $rate burst 32kb latency 400ms || true"
    fi
    echo "PostDown = iptables -D FORWARD -i %i -o %i -m comment --comment wg-relay -j ACCEPT"
    echo "PostDown = iptables -D FORWARD -m comment --comment wg-relay -j DROP"
    echo "PostDown = iptables -D INPUT -i %i -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment wg-relay -j ACCEPT"
    echo "PostDown = iptables -D INPUT -i %i -p icmp -m comment --comment wg-relay -j ACCEPT"
    echo "PostDown = iptables -D INPUT -i %i -m comment --comment wg-relay -j DROP"
    echo "PostDown = sysctl -q -w net.ipv4.ip_forward=$was"
  } > "$CONF"

  if fw_on; then
    local zone
    zone="$(wan_zone)"
    echo "firewalld 开着：在 $zone 区放行 UDP $PORT，把 $IF 放进 block 区并允许区内转发"
    # 现在生效的和重启后还在的各加一遍，不用重载防火墙
    local p
    for p in "" "--permanent"; do
      firewall-cmd $p --zone="$zone" --add-port="$PORT/udp" >/dev/null
      firewall-cmd $p --zone=block --add-interface="$IF" >/dev/null
      firewall-cmd $p --zone=block --add-forward >/dev/null
    done
    printf '%s\n' "$zone" > "$STATE/firewalld.zone"
  fi

  if ! systemctl enable --now "wg-quick@$IF" >/dev/null 2>&1; then
    # 没启动起来：把已经加上的规则都收拾掉，配置挪到一边，机器回到装之前的样子
    echo "通道没启动起来，原因看下面几行；已经加的规则都撤掉了，机器和装之前一样：" >&2
    journalctl -u "wg-quick@$IF" -n 15 --no-pager 2>/dev/null | sed 's/^/    /' >&2 || true
    systemctl disable --now "wg-quick@$IF" >/dev/null 2>&1 || true
    ip link del "$IF" 2>/dev/null || true
    rules_off
    fw_off
    rm -rf "$CONF" "$STATE"
    exit 1
  fi
  echo
  echo "装好了。通道的地址段是 $NET.0/24，这台云服务器是 $NET.1，监听 UDP $PORT。"
  echo "接下来："
  echo "  1. 给公司服务器建一份配置：  $0 add htagent-server"
  echo "  2. 给每个要远程用的人各建一份：$0 add 名字"
  echo "  3. 看谁连上了：              $0 list"
  if ! fw_on; then echo "这台机器没开 firewalld：云控制台的安全组里要放行 UDP $PORT（面板自己带防火墙的，也在面板里放行）。"; fi
}

cmd_add() {
  need_root; need_init
  local name="${1:-}"
  check_name "$name"
  if grep -qxF "# BEGIN $name" "$CONF"; then die "已经有叫「$name」的了。换个名字，或者先 $0 del $name"; fi
  local n=2
  while grep -qE "^AllowedIPs = $NET\.$n/32$" "$CONF"; do
    n=$((n + 1))
    [ "$n" -le 254 ] || die "地址用完了（最多 253 个）"
  done
  umask 077
  local priv pub psk endpoint out
  priv="$(wg genkey)"
  pub="$(printf '%s' "$priv" | wg pubkey)"
  psk="$(wg genpsk)"
  endpoint="$(clean_endpoint "$(cat "$STATE/endpoint")")"   # 以前存下的地址带了斜杠之类的，这里也收拾一遍
  out="$STATE/clients/$name.conf"
  {
    echo
    echo "# BEGIN $name"
    echo "[Peer]"
    echo "PublicKey = $pub"
    echo "PresharedKey = $psk"
    echo "AllowedIPs = $NET.$n/32"
    echo "# END $name"
  } >> "$CONF"
  {
    echo "[Interface]"
    echo "PrivateKey = $priv"
    echo "Address = $NET.$n/24"
    echo
    echo "[Peer]"
    echo "PublicKey = $(cat "$STATE/server.pub")"
    echo "PresharedKey = $psk"
    echo "Endpoint = $endpoint:$PORT"
    echo "# 只有访问通道里地址的流量走通道，自己上网照旧走本地"
    echo "AllowedIPs = $NET.0/24"
    echo "# 在路由器后面的靠它保持通道（公司服务器必须有这一行）"
    echo "PersistentKeepalive = 25"
  } > "$out"
  apply
  echo "加好了：「$name」的地址是 $NET.$n"
  echo "配置文件：$out"
  echo "这个文件等于钥匙，只发给本人。"
  if have qrencode; then
    echo "手机用 WireGuard 客户端扫这个码："
    qrencode -t ansiutf8 < "$out"
  fi
}

cmd_del() {
  need_root; need_init
  local name="${1:-}"
  check_name "$name"
  grep -qxF "# BEGIN $name" "$CONF" || die "没有叫「$name」的"
  local tmp
  tmp="$(mktemp "$DIR/.wg0.XXXXXX")"
  # 去掉这个人的那一段（连同它前面的那个空行）
  B="# BEGIN $name" E="# END $name" awk '
    BEGIN { b = ENVIRON["B"]; e = ENVIRON["E"] }
    $0 == b { skip = 1; held = 0; next }
    skip { if ($0 == e) skip = 0; next }
    held { print ""; held = 0 }
    $0 == "" { held = 1; next }
    { print }
    END { if (held) print "" }
  ' "$CONF" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$CONF"
  rm -f "$STATE/clients/$name.conf"
  apply
  echo "删掉了：「$name」的配置已经失效"
}

cmd_list() {
  need_root; need_init
  local now dump
  now="$(date +%s)"
  dump="$(wg show "$IF" dump 2>/dev/null | tail -n +2 || true)"
  [ -n "$dump" ] || ip link show "$IF" >/dev/null 2>&1 || echo "（通道现在没开着：systemctl start wg-quick@$IF）"
  # 名字和公钥在 wg0.conf 里；最近握手、流量在 wg show 里
  DUMP="$dump" awk -v now="$now" '
    BEGIN {
      n = split(ENVIRON["DUMP"], rows, "\n")
      for (i = 1; i <= n; i++) { split(rows[i], f, "\t"); seen[f[1]] = f[5]; rx[f[1]] = f[6]; tx[f[1]] = f[7] }
      printf "%-22s %-12s %-18s %s\n", "名字", "地址", "最近握手", "收 / 发"
    }
    /^# BEGIN / { name = substr($0, 9) }
    /^PublicKey = / { key = substr($0, 13) }
    /^AllowedIPs = / { ip = substr($0, 14); sub(/\/32$/, "", ip) }
    /^# END / {
      t = seen[key] + 0
      if (t == 0) when = "没连过"
      else { d = now - t; when = d < 180 ? "连着（" d " 秒前）" : d < 7200 ? int(d / 60) " 分钟前" : d < 172800 ? int(d / 3600) " 小时前" : int(d / 86400) " 天前" }
      printf "%-22s %-12s %-18s %.1f / %.1f MB\n", name, ip, when, rx[key] / 1048576, tx[key] / 1048576
      count++
    }
    END { if (!count) print "（还没有人，用 add 加）" }
  ' "$CONF"
}

cmd_rate() {
  need_root; need_init
  local rate="${1:-}"
  [ -n "$rate" ] || die "要写限速：$0 rate 5mbit，或者 $0 rate off"
  if [ "$rate" != off ]; then check_rate "$rate"; fi
  local tmp
  tmp="$(mktemp "$DIR/.wg0.XXXXXX")"
  # 先把原来的限速那两行去掉，要限的话在第一条 PostDown 前面写上新的
  RATE="$rate" awk '
    /^# 限速/ || /^PostUp = tc qdisc / { next }
    /^PostDown/ && !done && ENVIRON["RATE"] != "off" {
      print "# 限速：经这台机器转的流量最多占这么多带宽，不挤机器上原有的业务"
      print "PostUp = tc qdisc replace dev %i root tbf rate " ENVIRON["RATE"] " burst 32kb latency 400ms || true"
      done = 1
    }
    { print }
  ' "$CONF" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$CONF"
  if ip link show "$IF" >/dev/null 2>&1; then
    if [ "$rate" = off ]; then tc qdisc del dev "$IF" root 2>/dev/null || true
    else tc qdisc replace dev "$IF" root tbf rate "$rate" burst 32kb latency 400ms; fi
  fi
  if [ "$rate" = off ]; then echo "不限速了"; else echo "限速改成 $rate 了，已经生效"; fi
}

# 通道里的人只能和公司服务器通，人和人之间不通。
# 默认是通道里的互相都通；给很多人发了钥匙以后，其中一台电脑就能去碰另一台开着通道的电脑，用这条命令关掉。
cmd_only() {
  need_root; need_init
  local addr="${1:-}" esc tmp
  [ -n "$addr" ] || die "要写公司服务器在通道里的地址：$0 only $NET.3，或者 $0 only off"
  if [ "$addr" != off ]; then
    case "$addr" in $NET.[0-9]|$NET.[0-9][0-9]|$NET.[0-9][0-9][0-9]) ;; *) die "地址要写成 $NET.3 这样（通道里的地址）" ;; esac
    esc="${addr//./\\.}"
    grep -qE "^AllowedIPs = $esc/32\$" "$CONF" || die "通道里没有 $addr 这个地址（先用 $0 list 看公司服务器是哪一个）"
  fi
  tmp="$(mktemp "$DIR/.wg0.XXXXXX")"
  # 先把原来的那两行去掉；要开的话，PostUp 写在放行、拦截那两条后面（它插到最前面），PostDown 写在第一条 PostDown 前面
  ONLY="$addr" awk '
    /wg-relay-only/ { next }
    /^PostDown/ && !down && ENVIRON["ONLY"] != "off" {
      print "PostDown = iptables -D FORWARD -i %i -o %i ! -s " ENVIRON["ONLY"] " ! -d " ENVIRON["ONLY"] " -m comment --comment wg-relay-only -j DROP"
      down = 1
    }
    { print }
    /^PostUp = iptables -I FORWARD 2 / && ENVIRON["ONLY"] != "off" {
      print "PostUp = iptables -I FORWARD 1 -i %i -o %i ! -s " ENVIRON["ONLY"] " ! -d " ENVIRON["ONLY"] " -m comment --comment wg-relay-only -j DROP"
    }
  ' "$CONF" > "$tmp"
  if [ "$addr" != off ] && [ "$(grep -c 'wg-relay-only' "$tmp")" != 2 ]; then
    rm -f "$tmp"
    die "配置文件和预想的不一样，没有改动任何东西"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$CONF"
  only_off
  if [ "$addr" = off ]; then echo "放开了：通道里的人又能互相通了"; return 0; fi
  if ip link show "$IF" >/dev/null 2>&1; then
    iptables -I FORWARD 1 -i "$IF" -o "$IF" ! -s "$addr" ! -d "$addr" -m comment --comment wg-relay-only -j DROP
  fi
  echo "好了：通道里的人现在只能和 $addr 通，人和人之间不通。已经生效，重启后也在。"
}

cmd_remove() {
  need_root; need_init
  systemctl disable --now "wg-quick@$IF" >/dev/null 2>&1 || true
  ip link del "$IF" 2>/dev/null || true
  rules_off
  fw_off
  local keep
  keep="/root/wg-relay-$(date +%Y%m%d-%H%M%S).tar.gz"
  tar -czf "$keep" -C "$DIR" "$IF.conf" relay 2>/dev/null && chmod 600 "$keep" || keep=""
  rm -rf "$CONF" "$STATE"
  echo "撤掉了：通道关了，防火墙规则删了，转发开关改回了原来的值。"
  if [ -n "$keep" ]; then echo "密钥和配置打包留了一份：$keep（确认不用了就删掉）。"; fi
  echo "wg、wg-quick 这两个命令没卸（不占资源）。云控制台安全组里放行的 UDP $PORT 记得也关掉。"
}

case "${1:-}" in
  check) cmd_check ;;
  init) shift; cmd_init "$@" ;;
  add) shift; cmd_add "$@" ;;
  del) shift; cmd_del "$@" ;;
  list) cmd_list ;;
  remove) cmd_remove ;;
  rate) shift; cmd_rate "$@" ;;
  only) shift; cmd_only "$@" ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
