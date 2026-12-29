// Package local 是只有本机能访问的那个入口：窗口里的页面都从这里走，再经通道转给公司服务器。
// 通道没连上时，这里自己出一页说明（正在连、连不上、要登录）。
package local

import (
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"rtqen/client/internal/tunnel"
)

//go:embed ui
var uiFS embed.FS

const (
	prefix     = "/__rtqen/"
	cookieName = "rtqen_k"
)

// Hooks 是页面上的按钮要软件做的事。
type Hooks struct {
	// Activate 用贴进来的钥匙激活。出错时返回给用户看的话。
	Activate func(code string) error
	// Enroll 用账号密码登录、换一把这台电脑自己的钥匙。返回要交给网页的登录结果（原样的 JSON）。
	Enroll func(ctx context.Context, username, password, terminalID string) (json.RawMessage, error)
	// CanEnroll 这个软件里带没带门铃钥匙（没带就只能用钥匙激活）。
	CanEnroll func() bool
	// Forget 把这台电脑上的钥匙删掉。
	Forget func() error
	// Version 软件的版本号。
	Version string
	// Revoked 公司服务器说这台电脑的钥匙被收回了。
	Revoked func()
	// Notice 登录页上要说的话（没有就是空的）。
	Notice func() string
	// SeenAuth 页面发给公司服务器的请求里带着的登录状态（同步文件要用同一个，不然会把页面顶下线）。
	// 每个请求都会叫一次，要快。退出登录时两个都是空的。
	SeenAuth func(token, terminal string)
	// Sync 本地同步的那几个地址（/__rtqen/sync/ 后面的部分）。
	Sync func(w http.ResponseWriter, r *http.Request, name string)
	// Pc 电脑助手的那几个地址（/__rtqen/pc/ 后面的部分）：收成小窗口、截屏、动鼠标、敲键盘。
	Pc func(w http.ResponseWriter, r *http.Request, name string)
}

// Server 是本机入口。
type Server struct {
	mgr    *tunnel.Manager
	hooks  Hooks
	secret string
	ln     net.Listener
	proxy  *httputil.ReverseProxy
	tr     *http.Transport
	ui     http.Handler
	Logf   func(format string, args ...any)
}

// Text 是每种状态显示给用户的字：标题一句，下面的说明。
func Text(st tunnel.Status) (title, detail string) {
	switch st.Phase {
	case tunnel.NeedKey:
		return "还没登录", ""
	case tunnel.Connecting:
		return "正在连接…", ""
	case tunnel.OK:
		return "已连接", ""
	case tunnel.Retrying:
		return "连接断开，正在重连…", ""
	case tunnel.ServerDown:
		// 标题不说「已连上中转、公司服务器没有回应」：这个状态只是「收得到中转的包，但发给公司服务器的请求没回音」，
		// 这台电脑发出去的包半路丢了也是这个样子（2026-12-28 在一台 Windows 上就是），原来的说法把责任安到了公司服务器头上。
		return "中转有回应，但请求没有回音",
			// 不提「使用资格被停了」：钥匙被管理员收回时公司服务器会明说，软件直接回登录页并写明原因，不会停在这一页。
			// 这一页实际见到的两种情况：公司那头真的没回应；或者这台电脑的网络只通一个方向（收得到中转的包，发出去的丢了）。
			"可能是公司那边断网或服务器关机，也可能是这台电脑现在的网络不稳、发出去的数据到不了中转。先换个网络试试（比如手机热点）；别的同事也进不去的话请联系管理员。软件每隔几秒会自动再试。"
	default:
		return "连不上中转服务器",
			"可能是现在的网络挡住了通道，或者这台电脑的使用资格被停了。先换个网络试试（比如手机热点）；还是不行请联系管理员。软件会自动再试，最长两分钟一次。"
	}
}

