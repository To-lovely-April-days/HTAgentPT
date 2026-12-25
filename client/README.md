# RTQEN 桌面客户端

给同事在公司外面用公司系统的小软件，Windows 和 macOS 都有。双击打开，第一次用公司系统的账号和口令登录，以后打开直接就是公司系统。不用装 WireGuard，不用管理员权限，不改电脑的网络设置。

怎么准备钥匙、怎么部署、怎么发给同事，见 [deploy/ubuntu24-workstation.md](../deploy/ubuntu24-workstation.md) 第 19.7 节。这里说的是代码怎么回事、怎么打包。

## 它是怎么连进公司的

```
窗口（系统自带的网页控件）
   │  http://127.0.0.1:47615   只有这个窗口进得来的本机入口
   ▼
软件里面的通道（wireguard-go，整条通道都在软件自己里面）
   │  UDP，加密
   ▼
云服务器（中转）──▶ 公司服务器 10.8.0.3:8080
```

- **通道在软件里面**：用 wireguard-go 的 netstack 方式，通道和它上面的网络连接都在本进程里。不装驱动，不建虚拟网卡，电脑上别的软件看不到也用不了这条通道。
- **本机入口**：`127.0.0.1` 的固定端口（47615，被占了往后试 4 个）。端口要固定，因为网页把登录状态按「地址 + 端口」存，变了就得重新登录。进这个入口要带一个暗号（cookie），只有本软件的窗口有，本机上别的程序和浏览器进不来。
- **钥匙存在哪**：Windows 用系统的 DPAPI 加密后存成文件（`%AppData%\RTQEN\key.bin`）；macOS 存在登录钥匙串里。
- **登录换钥匙**：软件里编着几把「门铃钥匙」（人人相同）。没有自己钥匙的电脑先用门铃钥匙连上去，它在公司服务器那头只够得着 `/api/remote/enroll` 这一个入口；账号口令对了，公司服务器发一把只属于这个人这台电脑的钥匙。
- **连接状态**：窗口标题上一直写着。通着的时候断了，页面顶上出一条提示，软件自己重连，连上后提示消失。分得清两种断法：中转没回应，还是中转通着但公司服务器没回应。钥匙被管理员收回时，回到登录页并写明原因。

## 目录

| 目录 | 是什么 |
|---|---|
| `cmd/rtqen` | 主程序：把下面几块接起来；登录换钥匙 |
| `internal/tunnel` | 通道：开、探测通不通、断了重开 |
| `internal/local` | 本机入口：转发请求；软件自己的几个页面在 `ui/` |
| `internal/shell` | 窗口：macOS（WKWebView，Objective-C）、Windows（WebView2） |
| `internal/store` | 存钥匙和设置 |
| `internal/wgconf` | 读钥匙的配置（就是标准的 WireGuard 配置） |
| `cmd/fakerelay` | 开发时用的假「中转 + 公司服务器」，没有真钥匙也能测 |
| `tools/keys.sh` | 处理钥匙包（生成云服务器上要跑的命令、解包） |
| `tools/mkicon` | 把图标原图裁成各个尺寸 |

## 打包

要在 Mac 上打（Windows 版也是在 Mac 上打出来的）。需要：

- Go 1.27 以上。没有就从 https://go.dev/dl/ 下载 macOS 的压缩包，解压到 `~/.local/`（得到 `~/.local/go`），不用管理员密码。
- Xcode 命令行工具（`xcode-select --install`）。

```bash
./build.sh
```

打出来的在 `dist/`（不进代码仓库）：`RTQEN.exe` 给 Windows，`RTQEN-mac-版本.zip` 给 Mac（Apple 芯片和 Intel 通用）。

门铃钥匙不在仓库里，放在 `~/.rtqen-build/doors/`，打包时编进程序。没有这个目录也能打，打出来的版本只能用「管理员给了我一把钥匙」那条路激活。

## 本机怎么测

```bash
go run ./cmd/fakerelay /tmp/rtqen-dev.conf
```

```bash
RTQEN_DEV_CONF=/tmp/rtqen-dev.conf RTQEN_DEBUG=1 dist/RTQEN.app/Contents/MacOS/RTQEN
```

窗口里会出现一个测试页，上面有下载、上传、提示框、新窗口、流式输出这些按钮。把假中转进程暂停（`kill -STOP`）再恢复（`kill -CONT`）可以看断线和重连。

## 日志

出问题时看这个文件（里面没有钥匙和口令）：

- Windows：`%AppData%\RTQEN\rtqen.log`
- macOS：`~/Library/Application Support/RTQEN/rtqen.log`

## 没签名

软件没有买代码签名证书，第一次打开系统会拦一下：

- Windows：弹「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」。
- macOS：弹「无法打开」，到「系统设置 → 隐私与安全性」最下面点「仍要打开」。

要去掉这两个提示，得分别买 Windows 的代码签名证书和苹果的开发者账号。

## 用到的开源组件

都可以商用和再分发，许可原文打包时收进软件里（「关于」窗口里能看到，文件是 `internal/local/ui/licenses.txt`）。

| 组件 | 许可 | 用来做什么 |
|---|---|---|
| wireguard-go | MIT | 通道 |
| gVisor | Apache-2.0 | 通道上的网络连接（netstack） |
| go-webview2（里面带微软的 WebView2 加载器，BSD-3-Clause） | MIT | Windows 的窗口 |
| go-winloader | ISC | go-webview2 用的 |
| golang.org/x/crypto、net、sys、time | BSD-3-Clause | |
| google/btree | Apache-2.0 | gVisor 用的 |
| golang.zx2c4.com/wintun（只是接口代码，驱动文件不带、不加载） | MIT | wireguard-go 在 Windows 上会编进来 |

「WireGuard」是 Jason A. Donenfeld 的注册商标，软件的名字和图标里不用这个词。
