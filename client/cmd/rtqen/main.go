// RTQEN 桌面客户端：在外面用公司系统。
// 软件自己里面开一条通道连到中转，再在本机开一个只有自己能进的入口，把窗口里的请求经通道转给公司服务器。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"rtqen/client/internal/filesync"
	"rtqen/client/internal/lan"
	"rtqen/client/internal/local"
	"rtqen/client/internal/shell"
	"rtqen/client/internal/store"
	"rtqen/client/internal/tunnel"
	"rtqen/client/internal/wgconf"
)

const (
	appTitle = "RTQEN"
	// 本机入口的端口。固定的：网页把登录状态按「地址 + 端口」存，变了就要重新登录
	basePort = 47615
	// 公司服务器在通道里的地址（不是公网地址，通道外面连不到）
	defaultTarget = "10.8.0.3:8080"
)

// version 打包时写进来（build.sh）。
var version = "dev"

// doors 是门铃钥匙：几份配置做成的一行字，打包时写进来（不在代码仓库里）。空的就是这个版本不能用账号登录换钥匙。
var doors = ""

// saved 是存在这台电脑上的钥匙。
type saved struct {
	Conf   string `json:"conf"`
	Target string `json:"target,omitempty"`
}

type app struct {
	mgr  *tunnel.Manager
	srv  *local.Server
	cfg  store.Config
	auth   authBox
	sync   *filesync.Engine
	direct *lan.Direct

	revoking atomic.Bool
	noticeMu sync.Mutex
	notice   string // 登录页上要说的话（钥匙被收回之类），登录成功后清掉
}

func (a *app) setNotice(text string) {
	a.noticeMu.Lock()
	a.notice = text
	a.noticeMu.Unlock()
}

func (a *app) getNotice() string {
	a.noticeMu.Lock()
	defer a.noticeMu.Unlock()
	return a.notice
}