// Listen 在 127.0.0.1 的固定端口上开入口；端口被占了就往后试几个。
// 端口要固定：网页把登录状态按「地址 + 端口」存，端口一变就要重新登录。
func Listen(mgr *tunnel.Manager, hooks Hooks, secret string, port int) (*Server, error) {
	var ln net.Listener
	var err error
	for i := 0; i < 5; i++ {
		ln, err = net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port+i))
		if err == nil {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	sub, _ := fs.Sub(uiFS, "ui")
	s := &Server{mgr: mgr, hooks: hooks, secret: secret, ln: ln, ui: http.FileServerFS(sub), Logf: func(string, ...any) {}}
	s.tr = &http.Transport{
		DialContext:         mgr.Dial,
		MaxIdleConns:        16,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     60 * time.Second,
		DisableCompression:  true, // 压不压由页面和公司服务器自己商量，这里原样转
	}
	s.proxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = mgr.Target().String()
			pr.Out.Host = pr.In.Host // 公司服务器要是回一个跳转，地址还是本机这个入口
			stripCookie(pr.Out)
			if hooks.SeenAuth != nil {
				if t, ok := strings.CutPrefix(pr.In.Header.Get("Authorization"), "Bearer "); ok && t != "" && pr.In.URL.Path != "/api/auth/logout" {
					hooks.SeenAuth(t, pr.In.Header.Get("X-Terminal-Id"))
				}
			}
		},
		Transport:     s.tr,
		FlushInterval: -1, // 问答是一个字一个字出来的，收到就马上转给页面
		ModifyResponse: func(resp *http.Response) error {
			mgr.ReportOK()
			if resp.StatusCode == http.StatusForbidden && resp.Header.Get("X-Rtqen-Key") == "revoked" && hooks.Revoked != nil {
				hooks.Revoked()
			}
			if hooks.SeenAuth != nil && resp.Request != nil && resp.Request.URL.Path == "/api/auth/logout" {
				hooks.SeenAuth("", "")
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() == nil && !errors.Is(err, context.Canceled) {
				s.Logf("转发没成：%s %s：%v", r.Method, r.URL.Path, err)
			}
			s.down(w, r, http.StatusBadGateway)
		},
	}
	return s, nil
}

// Port 实际用的端口。
func (s *Server) Port() int { return s.ln.Addr().(*net.TCPAddr).Port }

// Origin 入口的地址，如 http://127.0.0.1:47615。
func (s *Server) Origin() string { return fmt.Sprintf("http://127.0.0.1:%d", s.Port()) }

// StartURL 窗口第一次要打开的地址：带着暗号进来，换成 cookie 后跳到首页。
func (s *Server) StartURL() string {
	return s.Origin() + prefix + "start?k=" + url.QueryEscape(s.secret)
}

// DropIdle 通道换了以后，把还留着的旧连接丢掉。
func (s *Server) DropIdle() { s.tr.CloseIdleConnections() }

// Serve 开始接请求，一直到出错。
func (s *Server) Serve() error {
	srv := &http.Server{Handler: s, ReadHeaderTimeout: 15 * time.Second}
	return srv.Serve(s.ln)
}

func stripCookie(r *http.Request) {
	cookies := r.Cookies()
	r.Header.Del("Cookie")
	for _, c := range cookies {
		if c.Name != cookieName {
			r.AddCookie(c)
		}
	}
}

func (s *Server) authed(r *http.Request) bool {
	c, err := r.Cookie(cookieName)
	return err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(s.secret)) == 1
}

func isNavigation(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if m := r.Header.Get("Sec-Fetch-Mode"); m != "" {
		return m == "navigate"
	}
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// 只认本机这个地址：别的网页骗浏览器用另一个名字连进来的不理
	host := r.Host
	if h, _, err := net.SplitHostPort(r.Host); err == nil {
		host = h
	}
	if host != "127.0.0.1" && host != "localhost" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if r.URL.Path == prefix+"ping" {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "rtqen")
		return
	}
	if r.URL.Path == prefix+"start" {
		if subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("k")), []byte(s.secret)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: cookieName, Value: s.secret, Path: "/", HttpOnly: true,
			SameSite: http.SameSiteStrictMode, MaxAge: 10 * 365 * 24 * 3600})
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	// 只有这个软件的窗口带着暗号；本机上别的程序、别的浏览器进不来
	if !s.authed(r) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, "请在 RTQEN 软件里打开。")
		return
	}
	if strings.HasPrefix(r.URL.Path, prefix) {
		s.own(w, r)
		return
	}
	if s.mgr.Status().Phase == tunnel.OK {
		s.proxy.ServeHTTP(w, r)
		return
	}
	s.down(w, r, http.StatusServiceUnavailable)
}

