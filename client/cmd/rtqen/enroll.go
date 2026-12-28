package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"

	"rtqen/client/internal/tunnel"
	"rtqen/client/internal/wgconf"
)

// 登录换钥匙：这台电脑还没有自己的钥匙时，用编在软件里的「门铃钥匙」连上去。
// 门铃钥匙人人相同，在公司服务器那头只够得着「登录换钥匙」这一个入口；账号口令对了，
// 公司服务器发一把只属于这个人这台电脑的钥匙，软件存下来，以后都用它。

// parseDoors 把打包时写进来的那一行字还原成几把门铃钥匙。
func parseDoors(blob string) []*wgconf.Conf {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(blob))
	if err != nil {
		return nil
	}
	var out []*wgconf.Conf
	for _, part := range strings.Split(string(raw), "\n---") {
		if c, err := wgconf.Parse(part); err == nil {
			out = append(out, c)
		}
	}
	return out
}

func deviceName() string {
	host, _ := os.Hostname()
	host = strings.TrimSuffix(host, ".local")
	if host == "" {
		host = "电脑"
	}
	system := map[string]string{"darwin": "Mac", "windows": "Windows"}[runtime.GOOS]
	if system == "" {
		system = runtime.GOOS
	}
	return host + "（" + system + "）"
}

var errUnreachable = errors.New("连不上公司服务器。检查一下网络，过一会儿再试；一直不行请联系管理员。")

// enroll 用账号和口令换钥匙。成功后返回要交给网页的登录结果（令牌和个人信息），钥匙已经存好、开始用了。
func (a *app) enroll(ctx context.Context, username, password, terminalID string) (json.RawMessage, error) {
	doorList := parseDoors(doors)
	if len(doorList) == 0 {
		return nil, errors.New("这个版本不能用账号和口令登录")
	}
	rand.Shuffle(len(doorList), func(i, j int) { doorList[i], doorList[j] = doorList[j], doorList[i] })
	body, _ := json.Marshal(map[string]string{
		"username": username, "password": password,
		"terminalId": terminalID, "terminalName": deviceName(),
		"deviceId": a.cfg.DeviceID, "deviceName": deviceName(),
	})
	// 门铃钥匙同一时刻只能一个人用：正好撞上别人在用，或者这一把不通，就换一把再试，最多试三把
	for i, door := range doorList {
		if i >= 3 {
			break
		}
		login, err := a.enrollVia(ctx, door, body)
		if err == nil {
			return login, nil
		}
		if !errors.Is(err, errUnreachable) || ctx.Err() != nil {
			return nil, err
		}
		log.Printf("登录换钥匙：第 %d 把门铃钥匙没连上，换一把", i+1)
	}
	return nil, errUnreachable
}

func (a *app) enrollVia(ctx context.Context, door *wgconf.Conf, body []byte) (json.RawMessage, error) {
	octx, cancel := context.WithTimeout(ctx, 8*time.Second)
	t, err := tunnel.Open(octx, door)
	cancel()
	if err != nil {
		log.Printf("登录换钥匙：开通道没成：%v", err)
		return nil, errUnreachable
	}
	defer t.Close() // 用完马上放开，别人才能用这把门铃钥匙

	dst := target("")
	client := &http.Client{
		Timeout: 15 * time.Second,
		Transport: &http.Transport{
			DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return t.Dial(ctx, dst) },
			DisableKeepAlives: true,
		},
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+dst.String()+"/api/remote/enroll", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		log.Printf("登录换钥匙：请求没成：%v", err)
		return nil, errUnreachable
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	var out struct {
		Code            string          `json:"code"`
		Message         string          `json:"message"`
		Token           string          `json:"token"`
		Profile         json.RawMessage `json:"profile"`
		SupersededOther bool            `json:"supersededOther"`
		Conf            string          `json:"conf"`
	}
	if json.Unmarshal(raw, &out) != nil {
		log.Printf("登录换钥匙：公司服务器回的看不懂（HTTP %d）", resp.StatusCode)
		if resp.StatusCode >= 500 {
			return nil, errUnreachable
		}
		return nil, errors.New("公司服务器还不支持客户端登录（要先更新公司服务器），请联系管理员。")
	}
	if resp.StatusCode != http.StatusOK {
		log.Printf("登录换钥匙：没通过（HTTP %d，%s）", resp.StatusCode, out.Code)
		if out.Message == "" {
			out.Message = "没登录成，请联系管理员。"
		}
		return nil, errors.New(out.Message)
	}
	if _, _, err := wgconf.ParseAny(out.Conf); err != nil || out.Token == "" {
		return nil, errors.New("公司服务器发来的钥匙不对，请联系管理员。")
	}
	if err := a.activate(out.Conf); err != nil {
		return nil, err
	}
	log.Printf("登录换钥匙：成了")
	return json.Marshal(map[string]any{"token": out.Token, "profile": out.Profile, "supersededOther": out.SupersededOther})
}

// revoked 公司服务器说这台电脑的钥匙被收回了：删掉钥匙，回到登录页，页面上说清楚原因。
// 收回有两种，这里分不出来：这个账号登记的电脑满了、又在别的电脑上登录，最早登记的这台被挤掉；或者管理员在后台收回的。
// 两种都是重新登录就能接着用（重新登录时登记要是还满着，会再挤掉另一台最早登记的）。
func (a *app) revoked() {
	if !a.revoking.CompareAndSwap(false, true) {
		return
	}
	defer a.revoking.Store(false)
	log.Printf("公司服务器说这台电脑的钥匙被收回了")
	a.setNotice("这台电脑的登录失效了：这个账号登记的电脑满了以后又在别的电脑上登录，最早登记的这台被挤掉了（也可能是管理员收回的）。重新登录就能接着用。")
	a.forget()
}
