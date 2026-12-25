// Package tunnel 在软件自己里面开一条 WireGuard 通道：不装驱动、不要管理员权限、不改电脑的网络设置。
// 用的是 wireguard-go 的 netstack：通道和它上面的 TCP 都在本进程里，别的软件看不到也用不了。
package tunnel

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"

	"rtqen/client/internal/wgconf"
)

// 通道里每个包最大这么多字节。比常用的 1420 小：手机热点、宽带拨号的线路上大包容易丢，跨境更明显。
const mtu = 1280

// Tunnel 是一条开着的通道。
type Tunnel struct {
	dev *device.Device
	net *netstack.Net
}

// Stats 是通道的现状。
type Stats struct {
	LastHandshake time.Time // 最近一次和中转握手成功；没握上过是零值
	Rx, Tx        uint64    // 从中转收到、发给中转的字节数
}

// Logf 收通道里的出错信息（不含密钥）。
var Logf = func(format string, args ...any) {}

func resolve(ctx context.Context, endpoint string) (netip.AddrPort, error) {
	host, portText, err := net.SplitHostPort(endpoint)
	if err != nil {
		return netip.AddrPort{}, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port <= 0 || port > 65535 {
		return netip.AddrPort{}, fmt.Errorf("端口不对：%s", portText)
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return netip.AddrPortFrom(ip.Unmap(), uint16(port)), nil
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", host)
	if err != nil || len(ips) == 0 {
		ips, err = net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	if err != nil {
		return netip.AddrPort{}, err
	}
	if len(ips) == 0 {
		return netip.AddrPort{}, fmt.Errorf("查不到 %s 的地址", host)
	}
	return netip.AddrPortFrom(ips[0].Unmap(), uint16(port)), nil
}

// Open 开通道。这里只是把通道架起来、开始握手；通没通要看 Stats 和实际能不能连上。
func Open(ctx context.Context, c *wgconf.Conf) (*Tunnel, error) {
	ep, err := resolve(ctx, c.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("查中转的地址：%w", err)
	}
	tun, tnet, err := netstack.CreateNetTUN([]netip.Addr{c.Address}, nil, mtu)
	if err != nil {
		return nil, err
	}
	logger := &device.Logger{
		Verbosef: func(string, ...any) {},
		Errorf:   func(format string, args ...any) { Logf("通道："+format, args...) },
	}
	dev := device.NewDevice(tun, conn.NewStdNetBind(), logger)
	if err := dev.IpcSet(c.UAPI(ep)); err != nil {
		dev.Close()
		return nil, err
	}
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, err
	}
	return &Tunnel{dev: dev, net: tnet}, nil
}

// Dial 经通道连一个通道里的地址。
func (t *Tunnel) Dial(ctx context.Context, addr netip.AddrPort) (net.Conn, error) {
	c, err := t.net.DialContextTCPAddrPort(ctx, addr)
	if err != nil {
		return nil, err // 不能把 c 原样返回：它是个空指针，装进 net.Conn 以后外面判断不出是空的
	}
	return c, nil
}

// Stats 读通道现状。
func (t *Tunnel) Stats() Stats {
	var s Stats
	text, err := t.dev.IpcGet()
	if err != nil {
		return s
	}
	for _, line := range strings.Split(text, "\n") {
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k {
		case "last_handshake_time_sec":
			if n, _ := strconv.ParseInt(v, 10, 64); n > 0 {
				s.LastHandshake = time.Unix(n, 0)
			}
		case "rx_bytes":
			s.Rx, _ = strconv.ParseUint(v, 10, 64)
		case "tx_bytes":
			s.Tx, _ = strconv.ParseUint(v, 10, 64)
		}
	}
	return s
}

// Close 关通道。
func (t *Tunnel) Close() {
	t.dev.Close()
}
