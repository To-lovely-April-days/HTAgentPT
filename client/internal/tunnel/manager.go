package tunnel

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"

	"rtqen/client/internal/wgconf"
)

// Phase 是连接现在的样子，界面上的字按它来。
type Phase string

const (
	NeedKey    Phase = "need_key"    // 这台电脑还没有钥匙
	Connecting Phase = "connecting"  // 刚打开，正在连
	OK         Phase = "ok"          // 通着
	Retrying   Phase = "retrying"    // 刚断，正在重连（还分不清是哪一段断了）
	RelayDown  Phase = "relay_down"  // 中转一直没回应
	ServerDown Phase = "server_down" // 中转有回应，公司服务器没回应
)

// Status 给界面看的。
type Status struct {
	Phase  Phase `json:"phase"`
	EverOK bool  `json:"everOk"` // 这次打开以后连上过没有
}

const (
	tick          = 2 * time.Second
	probeTimeout  = 5 * time.Second
	probeWhenOK   = 8 * time.Second // 通着而且没人用的时候，隔这么久探一次
	probeWhenDown = 3 * time.Second
	connectGrace  = 12 * time.Second // 刚打开，这么久以内算「正在连」
	retryGrace    = 20 * time.Second // 刚断，这么久以内只说「正在重连」
	rebuildFirst  = 30 * time.Second // 中转一直没回应，这么久以后把通道拆了重开
	rebuildMax    = 2 * time.Minute
	relayFresh    = 45 * time.Second // 这么久以内收到过中转的包，就算中转是通的
	dialTimeout   = 6 * time.Second
)

// Manager 管着一条通道：开、探测通不通、断了重开。同一时间只有一把钥匙在用。
type Manager struct {
	OnChange func(Status) // 状态变了就叫一次（在自己的协程里）

	mu          sync.Mutex
	conf        *wgconf.Conf
	target      netip.AddrPort
	tun         *Tunnel
	gen         int // 换钥匙、重开通道就加一，过期的探测结果不算数
	status      Status
	lastOK      time.Time
	failSince   time.Time // 从什么时候开始不通的
	fails       int
	lastRx      uint64    // 上次看时已经从中转收到多少字节
	lastRxAt    time.Time // 最近一次看到中转有包过来
	lastProbe   time.Time
	lastRebuild time.Time
	rebuildWait time.Duration
	openErr     error

	probing atomic.Bool
	kick    chan struct{}
}

// NewManager 建一个还没有钥匙的。
func NewManager() *Manager {
	return &Manager{status: Status{Phase: NeedKey}, kick: make(chan struct{}, 1)}
}

// Status 现在的状态。
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.status
}

// Target 现在要连的公司服务器地址。
func (m *Manager) Target() netip.AddrPort {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.target
}

// Use 换一把钥匙（conf 为空就是不用了），马上开始连。
func (m *Manager) Use(conf *wgconf.Conf, target netip.AddrPort) {
	m.mu.Lock()
	old := m.tun
	m.tun = nil
	m.conf, m.target = conf, target
	m.gen++
	now := time.Now()
	m.lastOK, m.failSince, m.fails = time.Time{}, now, 0
	m.lastRx, m.lastRxAt = 0, time.Time{}
	m.lastProbe, m.lastRebuild, m.rebuildWait, m.openErr = time.Time{}, now, rebuildFirst, nil
	changed := m.setPhase(m.derive(now), false)
	m.mu.Unlock()
	if old != nil {
		go old.Close()
	}
	m.notify(changed)
	m.wake()
}

// Reconnect 用户点了「重新连接」：把通道拆了重开。
func (m *Manager) Reconnect() {
	m.mu.Lock()
	if m.conf == nil {
		m.mu.Unlock()
		return
	}
	old := m.tun
	m.tun = nil
	m.gen++
	m.lastRebuild, m.rebuildWait = time.Now(), rebuildFirst
	m.lastProbe = time.Time{}
	m.lastRx = 0
	m.mu.Unlock()
	if old != nil {
		go old.Close()
	}
	m.wake()
}

func (m *Manager) wake() {
	select {
	case m.kick <- struct{}{}:
	default:
	}
}

// ErrNoTunnel 现在没有通道可用。
var ErrNoTunnel = errors.New("通道还没连上")

// Dial 经通道连公司服务器。addr 不管写的是什么，连的都是公司服务器。
func (m *Manager) Dial(ctx context.Context, _, _ string) (net.Conn, error) {
	m.mu.Lock()
	t, target, gen := m.tun, m.target, m.gen
	m.mu.Unlock()
	if t == nil {
		return nil, ErrNoTunnel
	}
	dctx, cancel := context.WithTimeout(ctx, dialTimeout)
	c, err := t.Dial(dctx, target)
	cancel()
	if err != nil {
		if ctx.Err() == nil { // 不是页面自己取消的
			m.report(gen, false)
		}
		return nil, err
	}
	m.report(gen, true)
	return c, nil
}

// ReportOK 公司服务器刚回了话（转发的请求有了回应）。
func (m *Manager) ReportOK() {
	m.mu.Lock()
	gen := m.gen
	m.mu.Unlock()
	m.report(gen, true)
}