// down 通道不通时怎么回：打开页面的给一页说明；页面里的请求给一个它看得懂的错。
func (s *Server) down(w http.ResponseWriter, r *http.Request, code int) {
	w.Header().Set("Cache-Control", "no-store")
	if isNavigation(r) {
		page := "wait.html"
		if s.mgr.Status().Phase == tunnel.NeedKey {
			page = "login.html"
		}
		body, _ := uiFS.ReadFile("ui/" + page)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(body)
		return
	}
	title, _ := Text(s.mgr.Status())
	writeJSON(w, code, map[string]any{"code": "TUNNEL_DOWN", "message": "和公司的连接断了：" + title})
}

// WriteJSON 回一段 JSON。
func WriteJSON(w http.ResponseWriter, code int, v any) { writeJSON(w, code, v) }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"message": msg})
}

// own 软件自己的那几个地址。
func (s *Server) own(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, prefix)
	if r.Method == http.MethodPost {
		// 改东西的请求只认自己页面发的
		if o := r.Header.Get("Origin"); o != "" && o != s.Origin() && o != strings.Replace(s.Origin(), "127.0.0.1", "localhost", 1) {
			fail(w, http.StatusForbidden, "来源不对")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	}
	switch {
	case name == "status" && r.Method == http.MethodGet:
		st := s.mgr.Status()
		title, detail := Text(st)
		notice := ""
		if s.hooks.Notice != nil {
			notice = s.hooks.Notice()
		}
		writeJSON(w, 200, map[string]any{"phase": st.Phase, "everOk": st.EverOK, "title": title, "detail": detail,
			"canEnroll": s.hooks.CanEnroll != nil && s.hooks.CanEnroll(), "version": s.hooks.Version, "notice": notice})
	case name == "retry" && r.Method == http.MethodPost:
		s.mgr.Reconnect()
		writeJSON(w, 200, map[string]any{})
	case name == "activate" && r.Method == http.MethodPost:
		var body struct{ Code string }
		if json.NewDecoder(r.Body).Decode(&body) != nil || strings.TrimSpace(body.Code) == "" {
			fail(w, 400, "先把钥匙贴进来")
			return
		}
		if err := s.hooks.Activate(body.Code); err != nil {
			fail(w, 400, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{})
	case name == "enroll" && r.Method == http.MethodPost:
		var body struct{ Username, Password, TerminalID string }
		if json.NewDecoder(r.Body).Decode(&body) != nil || strings.TrimSpace(body.Username) == "" || body.Password == "" {
			fail(w, 400, "账号和密码都要填")
			return
		}
		if s.hooks.Enroll == nil {
			fail(w, 400, "这个版本不能用账号密码登录")
			return
		}
		login, err := s.hooks.Enroll(r.Context(), strings.TrimSpace(body.Username), body.Password, body.TerminalID)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"login": login})
	case name == "forget" && r.Method == http.MethodPost:
		if err := s.hooks.Forget(); err != nil {
			fail(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{})
	case strings.HasPrefix(name, "sync/") && s.hooks.Sync != nil:
		s.hooks.Sync(w, r, strings.TrimPrefix(name, "sync/"))
	case strings.HasPrefix(name, "pc/") && s.hooks.Pc != nil:
		s.hooks.Pc(w, r, strings.TrimPrefix(name, "pc/"))
	case strings.HasPrefix(name, "ui/") && r.Method == http.MethodGet:
		w.Header().Set("Cache-Control", "no-cache")
		http.StripPrefix(prefix+"ui/", s.ui).ServeHTTP(w, r)
	default:
		http.NotFound(w, r)
	}
}
