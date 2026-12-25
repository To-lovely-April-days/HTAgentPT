package lan

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// server 是一台假的内网服务器：用 key 答题；记下收到过几次带登录状态的请求。
func server(key []byte, tokens *atomic.Int32) *httptest.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/remote/lan-proof", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ UID, Nonce string }
		json.NewDecoder(r.Body).Decode(&b)
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(b.Nonce))
		json.NewEncoder(w).Encode(map[string]string{"proof": hex.EncodeToString(mac.Sum(nil))})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			tokens.Add(1)
		}
		io.WriteString(w, "好")
	})
	return httptest.NewServer(mux)
}

func get(t *testing.T, c *http.Client, base string) (string, error) {
	t.Helper()
	req, _ := http.NewRequest("GET", base+"/api/x", nil)
	req.Header.Set("Authorization", "Bearer 登录状态")
	resp, err := c.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b), nil
}

func TestRealServerPasses(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	var tokens atomic.Int32
	s := server(key, &tokens)
	defer s.Close()
	d := New()
	d.Set(Info{Bases: []string{s.URL}, UID: "u1", Key: key})
	c, base, ok := d.Ready(context.Background())
	if !ok || base != s.URL || !d.Active() {
		t.Fatalf("真服务器应该验得过")
	}
	for i := 0; i < 3; i++ {
		if body, err := get(t, c, base); err != nil || body != "好" {
			t.Fatalf("验过以后请求应该能发：%q %v", body, err)
		}
	}
	if tokens.Load() != 3 {
		t.Fatalf("应该收到 3 次带登录状态的请求：%d", tokens.Load())
	}
}

func TestImpostorNeverSeesToken(t *testing.T) {
	// 冒充的机器：地址对，可不知道暗号
	var tokens atomic.Int32
	s := server([]byte("这不是真的暗号这不是真的暗号这不是真的"), &tokens)
	defer s.Close()
	d := New()
	d.Set(Info{Bases: []string{s.URL}, UID: "u1", Key: []byte("0123456789abcdef0123456789abcdef")})
	if _, _, ok := d.Ready(context.Background()); ok {
		t.Fatalf("答错了不该算验过")
	}
	// 就算有人绕过 Ready 直接拿这个 client 往那个地址发，连接这一关也过不去
	if _, err := get(t, d.client, s.URL); err == nil {
		t.Fatalf("没验过的连接不该能发请求")
	}
	if tokens.Load() != 0 {
		t.Fatalf("冒充的机器不该看到登录状态：看到了 %d 次", tokens.Load())
	}
}

func TestSwappedServerIsCaughtOnNewConnection(t *testing.T) {
	// 先是真服务器；然后同一个地址上换成了别的机器（换了网络）。旧连接断了以后，新连接要重新验，验不过就不发
	key := []byte("0123456789abcdef0123456789abcdef")
	var good, bad atomic.Int32
	s := server(key, &good)
	d := New()
	d.Set(Info{Bases: []string{s.URL}, UID: "u1", Key: key})
	c, base, ok := d.Ready(context.Background())
	if !ok {
		t.Fatal("应该验得过")
	}
	if _, err := get(t, c, base); err != nil {
		t.Fatal(err)
	}
	addr := s.Listener.Addr().String()
	s.Close()
	fake := httptest.NewUnstartedServer(server([]byte("另一台机器另一台机器另一台机器另一台"), &bad).Config.Handler)
	l, err := listenOn(addr)
	if err != nil {
		t.Skipf("原来的端口占不回来：%v", err)
	}
	fake.Listener.Close()
	fake.Listener = l
	fake.Start()
	defer fake.Close()
	if _, err := get(t, c, base); err == nil {
		t.Fatalf("换了机器以后不该还能发")
	}
	if bad.Load() != 0 {
		t.Fatalf("换上来的机器不该看到登录状态：看到了 %d 次", bad.Load())
	}
	if d.Active() {
		t.Fatalf("出错以后应该退回走中转")
	}
	if _, _, ok := d.Ready(context.Background()); ok {
		t.Fatalf("刚出过错，一分钟内不该再试直连")
	}
}

func TestNoInfoMeansNoDirect(t *testing.T) {
	d := New()
	if _, _, ok := d.Ready(context.Background()); ok {
		t.Fatalf("不知道内网地址时不该直连")
	}
	d.Set(Info{UID: "u1", Key: []byte("0123456789abcdef0123456789abcdef")}) // 管理员没填内网地址
	if _, _, ok := d.Ready(context.Background()); ok {
		t.Fatalf("没填内网地址时不该直连")
	}
}
