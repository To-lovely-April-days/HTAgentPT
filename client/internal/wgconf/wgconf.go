// Package wgconf 读 wg-relay.sh add 生成的那种配置（标准的 WireGuard 配置文件）。
// 只认客户端用得到的几项；以 # 开头的说明行跳过。
package wgconf

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
)

// Conf 是一把钥匙：自己的私钥和通道地址，中转的公钥、地址和共享密钥。
type Conf struct {
	PrivateKey   string // 十六进制
	PublicKey    string // 中转的公钥，十六进制
	PresharedKey string // 可以没有
	Address      netip.Addr
	Endpoint     string // 中转的公网地址:端口（可以是域名）
	AllowedIPs   []netip.Prefix
	Keepalive    int
}

// ErrFormat 说明贴进来的东西不是一把钥匙。
var ErrFormat = errors.New("这不是一把钥匙：内容不完整或者贴错了")

func keyHex(b64 string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil || len(raw) != 32 {
		return "", ErrFormat
	}
	return hex.EncodeToString(raw), nil
}

// Parse 读配置文件的文字。
func Parse(text string) (*Conf, error) {
	c := &Conf{Keepalive: 25}
	section := ""
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r", ""), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			section = strings.ToLower(strings.Trim(line, "[] "))
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.ToLower(strings.TrimSpace(k)), strings.TrimSpace(v)
		var err error
		switch section + "." + k {
		case "interface.privatekey":
			c.PrivateKey, err = keyHex(v)
		case "interface.address":
			first, _, _ := strings.Cut(v, ",")
			first = strings.TrimSpace(first)
			if p, e := netip.ParsePrefix(first); e == nil {
				c.Address = p.Addr()
			} else if a, e := netip.ParseAddr(first); e == nil {
				c.Address = a
			} else {
				err = ErrFormat
			}
		case "peer.publickey":
			c.PublicKey, err = keyHex(v)
		case "peer.presharedkey":
			c.PresharedKey, err = keyHex(v)
		case "peer.endpoint":
			c.Endpoint = v
		case "peer.allowedips":
			for _, s := range strings.Split(v, ",") {
				p, e := netip.ParsePrefix(strings.TrimSpace(s))
				if e != nil {
					err = ErrFormat
					break
				}
				c.AllowedIPs = append(c.AllowedIPs, p)
			}
		case "peer.persistentkeepalive":
			if n, e := strconv.Atoi(v); e == nil && n >= 0 && n <= 600 {
				c.Keepalive = n
			}
		}
		if err != nil {
			return nil, err
		}
	}
	if c.PrivateKey == "" || c.PublicKey == "" || !c.Address.IsValid() || c.Endpoint == "" {
		return nil, ErrFormat
	}
	if _, _, ok := strings.Cut(c.Endpoint, ":"); !ok {
		return nil, ErrFormat
	}
	if len(c.AllowedIPs) == 0 {
		c.AllowedIPs = []netip.Prefix{netip.PrefixFrom(c.Address, c.Address.BitLen()).Masked()}
	}
	return c, nil
}

// ParseAny 认两种贴法：配置文件原文，或者把原文做了 base64 的一行字（中间有空格、换行也行）。
// 返回读出来的钥匙和收拾干净的原文（去掉说明行，存的时候用）。
func ParseAny(input string) (*Conf, string, error) {
	text := strings.TrimSpace(input)
	if !strings.Contains(text, "[Interface]") && !strings.Contains(text, "[interface]") {
		compact := strings.Join(strings.Fields(text), "")
		raw, err := base64.StdEncoding.DecodeString(compact)
		if err != nil {
			raw, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(compact, "="))
		}
		if err != nil {
			return nil, "", ErrFormat
		}
		text = string(raw)
	}
	c, err := Parse(text)
	if err != nil {
		return nil, "", err
	}
	return c, Clean(text), nil
}

// Clean 去掉说明行和空行。
func Clean(text string) string {
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r", ""), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n") + "\n"
}

// UAPI 拼成 wireguard-go 要的设置文字。endpoint 是已经查出 IP 的中转地址。
func (c *Conf) UAPI(endpoint netip.AddrPort) string {
	var b strings.Builder
	fmt.Fprintf(&b, "private_key=%s\n", c.PrivateKey)
	fmt.Fprintf(&b, "replace_peers=true\n")
	fmt.Fprintf(&b, "public_key=%s\n", c.PublicKey)
	if c.PresharedKey != "" {
		fmt.Fprintf(&b, "preshared_key=%s\n", c.PresharedKey)
	}
	fmt.Fprintf(&b, "endpoint=%s\n", endpoint)
	fmt.Fprintf(&b, "persistent_keepalive_interval=%d\n", c.Keepalive)
	fmt.Fprintf(&b, "replace_allowed_ips=true\n")
	for _, p := range c.AllowedIPs {
		fmt.Fprintf(&b, "allowed_ip=%s\n", p)
	}
	return b.String()
}
