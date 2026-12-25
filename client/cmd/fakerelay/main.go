// fakerelay 是开发时用的假「中转 + 公司服务器」：在本机起一个 WireGuard 对端，通道里的 10.8.0.3:8080 上跑一个小网页，
// 用来在没有真钥匙的时候测客户端（通道、窗口、下载、上传、断线重连）。不随软件发给任何人。
//
//	go run ./cmd/fakerelay <客户端配置要写到哪个文件> [base64 的一行字写到哪] [门铃钥匙写到哪]
//
// 账号 test、口令 test 能登录换钥匙。在客户端配置旁边建一个叫 revoked 的空文件，就模拟「钥匙被收回」。
package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/crypto/curve25519"
	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

func keypair() (priv, pub []byte) {
	priv = make([]byte, 32)
	rand.Read(priv)
	priv[0] &= 248
	priv[31] = (priv[31] & 127) | 64
	pub, _ = curve25519.X25519(priv, curve25519.Basepoint)
	return
}

const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>假的公司系统</title>
<body style="font:15px/1.8 -apple-system,sans-serif;max-width:640px;margin:40px auto">
<h2>假的公司系统（经通道打开）</h2>
<p id="t"></p>
<p><a href="/file" download="直接下载.txt">直接下载</a> · <a href="#" id="blob">网页生成后下载</a> · <a href="/attach">附件方式下载</a></p>
<p><input type="file" id="up" multiple> <span id="upr"></span></p>
<p><button id="cf">确认框</button> <span id="cfr"></span> <button id="pr">输入框</button> <button id="al">提示框</button></p>
<p><a href="https://example.com/" target="_blank">外面的网站（应该用系统浏览器开）</a> · <a href="/second" target="_blank">自己的新窗口</a></p>
<p><button id="sse">一个字一个字出来</button> <span id="sser"></span></p>
<p><button id="api">调一次接口</button> <span id="apir"></span></p>
<p><textarea id="ta" placeholder="试试复制粘贴"></textarea></p>
<script>
// 学真的网页：带着登录状态发请求（本地同步靠这个知道现在登录的是谁）
fetch('/api/drive/people',{headers:{Authorization:'Bearer '+(localStorage.getItem('ht.token')||'test-token'),'X-Terminal-Id':'fake-terminal'}});
document.getElementById('t').textContent='登录令牌 ht.token = '+localStorage.getItem('ht.token')+'；'+'localStorage 里的 n = '+(localStorage.n=(+localStorage.n||0)+1)+'（每次打开加 1，说明登录状态存得住）';
document.getElementById('blob').onclick=function(e){e.preventDefault();var a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['网页生成的内容'],{type:'text/plain'}));a.download='网页生成.txt';a.click()};
document.getElementById('up').onchange=function(){var f=new FormData();for(var i=0;i<this.files.length;i++)f.append('file',this.files[i]);fetch('/upload',{method:'POST',body:f}).then(function(r){return r.text()}).then(function(t){document.getElementById('upr').textContent=t})};
document.getElementById('cf').onclick=function(){document.getElementById('cfr').textContent=confirm('确定吗？')?'点了确定':'点了取消'};
document.getElementById('pr').onclick=function(){document.getElementById('cfr').textContent='输入了：'+prompt('写点什么','默认')};
document.getElementById('api').onclick=function(){fetch('/api/echo').then(function(r){return r.text().then(function(t){document.getElementById('apir').textContent=r.status+' '+t})})};
document.getElementById('al').onclick=function(){alert('提示框')};
document.getElementById('sse').onclick=function(){var o=document.getElementById('sser');o.textContent='';fetch('/stream').then(function(r){var rd=r.body.getReader(),d=new TextDecoder();(function p(){rd.read().then(function(x){if(x.done)return;o.textContent+=d.decode(x.value);p()})})()})};
</script></body></html>`

func main() {
	if len(os.Args) < 2 {
		log.Fatal("用法：fakerelay <客户端配置要写到哪个文件>")
	}
	sPriv, sPub := keypair()
	cPriv, cPub := keypair()
	dPriv, dPub := keypair() // 门铃钥匙，地址 10.8.0.250
	psk := make([]byte, 32)
	rand.Read(psk)
	port := 51999

	tun, tnet, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr("10.8.0.3")}, nil, 1420)
	if err != nil {
		log.Fatal(err)
	}
	dev := device.NewDevice(tun, conn.NewStdNetBind(), device.NewLogger(device.LogLevelError, "fakerelay: "))
	err = dev.IpcSet(fmt.Sprintf("private_key=%s\nlisten_port=%d\npublic_key=%s\npreshared_key=%s\nallowed_ip=10.8.0.9/32\npublic_key=%s\nallowed_ip=10.8.0.250/32\n",
		hex.EncodeToString(sPriv), port, hex.EncodeToString(cPub), hex.EncodeToString(psk), hex.EncodeToString(dPub)))
	if err != nil {
		log.Fatal(err)
	}
	if err := dev.Up(); err != nil {
		log.Fatal(err)
	}

	b64 := base64.StdEncoding.EncodeToString
	conf := fmt.Sprintf("[Interface]\nPrivateKey = %s\nAddress = 10.8.0.9/24\n\n[Peer]\nPublicKey = %s\nPresharedKey = %s\nEndpoint = 127.0.0.1:%d\n# 说明行要能跳过\nAllowedIPs = 10.8.0.0/24\nPersistentKeepalive = 25\n",
		b64(cPriv), b64(sPub), b64(psk), port)
	if err := os.WriteFile(os.Args[1], []byte(conf), 0o600); err != nil {
		log.Fatal(err)
	}
	if len(os.Args) > 2 { // 再写一份 base64 的，测「贴一行字」
		os.WriteFile(os.Args[2], []byte(b64([]byte(conf))), 0o600)
	}
	if len(os.Args) > 3 {
		door := fmt.Sprintf("[Interface]\nPrivateKey = %s\nAddress = 10.8.0.250/24\n\n[Peer]\nPublicKey = %s\nEndpoint = 127.0.0.1:%d\nAllowedIPs = 10.8.0.0/24\nPersistentKeepalive = 25\n",
			b64(dPriv), b64(sPub), port)
		os.WriteFile(os.Args[3], []byte(door), 0o600)
	}
	revokedFlag := filepath.Join(filepath.Dir(os.Args[1]), "revoked")

	ln, err := tnet.ListenTCP(&net.TCPAddr{Port: 8080})
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	registerDrive(mux)
	// FAKE_LAN=127.0.0.1:18080：另外在本机真的开一个入口，当作「公司内网」；客户端在这个入口上对得上暗号就改走直连
	lanAddr := os.Getenv("FAKE_LAN")
	lanKey := func(uid string) []byte {
		m := hmac.New(sha256.New, []byte("fake-signing-key"))
		m.Write([]byte("rtqen-lan:" + uid))
		return m.Sum(nil)
	}
	mux.HandleFunc("GET /api/remote/lan", func(w http.ResponseWriter, r *http.Request) {
		urls := []string{}
		if lanAddr != "" {
			urls = append(urls, "http://"+lanAddr)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"urls": urls, "uid": driveUser, "key": hex.EncodeToString(lanKey(driveUser))})
	})
	mux.HandleFunc("POST /api/remote/lan-proof", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ UID, Nonce string }
		json.NewDecoder(r.Body).Decode(&b)
		w.Header().Set("Content-Type", "application/json")
		// 和真服务器一样：经通道来的不答
		if r.Header.Get("X-Fake-Via") != "lan" {
			w.WriteHeader(403)
			io.WriteString(w, `{"code":"NOT_ON_LAN","message":"只答从公司内网直接来的"}`)
			return
		}
		m := hmac.New(sha256.New, lanKey(b.UID))
		m.Write([]byte(b.Nonce))
		json.NewEncoder(w).Encode(map[string]string{"proof": hex.EncodeToString(m.Sum(nil))})
	})
	if lanAddr != "" {
		go func() {
			log.Printf("假的公司内网入口：http://%s", lanAddr)
			// 在客户端配置旁边建一个叫 lan-swapped 的空文件：模拟「这个地址上换成了别的机器」（人离开公司、到了别的网络）。
			// 那台机器答不对暗号；要是它居然收到了带登录状态的请求，记一行「泄露」。
			swapped := filepath.Join(filepath.Dir(os.Args[1]), "lan-swapped")
			log.Fatal(http.ListenAndServe(lanAddr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if _, err := os.Stat(swapped); err == nil {
					if r.URL.Path == "/api/remote/lan-proof" {
						w.Header().Set("Content-Type", "application/json")
						io.WriteString(w, `{"proof":"00"}`)
						return
					}
					if r.Header.Get("Authorization") != "" {
						log.Printf("泄露：别的机器收到了带登录状态的请求 %s %s", r.Method, r.URL.Path)
					}
					if hj, ok := w.(http.Hijacker); ok {
						if c, _, err := hj.Hijack(); err == nil {
							c.Close() // 换了网络，原来的连接是断的
						}
					}
					return
				}
				r.Header.Set("X-Fake-Via", "lan")
				log.Printf("内网直连：%s %s", r.Method, r.URL.Path)
				mux.ServeHTTP(w, r)
			})))
		}()
	}
	mux.HandleFunc("/api/remote/enroll", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Username, Password, DeviceId, DeviceName, TerminalId string }
		json.NewDecoder(r.Body).Decode(&body)
		log.Printf("登录换钥匙：来自 %s，账号 %q，电脑 %q（%s），终端 %s", r.RemoteAddr, body.Username, body.DeviceName, body.DeviceId, body.TerminalId)
		w.Header().Set("Content-Type", "application/json")
		if body.Username != "test" || body.Password != "test" {
			w.WriteHeader(401)
			io.WriteString(w, `{"code":"BAD_CREDENTIALS","message":"账号或口令不正确"}`)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"token": "fake-token-" + body.Username, "profile": map[string]string{"username": body.Username}, "conf": conf})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, page)
	})
	mux.HandleFunc("/second", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, `<meta charset="utf-8"><p>自己的新窗口</p><button onclick="window.close()">关掉</button>`)
	})
	mux.HandleFunc("/file", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, "直接下载的内容\n")
	})
	mux.HandleFunc("/attach", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="attach.bin"; filename*=UTF-8''%E9%99%84%E4%BB%B6.bin`)
		w.Write(make([]byte, 300<<10))
	})
	mux.HandleFunc("/upload", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(64 << 20); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		total := int64(0)
		for _, fh := range r.MultipartForm.File["file"] {
			total += fh.Size
		}
		fmt.Fprintf(w, "收到 %d 个文件，共 %d 字节", len(r.MultipartForm.File["file"]), total)
	})
	mux.HandleFunc("/stream", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for _, ch := range "一个字一个字地出来。" {
			fmt.Fprint(w, string(ch))
			w.(http.Flusher).Flush()
			time.Sleep(300 * time.Millisecond)
		}
	})
	mux.HandleFunc("/api/echo", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "host=%s cookie=%q", r.Host, r.Header.Get("Cookie"))
	})
	// 把关：门铃地址只能碰登录换钥匙；「收回」以后个人钥匙的地址什么都碰不了（和公司服务器上的做法一样）
	gate := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del("X-Fake-Via") // 经通道来的不能自称是内网来的
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		if host == "10.8.0.250" && r.URL.Path != "/api/remote/enroll" {
			w.WriteHeader(403)
			return
		}
		if _, err := os.Stat(revokedFlag); err == nil && host == "10.8.0.9" {
			w.Header().Set("X-Rtqen-Key", "revoked")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(403)
			io.WriteString(w, `{"code":"REMOTE_KEY_REVOKED","message":"这台电脑的使用资格已经被收回了"}`)
			return
		}
		mux.ServeHTTP(w, r)
	})
	log.Printf("假中转开着：UDP 127.0.0.1:%d，通道里 10.8.0.3:8080", port)
	log.Fatal(http.Serve(ln, gate))
}
