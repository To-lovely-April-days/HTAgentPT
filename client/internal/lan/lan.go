// Package lan 管「人在公司时直接连内网的公司服务器」。
//
// 平时客户端经中转访问公司服务器（慢）。人在公司时，同步资料夹可以直接连内网那台。难处是怎么知道内网里那个地址上的
// 真是公司服务器：在外面的网络里，可能恰好有别的电脑用着同一个内网地址，不能把登录状态交给认错的机器。办法是对暗号：
//   - 登录后经中转问服务器（中转这条路是加密的、认得准的），拿到内网地址和一个只属于这个账号的暗号；
//   - 每开一条到内网地址的连接，先在这条连接上出一道题（一串随机数），对方用暗号算出答案才算数，之后这条连接才拿来发请求。
//
// 暗号本身不在内网上传。服务器只答从内网直接来的题，经中转来的不答，所以没法在外面冒充再转给真服务器代答。
// 对一条连接验一次：换了网络以后旧连接就断了，新连接要重新验，不会把登录状态发给换网以后同一个地址上的别的机器。
package lan

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"
)

const (
	dialTimeout  = 1500 * time.Millisecond // 内网里连一下应该很快；连不上多半是人不在公司
	proveTimeout = 4 * time.Second
	okFor        = 30 * time.Second // 验过以后这么久之内不用再专门试
	downFor      = 60 * time.Second // 连不上、对不上以后，这么久之内不再试，走中转
	infoFor      = 10 * time.Minute // 多久重新问一次内网地址
)

// Info 是经中转问来的：内网地址（可能没有）、账号编号、暗号。
type Info struct {
	Bases []string // 如 http://192.168.1.20:8080
	UID   string
	Key   []byte
}

