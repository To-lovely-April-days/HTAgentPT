#!/usr/bin/env bash
# 在 Mac 上打包 RTQEN 桌面客户端：macOS 版（Apple 芯片和 Intel 通用）和 Windows 版（64 位）。
#
#   ./build.sh            两个都打
#   ./build.sh mac        只打 macOS 版
#   ./build.sh windows    只打 Windows 版
#
# 要有 Go（装在 ~/.local/go 或者已经在 PATH 里）和 Xcode 命令行工具。打出来的东西在 dist/ 里，不进代码仓库。
# 门铃钥匙（让没登录过的电脑能够着公司服务器的登录入口）不在仓库里：放在 ~/.rtqen-build/doors/*.conf，
# 打包时编进程序；没有这个目录就打一个不带门铃钥匙的版本（只能用钥匙激活，开发时用）。
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/go/bin:$PATH"
command -v go >/dev/null || { echo "没找到 go：先装 Go，见 README.md" >&2; exit 1; }

WHAT="${1:-all}"
VERSION="${VERSION:-$(date +%Y.%-m.%-d)}"
NAME=RTQEN
BUNDLE_ID=com.rtqen.client
OUT=dist
TMP="$OUT/.tmp"
rm -rf "$OUT"
mkdir -p "$TMP"

# ---- 门铃钥匙：几份配置去掉说明行，连起来做成一行字编进程序 ----
DOORS=""
if ls "$HOME/.rtqen-build/doors/"*.conf >/dev/null 2>&1; then
  DOORS="$(for f in "$HOME/.rtqen-build/doors/"*.conf; do grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' "$f"; echo '---'; done | base64 | tr -d '\n')"
  echo "带门铃钥匙：$(ls "$HOME/.rtqen-build/doors/"*.conf | wc -l | tr -d ' ') 把"
else
  echo "没有门铃钥匙（~/.rtqen-build/doors/ 是空的）：打出来的版本只能用钥匙激活"
fi
LDFLAGS="-s -w -X main.version=$VERSION -X main.doors=$DOORS"

# ---- 用到的开源组件的许可，收进软件里（「关于」窗口里能看到）----
licenses() {
  local out=internal/local/ui/licenses.txt
  {
    echo "RTQEN 桌面客户端用到的开源组件"
    echo "下面每个组件的版权声明和许可原文照登。"
    echo
    echo "======== Go 语言和它的标准库 ========"
    cat "$(go env GOROOT)/LICENSE"
    {
      GOOS=darwin CGO_ENABLED=1 go list -deps -f '{{with .Module}}{{.Path}} {{.Version}} {{.Dir}}{{end}}' ./cmd/rtqen
      GOOS=windows CGO_ENABLED=0 go list -deps -f '{{with .Module}}{{.Path}} {{.Version}} {{.Dir}}{{end}}' ./cmd/rtqen
    } | sort -u | while read -r path ver dir; do
      [ "$path" = "rtqen/client" ] && continue
      echo
      echo "======== $path $ver ========"
      local found=0
      for f in "$dir"/LICENSE "$dir"/LICENSE.txt "$dir"/LICENSE.md "$dir"/COPYING; do
        if [ -f "$f" ]; then cat "$f"; found=1; break; fi
      done
      [ "$found" = 1 ] || { echo "没找到 $path 的许可文件" >&2; exit 1; }
      # go-webview2 里带着微软的 WebView2 加载器，它有自己的许可
      if [ -f "$dir/webviewloader/sdk/LICENSE.txt" ]; then
        echo
        echo "======== Microsoft WebView2 SDK（随 $path 带的加载器）========"
        cat "$dir/webviewloader/sdk/LICENSE.txt"
      fi
    done
  } > "$out.new"
  mv "$out.new" "$out"
}
licenses

# ---- 图标：从一张方图裁出各个尺寸 ----
go run ./tools/mkicon assets/icon-source.png "$TMP/icons" >/dev/null

build_mac() {
  echo "== macOS 版"
  export MACOSX_DEPLOYMENT_TARGET=13.0
  local arch
  for arch in arm64 amd64; do
    CGO_ENABLED=1 GOOS=darwin GOARCH=$arch CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0" \
      go build -trimpath -ldflags "$LDFLAGS" -o "$TMP/rtqen-$arch" ./cmd/rtqen
  done
  local app="$OUT/$NAME.app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  lipo -create -output "$app/Contents/MacOS/$NAME" "$TMP/rtqen-arm64" "$TMP/rtqen-amd64"

  local set="$TMP/AppIcon.iconset" n
  mkdir -p "$set"
  for n in 16 32 128 256 512; do
    cp "$TMP/icons/mac-$n.png" "$set/icon_${n}x${n}.png"
    cp "$TMP/icons/mac-$((n * 2)).png" "$set/icon_${n}x${n}@2x.png" 2>/dev/null || sips -z $((n * 2)) $((n * 2)) "$TMP/icons/mac-1024.png" --out "$set/icon_${n}x${n}@2x.png" >/dev/null
  done
  iconutil -c icns -o "$app/Contents/Resources/AppIcon.icns" "$set"

  cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict>
</plist>
EOF
  # 没有苹果的开发者签名，只做本机签名（Apple 芯片上不签名的程序根本不让运行）
  codesign --force --sign - "$app" >/dev/null 2>&1
  ditto -c -k --keepParent "$app" "$OUT/$NAME-mac-$VERSION.zip"
  echo "   $app"
  echo "   $OUT/$NAME-mac-$VERSION.zip（发给别人用这个）"
}

build_windows() {
  echo "== Windows 版"
  # 图标、版本信息、「按屏幕缩放比例画」的声明做成资源，和程序编在一起
  local v4
  v4="$(echo "$VERSION" | awk -F. '{printf "%d.%d.%d.0", $1, $2, $3}')"
  mkdir -p "$TMP/winres"
  cp "$TMP/icons"/icon-{16,32,48,64,256}.png "$TMP/winres/"
  sed -e "s/@VERSION4@/$v4/g" -e "s/@VERSION@/$VERSION/g" assets/winres.json > "$TMP/winres/winres.json"
  (cd "$TMP/winres" && go run github.com/tc-hib/go-winres@v0.3.3 make --in winres.json --arch amd64 --out rsrc)
  cp "$TMP/winres/rsrc_windows_amd64.syso" cmd/rtqen/rsrc_windows_amd64.syso
  CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "$LDFLAGS -H windowsgui" -o "$OUT/$NAME.exe" ./cmd/rtqen
  rm -f cmd/rtqen/rsrc_windows_amd64.syso
  echo "   $OUT/$NAME.exe"
}

case "$WHAT" in
  mac) build_mac ;;
  windows) build_windows ;;
  all) build_mac; build_windows ;;
  *) echo "用法：$0 [mac|windows]" >&2; exit 1 ;;
esac
rm -rf "$TMP"
echo "打好了，版本 $VERSION"
