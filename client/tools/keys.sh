#!/usr/bin/env bash
# 在这台 Mac 上处理从云服务器拿回来的钥匙包（rtqen-keys.p7，加密的，只有这台 Mac 解得开）。
#
#   tools/keys.sh command                    打印要在云服务器上运行的那段命令（生成门铃钥匙和备用钥匙，加密打成 rtqen-keys.p7）
#   tools/keys.sh unpack <rtqen-keys.p7 在哪>   把拿回来的钥匙包解开
#
# 解开以后分成两份，都放在 ~/.rtqen-build/（不在代码仓库里），屏幕上不显示任何钥匙：
#   doors/*.conf               门铃钥匙：build.sh 打包时编进客户端
#   rtqen-keys-import.json     备用钥匙和门铃钥匙的通道地址：在公司系统的后台「系统设置 → 备份与远程接入 → 导入钥匙文件」里选它
# 导入成功以后 rtqen-keys-import.json 就可以删掉（里面是没发出去的钥匙，别发给任何人）。
set -euo pipefail
HOME_DIR="$HOME/.rtqen-build"
KEY="$HOME_DIR/export-key.pem"

case "${1:-}" in
  command)
    # 加密用的一对钥匙：公开的那一半写在命令里带到云服务器上，私下的那一半只留在这台 Mac
    umask 077
    mkdir -p "$HOME_DIR"
    [ -f "$KEY" ] || openssl req -x509 -newkey rsa:3072 -nodes -keyout "$KEY" -out "$HOME_DIR/export-cert.pem" -days 3650 -subj "/CN=rtqen-key-export" 2>/dev/null
    DOORS="${DOORS:-5}"; POOL="${POOL:-100}"
    echo "# 在云服务器上（root）整段粘贴运行。屏幕上不会显示钥匙；做出来的 /root/rtqen-keys.p7 是加密的，只有这台 Mac 解得开。"
    echo "# 已经有的名字会跳过，所以以后要再加一批：POOL=200 $0 command（把总数写大），再运行一遍。"
    echo 'R=/root; C=/etc/wireguard/relay/clients'
    echo "cat > \$R/rtqen-pub.pem <<'EOF'"
    cat "$HOME_DIR/export-cert.pem"
    echo 'EOF'
    echo "for n in \$(seq 1 $DOORS | sed 's/^/rtqen-door-/') \$(seq -w 1 $POOL | sed 's/^/rtqen-pool-/'); do [ -f \"\$C/\$n.conf\" ] || \"\$R/wg-relay.sh\" add \"\$n\" >/dev/null || break; done"
    echo 'N=$(ls "$C" | grep -c "^rtqen-")'
    echo 'tar czf - -C "$C" $(ls "$C" | grep "^rtqen-") | openssl smime -encrypt -aes256 -binary -outform DER -out "$R/rtqen-keys.p7" "$R/rtqen-pub.pem" && echo "做好了：$N 把钥匙，加密包 $R/rtqen-keys.p7，大小 $(wc -c < "$R/rtqen-keys.p7") 字节"'
    ;;
  unpack)
    PKG="${2:-}"
    [ -n "$PKG" ] && [ -f "$PKG" ] || { echo "没找到钥匙包。用法：$0 unpack <rtqen-keys.p7 在哪>" >&2; exit 1; }
    [ -f "$KEY" ] || { echo "这台 Mac 上没有解包用的私钥（$KEY）。钥匙包只能在生成那段命令的 Mac 上解开。" >&2; exit 1; }
    umask 077
    ALL="$HOME_DIR/all"
    rm -rf "$ALL"; mkdir -p "$ALL" "$HOME_DIR/doors"
    if ! openssl smime -decrypt -binary -inform DER -in "$PKG" -inkey "$KEY" 2>/dev/null | tar xzf - -C "$ALL" 2>/dev/null; then
      rm -rf "$ALL"
      echo "解不开：这个文件不是那份钥匙包，或者传的时候坏了（大小应该是一万字节左右）。" >&2; exit 1
    fi
    rm -f "$HOME_DIR/doors/"*.conf
    mv "$ALL"/rtqen-door-*.conf "$HOME_DIR/doors/" 2>/dev/null || true
    python3 - "$ALL" "$HOME_DIR/doors" "$HOME_DIR/rtqen-keys-import.json" <<'PY'
import glob, json, os, re, sys
pool_dir, door_dir, out = sys.argv[1:4]
def read(path):
    text = open(path, encoding='utf-8').read()
    lines = [l.strip() for l in text.splitlines() if l.strip() and not l.strip().startswith('#')]
    m = re.search(r'^Address\s*=\s*([0-9.]+)', '\n'.join(lines), re.M)
    if not m:
        sys.exit('有一份配置里没有地址：' + os.path.basename(path))
    return os.path.basename(path)[:-5], m.group(1), '\n'.join(lines) + '\n'
doors, keys = [], []
for p in sorted(glob.glob(os.path.join(door_dir, '*.conf'))):
    name, addr, _ = read(p)
    doors.append({'name': name, 'address': addr})
for p in sorted(glob.glob(os.path.join(pool_dir, '*.conf'))):
    name, addr, conf = read(p)
    keys.append({'name': name, 'address': addr, 'conf': conf})
json.dump({'doors': doors, 'keys': keys}, open(out, 'w', encoding='utf-8'), ensure_ascii=False)
os.chmod(out, 0o600)
print('门铃钥匙 %d 把，通道地址 %s' % (len(doors), '、'.join(d['address'] for d in doors)))
print('备用钥匙 %d 把，通道地址 %s – %s' % (len(keys), keys[0]['address'] if keys else '', keys[-1]['address'] if keys else ''))
PY
    rm -rf "$ALL"
    echo "门铃钥匙放在：$HOME_DIR/doors/（下次运行 build.sh 就会编进客户端）"
    echo "要导入后台的文件：$HOME_DIR/rtqen-keys-import.json"
    ;;
  *)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
