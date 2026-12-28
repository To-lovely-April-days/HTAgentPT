package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"rtqen/client/internal/filesync"
	"rtqen/client/internal/lan"
	"rtqen/client/internal/local"
	"rtqen/client/internal/shell"
	"rtqen/client/internal/store"
	"rtqen/client/internal/tunnel"
)

// authBox 记着页面现在用的登录状态。同步文件用同一个：公司系统规定同一个账号同一时刻只有一处在线，另外登录会把页面顶下线。
// 只记在内存里，不存盘；软件重开以后，页面一发请求就又有了。
type authBox struct {
	mu       sync.Mutex
	token    string
	terminal string
	onChange func()
}

func (b *authBox) seen(token, terminal string) {
	b.mu.Lock()
	same := b.token == token
	b.token = token
	if terminal != "" || token == "" {
		b.terminal = terminal
	}
	b.mu.Unlock()
	if !same && b.onChange != nil {
		b.onChange()
	}
}

func (b *authBox) get() (string, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.token, b.terminal
}

// newSync 建同步：经通道访问公司服务器，带着页面的登录状态。
func (a *app) newSync() *filesync.Engine {
	client := &http.Client{Transport: &http.Transport{
		DialContext:           a.mgr.Dial,
		MaxIdleConns:          4,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: 3 * time.Minute, // 大文件传完以后服务器还要存一会儿
		DisableCompression:    true,
	}}
	// 人在公司时直连内网的公司服务器（验明正身以后），不在公司走通道
	a.direct = lan.New()
	a.direct.Logf = log.Printf
	remote := &filesync.HTTPRemote{Link: func() (filesync.Link, error) {
		token, terminal := a.auth.get()
		if token == "" {
			return filesync.Link{}, filesync.ErrAuth
		}
		up := a.mgr.Status().Phase == tunnel.OK
		base := "http://" + a.mgr.Target().String()
		if up && a.direct.NeedInfo() {
			// 内网地址和暗号要经通道问（这条路认得准）；问的时候不耽误这次请求
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				info, err := lan.Fetch(ctx, client, base, token, terminal)
				if err != nil {
					log.Printf("同步：%v", err)
				} else if now, _ := a.auth.get(); now == token {
					a.direct.Set(info)
				}
				a.direct.Asked(err == nil)
			}()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if c, lanBase, ok := a.direct.Ready(ctx); ok {
			return filesync.Link{Client: c, Base: lanBase, Token: token, Terminal: terminal}, nil
		}
		if !up {
			return filesync.Link{}, errors.New("和公司的连接没通")
		}
		return filesync.Link{Client: client, Base: base, Token: token, Terminal: terminal}, nil
	}}
	e := filesync.New(store.Dir())
	e.Who = remote.Me
	e.Open = func(userID string) filesync.Remote { return &filesync.UserRemote{HTTPRemote: remote, UserID: userID} }
	e.Trash = filesync.SystemTrash
	e.Logf = log.Printf
	a.auth.onChange = func() {
		a.direct.Forget() // 换了账号，暗号也换了：重新问
		e.AuthChanged()
	}
	// 登录状态不能用了（过期、在别处登录了）：先放下，等页面重新登录、带着新的来
	e.AuthLost = func() { a.auth.seen("", "") }
	return e
}

func openFolder(path string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("/usr/bin/open", path).Start()
	case "windows":
		return exec.Command("explorer.exe", path).Start()
	}
	return errors.New("这个系统上打不开文件夹")
}

// syncHTTP 是「本地同步」页面用的那几个地址。
func (a *app) syncHTTP(w http.ResponseWriter, r *http.Request, name string) {
	e := a.sync
	bad := func(err error) { local.WriteJSON(w, 400, map[string]any{"message": err.Error()}) }
	done := func(err error) {
		if err != nil {
			bad(err)
			return
		}
		local.WriteJSON(w, 200, map[string]any{})
	}
	if r.Method == http.MethodGet && name == "status" {
		parent := filesync.DefaultParent()
		local.WriteJSON(w, 200, map[string]any{"sync": e.Status(), "defaultParent": parent,
			"defaultRoot": filepath.Join(parent, filesync.RootName), "copyTag": filesync.CopyTag, "trashName": filesync.TrashName, "direct": a.direct.Active()})
		return
	}
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		Path      string
		Sub       string // 「打开文件夹」时：只打开同步文件夹里最外层的这一个（不写就是打开整个同步文件夹）
		Picks     []string
		RootFiles bool
		Paused    bool
		Yes       bool
	}
	json.NewDecoder(r.Body).Decode(&body)
	switch name {
	case "setup":
		if body.Path == "" {
			body.Path = filesync.DefaultParent()
		}
		done(e.Setup(body.Path, body.Picks, body.RootFiles))
	case "picks":
		done(e.SetPicks(body.Picks, body.RootFiles))
	case "pause":
		done(e.Pause(body.Paused))
	case "off":
		done(e.Disable())
	case "answer":
		done(e.Answer(body.Yes))
	case "retry":
		e.Retry()
		done(nil)
	case "open":
		root := e.Root()
		if root == "" {
			bad(errors.New("本地同步还没开"))
			return
		}
		if body.Sub != "" {
			// 只认最外层的一个名字：带斜杠、点点的一律不认，免得被用来打开同步文件夹以外的地方
			if strings.ContainsAny(body.Sub, `/\`) || body.Sub == "." || body.Sub == ".." {
				bad(errors.New("文件夹名字不对"))
				return
			}
			sub := filepath.Join(root, body.Sub)
			if st, err := os.Stat(sub); err != nil || !st.IsDir() {
				bad(errors.New("电脑上还没有这个文件夹，等它同步完再打开"))
				return
			}
			root = sub
		}
		done(openFolder(root))
	case "choose":
		chosen := shell.ChooseFolder(body.Path)
		if chosen == "" {
			local.WriteJSON(w, 200, map[string]any{"path": ""})
			return
		}
		root, err := filesync.ResolveRoot(chosen)
		if err != nil {
			bad(err)
			return
		}
		local.WriteJSON(w, 200, map[string]any{"path": chosen, "root": root})
	default:
		http.NotFound(w, r)
	}
}