// Fetch 经中转问公司服务器。旧版本的服务器没有这个接口，回一个空的 Info（一直走中转）。
func Fetch(ctx context.Context, client *http.Client, base, token, terminal string) (Info, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/remote/lan", nil)
	if err != nil {
		return Info{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if terminal != "" {
		req.Header.Set("X-Terminal-Id", terminal)
	}
	resp, err := client.Do(req)
	if err != nil {
		return Info{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed {
		return Info{}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return Info{}, fmt.Errorf("问内网地址：公司服务器回了 %d", resp.StatusCode)
	}
	var v struct {
		URLs []string `json:"urls"`
		UID  string   `json:"uid"`
		Key  string   `json:"key"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<10)).Decode(&v); err != nil {
		return Info{}, err
	}
	key, err := hex.DecodeString(v.Key)
	if err != nil || len(key) < 16 || v.UID == "" {
		return Info{}, errors.New("问内网地址：回的东西不对")
	}
	info := Info{UID: v.UID, Key: key}
	for _, raw := range v.URLs {
		// 只认 http://主机:端口 这个样子
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" {
			continue
		}
		info.Bases = append(info.Bases, "http://"+u.Host)
	}
	return info, nil
}

func hostOf(base string) string {
	u, err := url.Parse(base)
	if err != nil {
		return ""
	}
	if u.Port() == "" {
		return net.JoinHostPort(u.Hostname(), "80")
	}
	return u.Host
}

// prove 在一条刚连上的连接上出题、对答案。过了以后这条连接原样留着用。
func prove(c net.Conn, host string, info Info) error {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	nonce := hex.EncodeToString(raw)
	body, _ := json.Marshal(map[string]string{"uid": info.UID, "nonce": nonce})
	c.SetDeadline(time.Now().Add(proveTimeout))
	if _, err := fmt.Fprintf(c, "POST /api/remote/lan-proof HTTP/1.1\r\nHost: %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s", host, len(body), body); err != nil {
		return err
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		return err
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	resp.Body.Close()
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("对面不答题（%d）", resp.StatusCode)
	}
	var v struct {
		Proof string `json:"proof"`
	}
	if json.Unmarshal(data, &v) != nil {
		return errors.New("对面答的不是答案")
	}
	got, err := hex.DecodeString(v.Proof)
	if err != nil {
		return errors.New("对面答的不是答案")
	}
	mac := hmac.New(sha256.New, info.Key)
	mac.Write([]byte(nonce))
	if !hmac.Equal(got, mac.Sum(nil)) {
		return errors.New("对面答错了：不是公司服务器")
	}
	// 这条连接接下来要交给别人发请求：对面说要关、或者多发了东西，就不能用
	if resp.Close || br.Buffered() != 0 {
		return errors.New("对面答完就关了连接")
	}
	c.SetDeadline(time.Time{})
	return nil
}

// Direct 是直连这条路。零值不能用，用 New。
type Direct struct {
	// Logf 记日志（可以不设）。
	Logf func(format string, args ...any)

	mu      sync.Mutex
	info    Info
	base    string // 验过的那个地址
	okUntil time.Time
	down    time.Time // 这个时间之前不试
	asked   time.Time // 上次问内网地址是什么时候
	asking  bool
	client  *http.Client
	tr      *http.Transport
}

// New 建直连。
func New() *Direct {
	d := &Direct{Logf: func(string, ...any) {}}
	d.tr = &http.Transport{
		Proxy:                 nil, // 直连就是直连，不走系统里设的代理
		DialContext:           d.dial,
		MaxIdleConns:          4,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: 3 * time.Minute,
		DisableCompression:    true,
	}
	d.client = &http.Client{
		Transport: noteErr{d},
		// 公司服务器不该把请求指到别处去；真指了也不跟
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return d
}

type noteErr struct{ d *Direct }

func (n noteErr) RoundTrip(r *http.Request) (*http.Response, error) {
	resp, err := n.d.tr.RoundTrip(r)
	if err != nil && r.Context().Err() == nil {
		n.d.fail(err)
	}
	return resp, err
}

func (d *Direct) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	d.mu.Lock()
	info := d.info
	d.mu.Unlock()
	if len(info.Key) == 0 {
		return nil, errors.New("还不知道内网地址")
	}
	c, err := (&net.Dialer{Timeout: dialTimeout}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if err := prove(c, addr, info); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func (d *Direct) fail(err error) {
	d.mu.Lock()
	was := d.base
	d.base, d.okUntil, d.down = "", time.Time{}, time.Now().Add(downFor)
	d.mu.Unlock()
	d.tr.CloseIdleConnections()
	if was != "" {
		d.Logf("内网直连断了，改走中转：%v", err)
	}
}

// Set 换一份问来的结果（换了账号、重新问到了）。
func (d *Direct) Set(info Info) {
	d.mu.Lock()
	same := d.info.UID == info.UID && hmac.Equal(d.info.Key, info.Key) && fmt.Sprint(d.info.Bases) == fmt.Sprint(info.Bases)
	d.info = info
	if !same {
		d.base, d.okUntil, d.down = "", time.Time{}, time.Time{}
	}
	d.mu.Unlock()
	if !same {
		d.tr.CloseIdleConnections()
	}
}

// Forget 登录状态没了：暗号和内网地址都丢掉。
func (d *Direct) Forget() {
	d.Set(Info{})
	d.mu.Lock()
	d.asked = time.Time{}
	d.mu.Unlock()
}

// NeedInfo 现在该不该（经中转）问一次内网地址。返回 true 的话调用的人去问，问完叫 Asked。
func (d *Direct) NeedInfo() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.asking || time.Since(d.asked) < infoFor {
		return false
	}
	d.asking = true
	return true
}

// Asked 问完了（成不成都叫）。没问成的话过一分钟可以再问。
func (d *Direct) Asked(ok bool) {
	d.mu.Lock()
	d.asking = false
	d.asked = time.Now()
	if !ok {
		d.asked = time.Now().Add(time.Minute - infoFor)
	}
	d.mu.Unlock()
}

// Active 现在是不是走着内网直连。
func (d *Direct) Active() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.base != ""
}

// Ready 现在能不能直连。能的话返回发请求用的 client 和地址。
// 没验过、或者验过有一阵了，就当场连一下试试（内网里很快；不在公司的话最多等一两秒，之后一分钟内不再试）。
func (d *Direct) Ready(ctx context.Context) (*http.Client, string, bool) {
	d.mu.Lock()
	info, base, now := d.info, d.base, time.Now()
	if len(info.Bases) == 0 || len(info.Key) == 0 || now.Before(d.down) {
		d.mu.Unlock()
		return nil, "", false
	}
	if base != "" && now.Before(d.okUntil) {
		d.mu.Unlock()
		return d.client, base, true
	}
	d.mu.Unlock()

	var last error
	for _, b := range info.Bases {
		host := hostOf(b)
		c, err := (&net.Dialer{Timeout: dialTimeout}).DialContext(ctx, "tcp", host)
		if err == nil {
			err = prove(c, host, info)
			c.Close()
		}
		if err == nil {
			d.mu.Lock()
			if base == "" {
				d.Logf("人在公司：同步改走内网直连（%s）", b)
			}
			d.base, d.okUntil = b, time.Now().Add(okFor)
			d.mu.Unlock()
			return d.client, b, true
		}
		last = err
	}
	if ctx.Err() == nil {
		d.fail(last)
	}
	return nil, "", false
}
