package wgconf

import (
	"encoding/base64"
	"net/netip"
	"strings"
	"testing"
)

// 样子和 wg-relay.sh add 生成的一样（密钥是随手编的 32 个字节，不是真的）。
func sample() string {
	key := func(b byte) string {
		return base64.StdEncoding.EncodeToString([]byte(strings.Repeat(string(rune(b)), 32)))
	}
	return "[Interface]\nPrivateKey = " + key('a') + "\nAddress = 10.8.0.7/24\n\n[Peer]\nPublicKey = " + key('b') +
		"\nPresharedKey = " + key('c') + "\nEndpoint = 203.0.113.9:51820\n# 只有访问通道里地址的流量走通道，自己上网照旧走本地\nAllowedIPs = 10.8.0.0/24\n" +
		"# 在路由器后面的靠它保持通道（公司服务器必须有这一行）\nPersistentKeepalive = 25\n"
}

func TestParse(t *testing.T) {
	c, err := Parse(sample())
	if err != nil {
		t.Fatal(err)
	}
	if c.Address != netip.MustParseAddr("10.8.0.7") || c.Endpoint != "203.0.113.9:51820" || c.Keepalive != 25 {
		t.Fatalf("读出来的不对：%+v", c)
	}
	if len(c.AllowedIPs) != 1 || c.AllowedIPs[0] != netip.MustParsePrefix("10.8.0.0/24") {
		t.Fatalf("AllowedIPs 不对：%v", c.AllowedIPs)
	}
	if len(c.PrivateKey) != 64 || len(c.PublicKey) != 64 || len(c.PresharedKey) != 64 {
		t.Fatal("密钥没有转成十六进制")
	}
	uapi := c.UAPI(netip.MustParseAddrPort("203.0.113.9:51820"))
	for _, want := range []string{"private_key=", "public_key=", "preshared_key=", "endpoint=203.0.113.9:51820", "persistent_keepalive_interval=25", "allowed_ip=10.8.0.0/24"} {
		if !strings.Contains(uapi, want) {
			t.Errorf("设置里少了 %s", want)
		}
	}
}

func TestParseAny(t *testing.T) {
	// 贴原文、贴 base64 的一行字、base64 中间被折了行，都要认
	b64 := base64.StdEncoding.EncodeToString([]byte(sample()))
	folded := b64[:40] + "\n" + b64[40:90] + " \n" + b64[90:]
	for name, in := range map[string]string{"原文": sample(), "一行字": b64, "折了行": folded, "Windows 换行": strings.ReplaceAll(sample(), "\n", "\r\n")} {
		c, clean, err := ParseAny(in)
		if err != nil {
			t.Errorf("%s：%v", name, err)
			continue
		}
		if strings.Contains(clean, "#") || c.Address != netip.MustParseAddr("10.8.0.7") {
			t.Errorf("%s：收拾得不对", name)
		}
		if again, err := Parse(clean); err != nil || again.PrivateKey != c.PrivateKey {
			t.Errorf("%s：收拾过的再读一遍对不上", name)
		}
	}
	for name, in := range map[string]string{"空的": "", "乱写的": "你好", "缺一半": "[Interface]\nAddress = 10.8.0.7/24\n", "密钥长度不对": strings.Replace(sample(), "PrivateKey = ", "PrivateKey = AAAA", 1)} {
		if _, _, err := ParseAny(in); err == nil {
			t.Errorf("%s：应该报错", name)
		}
	}
}