func (m *Manager) report(gen int, ok bool) {
	m.mu.Lock()
	if gen != m.gen || m.conf == nil {
		m.mu.Unlock()
		return
	}
	now := time.Now()
	if ok {
		m.lastOK, m.fails = now, 0
		m.rebuildWait = rebuildFirst
	} else {
		if m.fails == 0 {
			m.failSince = now
		}
		m.fails++
	}
	changed := m.setPhase(m.derive(now), ok)
	m.mu.Unlock()
	m.notify(changed)
	if !ok {
		m.wake()
	}
}

// derive 按现在知道的算出状态。要拿着锁叫。
func (m *Manager) derive(now time.Time) Phase {
	if m.conf == nil {
		return NeedKey
	}
	if m.fails == 0 && !m.lastOK.IsZero() {
		return OK
	}
	failing := now.Sub(m.failSince)
	if !m.status.EverOK && m.lastOK.IsZero() && failing < connectGrace {
		return Connecting
	}
	if failing < retryGrace && m.status.EverOK {
		return Retrying
	}
	// 不通以后还一直收得到中转的包：中转是通的，是公司服务器那头没回应
	relayAlive := m.lastRxAt.After(m.failSince) && now.Sub(m.lastRxAt) < relayFresh
	if m.openErr == nil && relayAlive {
		return ServerDown
	}
	return RelayDown
}

func (m *Manager) setPhase(p Phase, ok bool) bool {
	everOK := m.status.EverOK || ok
	if m.conf == nil {
		everOK = false
	}
	if p == m.status.Phase && everOK == m.status.EverOK {
		return false
	}
	m.status = Status{Phase: p, EverOK: everOK}
	return true
}

func (m *Manager) notify(changed bool) {
	if changed && m.OnChange != nil {
		m.OnChange(m.Status())
	}
}

// Run 一直转到 ctx 结束：开通道、探测、断了重开。
func (m *Manager) Run(ctx context.Context) {
	timer := time.NewTicker(tick)
	defer timer.Stop()
	for {
		m.step(ctx)
		select {
		case <-ctx.Done():
			m.mu.Lock()
			t := m.tun
			m.tun = nil
			m.mu.Unlock()
			if t != nil {
				t.Close()
			}
			return
		case <-timer.C:
		case <-m.kick:
		}
	}
}

func (m *Manager) step(ctx context.Context) {
	m.mu.Lock()
	if m.conf == nil {
		m.mu.Unlock()
		return
	}
	now := time.Now()
	conf, gen := m.conf, m.gen

	// 中转一直没回应：把通道拆了重开（换了网络、电脑睡过一觉以后，旧的那条可能已经废了）。间隔越来越长，最长两分钟一次
	if m.tun != nil && m.status.Phase == RelayDown && now.Sub(m.lastRebuild) >= m.rebuildWait {
		old := m.tun
		m.tun = nil
		m.gen++
		gen = m.gen
		m.lastRebuild = now
		m.lastRx = 0
		if m.rebuildWait *= 2; m.rebuildWait > rebuildMax {
			m.rebuildWait = rebuildMax
		}
		go old.Close()
	}
	need := m.tun == nil
	m.mu.Unlock()

	if need {
		octx, cancel := context.WithTimeout(ctx, 8*time.Second)
		t, err := Open(octx, conf)
		cancel()
		m.mu.Lock()
		if gen != m.gen {
			m.mu.Unlock()
			if t != nil {
				t.Close()
			}
			return
		}
		m.openErr = err
		if err != nil {
			Logf("开通道没成：%v", err)
			if m.fails == 0 {
				m.failSince = now
			}
			m.fails++
			changed := m.setPhase(m.derive(time.Now()), false)
			m.mu.Unlock()
			m.notify(changed)
			return
		}
		m.tun = t
		m.lastRx = 0
		m.lastProbe = time.Time{}
		m.mu.Unlock()
	}

	m.mu.Lock()
	t := m.tun
	ok := m.status.Phase == OK
	wait := probeWhenDown
	if ok {
		wait = probeWhenOK
	}
	due := now.Sub(m.lastProbe) >= wait && (!ok || now.Sub(m.lastOK) >= probeWhenOK)
	if t != nil {
		m.mu.Unlock()
		st := t.Stats() // 不拿着锁去问通道
		m.mu.Lock()
		if t == m.tun && st.Rx > m.lastRx {
			m.lastRx, m.lastRxAt = st.Rx, now
		}
	}
	changed := m.setPhase(m.derive(now), false)
	if due {
		m.lastProbe = now
	}
	target := m.target
	m.mu.Unlock()
	m.notify(changed)

	if t != nil && due && m.probing.CompareAndSwap(false, true) {
		go func() {
			defer m.probing.Store(false)
			pctx, cancel := context.WithTimeout(ctx, probeTimeout)
			c, err := t.Dial(pctx, target)
			cancel()
			if err == nil {
				c.Close()
			}
			if ctx.Err() == nil {
				m.report(gen, err == nil)
			}
		}()
	}
}