func openLog() {
	path := filepath.Join(store.Dir(), "rtqen.log")
	if st, err := os.Stat(path); err == nil && st.Size() > 1<<20 {
		os.Rename(path, path+".old")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	if os.Getenv("RTQEN_DEBUG") != "" {
		log.SetOutput(io.MultiWriter(f, os.Stderr))
	} else {
		log.SetOutput(f)
	}
}

func target(text string) netip.AddrPort {
	if v := os.Getenv("RTQEN_TARGET"); v != "" {
		text = v
	}
	if ap, err := netip.ParseAddrPort(text); err == nil {
		return ap
	}
	return netip.MustParseAddrPort(defaultTarget)
}

// alreadyRunning 看这个软件是不是已经开着了。
func alreadyRunning(port int) bool {
	c := http.Client{Timeout: 800 * time.Millisecond}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/__rtqen/ping", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 16))
	return string(b) == "rtqen"
}

// use 开始用一把钥匙。
func (a *app) use(s saved) error {
	conf, err := wgconf.Parse(s.Conf)
	if err != nil {
		return err
	}
	a.mgr.Use(conf, target(s.Target))
	if a.srv != nil {
		a.srv.DropIdle()
	}
	return nil
}

// activate 用户贴了一把钥匙进来。
func (a *app) activate(code string) error {
	_, clean, err := wgconf.ParseAny(code)
	if err != nil {
		return err
	}
	s := saved{Conf: clean}
	raw, _ := json.Marshal(s)
	if err := store.SaveSecret(raw); err != nil {
		return err
	}
	log.Printf("钥匙存好了")
	a.setNotice("")
	return a.use(s)
}

func (a *app) forget() error {
	store.DeleteSecret()
	a.auth.seen("", "")
	a.mgr.Use(nil, netip.AddrPort{})
	a.srv.DropIdle()
	log.Printf("退出了这台电脑的登录")
	// 网页那边的登录状态也清掉，主窗口回到登录页
	shell.Eval(`try{localStorage.removeItem("ht.token")}catch(e){};location.replace("/")`)
	return nil
}

// banner 是通着的时候突然断了，页面顶上出的那一条；连上以后拿掉。软件自己的页面（等待、登录）上不出。
func banner(text string) string {
	t, _ := json.Marshal(text)
	return `(function(t){var d=document,id="__rtqen_bar",e=d.getElementById(id);` +
		`if(!t||d.documentElement.hasAttribute("data-rtqen")){if(e)e.remove();return}` +
		`if(!e){e=d.createElement("div");e.id=id;e.style.cssText="position:fixed;z-index:2147483647;top:0;left:0;right:0;padding:6px 12px;background:#8a5a00;color:#fff;font:13px/1.5 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;text-align:center";d.documentElement.appendChild(e)}` +
		`e.textContent=t})(` + string(t) + `)`
}

func (a *app) onChange(st tunnel.Status) {
	title, _ := local.Text(st)
	log.Printf("连接状态：%s（%s）", st.Phase, title)
	shell.SetTitle(appTitle + " · " + title)
	switch st.Phase {
	case tunnel.OK, tunnel.NeedKey, tunnel.Connecting:
		shell.Eval(banner(""))
	default:
		shell.Eval(banner("和公司的连接断了：" + title))
	}
}

func main() {
	openLog()
	tunnel.Logf = log.Printf
	cfg := store.LoadConfig()

	port := basePort
	if v, err := strconv.Atoi(os.Getenv("RTQEN_PORT")); err == nil && v > 0 {
		port = v
	}
	if alreadyRunning(port) {
		if !shell.ActivateExisting() {
			shell.Alert(appTitle+" 已经开着了", "到程序坞（Windows 是任务栏）里找它的窗口。")
		}
		return
	}

	a := &app{mgr: tunnel.NewManager(), cfg: cfg}
	a.mgr.OnChange = a.onChange
	a.sync = a.newSync()
	srv, err := local.Listen(a.mgr, local.Hooks{
		Activate:  a.activate,
		Forget:    a.forget,
		Version:   version,
		Enroll:    a.enroll,
		CanEnroll: func() bool { return len(parseDoors(doors)) > 0 },
		Revoked:   func() { go a.revoked() },
		Notice:    a.getNotice,
		SeenAuth:  a.auth.seen,
		Sync:      a.syncHTTP,
		Pc:        a.pcHTTP,
	}, cfg.Secret, port)
	if err != nil {
		shell.Alert(appTitle+" 打不开", "本机的端口被占了："+err.Error())
		return
	}
	a.srv = srv
	srv.Logf = log.Printf
	log.Printf("启动：版本 %s，本机入口 %s", version, srv.Origin())

	// 开发时可以直接指定一份配置文件，不走钥匙串
	if path := os.Getenv("RTQEN_DEV_CONF"); path != "" {
		raw, err := os.ReadFile(path)
		if err == nil {
			err = a.use(saved{Conf: string(raw)})
		}
		if err != nil {
			log.Printf("RTQEN_DEV_CONF：%v", err)
		}
	} else if raw, err := store.LoadSecret(); err == nil {
		var s saved
		if json.Unmarshal(raw, &s) != nil || a.use(s) != nil {
			log.Printf("存的钥匙读不出来，当作没有")
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	go a.mgr.Run(ctx)
	go a.sync.Run(ctx)
	go func() {
		if err := srv.Serve(); err != nil {
			log.Printf("本机入口停了：%v", err)
		}
	}()

	// 开发时可以不开窗口（自动测试用，免得在屏幕上弹窗口）：只把本机入口和同步开着
	if os.Getenv("RTQEN_HEADLESS") != "" {
		log.Printf("不开窗口")
		select {}
	}
	shell.Run(shell.Options{
		Title:   appTitle,
		URL:     srv.StartURL(),
		Origin:  srv.Origin(),
		DataDir: filepath.Join(store.Dir(), "webview"),
		Debug:   os.Getenv("RTQEN_DEBUG") != "",
		OnMenu: func(id string) {
			switch id {
			case "retry":
				a.mgr.Reconnect()
			case "forget":
				a.forget()
			case "sync":
				// 同步的设置在网页的资料夹里（左边栏「本地同步」，右边整块切过去）：叫页面自己切过去。
				// 页面还是老版本（公司服务器没更新）、或者现在显示的不是公司系统（还在登录页、报错页）时，没有那个记号，照旧弹自带的小窗口。
				shell.Eval(`if (window.__rtqenSyncInPage) window.dispatchEvent(new Event("rtqen-open-sync")); else window.open("/__rtqen/ui/sync.html","rtqen_sync","width=560,height=720")`)
			case "guide":
				// 使用教程是公司系统网页里的（和右上角的 ? 是同一个）：叫页面自己打开。
				// 页面上有教程可看时会留一个记号；没有（还在登录页、报错页，账号用不了资料夹，或者公司服务器的网页还没更新）就说一句，不让这一下点了没反应。
				shell.Eval(`if (window.__rtqenGuideInPage) window.dispatchEvent(new Event("rtqen-open-guide")); else alert("这里打不开使用教程。\n\n使用教程讲的是资料夹怎么用，登录进公司系统、账号能用资料夹时才有。")`)
			case "about":
				shell.Eval(`window.open("/__rtqen/ui/about.html","rtqen_about","width=460,height=560")`)
			}
		},
	})
	cancel()
	log.Printf("退出")
}
