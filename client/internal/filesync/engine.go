package filesync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	againAfter  = 5 * time.Second  // 这一轮没对齐，隔多久再来一轮
	maxSpin     = 10               // 连着这么多轮没对齐又没进展，就不追着跑了，回到平时的节奏
	scanEvery   = 8 * time.Second  // 多久看一眼电脑上的文件夹
	fullEvery   = 30 * time.Second // 多久和服务器对一遍
	backoffMax  = 2 * time.Minute  // 连不上时最长多久再试
	maxTries    = 3                // 同一个文件被服务器拒绝几次以后不再自己试
	emptyDirAge = 30 * time.Second // 电脑上新建的空文件夹过多久才在服务器上建（刚建的多半马上要改名）
	// RootName 同步文件夹的名字
	RootName = "RTQEN资料夹"
)

// Top 是界面上「同步哪些文件夹」里的一行。
type Top struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Files  int    `json:"files"`
	Picked bool   `json:"picked"`
}

// Progress 正在传的那个文件。
type Progress struct {
	Path  string `json:"path"`
	Up    bool   `json:"up"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
}

// Confirm 要删的太多，停下来等用户说话。
type Confirm struct {
	Remote int      `json:"remote"` // 电脑上没了、要把服务器上的放进「最近删除」的
	Local  int      `json:"local"`  // 服务器上没了、要把电脑上的放进回收站的
	Names  []string `json:"names"`
	keys   map[string]bool
}

// Status 是给界面看的。
type Status struct {
	Phase       string     `json:"phase"` // off / need_login / paused / no_root / syncing / ok / confirm / error
	Text        string     `json:"text"`
	Detail      string     `json:"detail"`
	User        string     `json:"user"`
	Approver    string     `json:"approver"`
	AutoApprove bool       `json:"autoApprove"`
	Root        string     `json:"root"`
	Enabled     bool       `json:"enabled"`
	Paused      bool       `json:"paused"`
	Tops        []Top      `json:"tops"`
	RootFiles   bool       `json:"rootFiles"`
	RootCount   int        `json:"rootCount"`
	Skipped     []Skipped  `json:"skipped"`
	Log         []LogItem  `json:"log"`
	Current     *Progress  `json:"current"`
	Confirm     *Confirm   `json:"confirm"`
	Tracked     int        `json:"tracked"`
	LastOK      int64      `json:"lastOk"`
}

type fail struct {
	n      int
	sig    string
	reason string
	detail string
}

// Engine 是同步本身。一个软件里只有一个。
type Engine struct {
	// Dir 放同步设置的文件夹（软件自己的文件夹）。
	Dir string
	// Who 问公司服务器现在登录的是谁。没登录返回 ErrAuth。
	Who func(ctx context.Context) (Me, error)
	// Open 给某个人的资料夹。
	Open func(userID string) Remote
	// Trash 把电脑上的一个文件放进回收站。
	Trash func(path string) error
	// AuthLost 公司服务器说登录状态不能用了（可以不设）。
	AuthLost func()
	Logf  func(format string, args ...any)

	run sync.Mutex // 一轮同步、改设置，同一时刻只做一件

	mu       sync.Mutex
	st       *State
	me       Me
	known    bool // me 是不是问到了
	phase    string
	text     string
	detail   string
	tops     []Top
	rootCnt  int
	skipped  []Skipped
	cur      *Progress
	confirm  *Confirm
	approved map[string]bool
	stop     context.CancelFunc // 打断正在跑的这一轮

	prev     map[string]Local
	missing  map[string]bool // 上一轮就已经不在电脑上的文件：连着两轮都不在才当成删了
	fails    map[string]*fail
	lastScan time.Time
	lastFull time.Time
	lastWho  time.Time
	lastTops time.Time
	lastSeen time.Time // 界面上次来问是什么时候
	again    bool      // 这一轮没对齐，过几秒再来一轮
	kick     bool      // 马上来一轮
	spin     int       // 连着多少轮「没对齐又没进展」
	clear    bool      // 用户点了「再试一次」
	errs     int
	wake     chan struct{}
}

// New 建一个同步。
func New(dir string) *Engine {
	return &Engine{Dir: dir, Logf: func(string, ...any) {}, phase: "need_login", fails: map[string]*fail{},
		wake: make(chan struct{}, 1), Trash: func(string) error { return errors.New("这台电脑上不会放回收站") }}
}

// Kick 让同步马上看一遍。
func (e *Engine) Kick() {
	e.mu.Lock()
	e.kick = true
	e.mu.Unlock()
	select {
	case e.wake <- struct{}{}:
	default:
	}
}

// AuthChanged 登录状态变了（登录、退出、换了人）：重新问一遍是谁。
func (e *Engine) AuthChanged() {
	e.mu.Lock()
	e.known = false
	e.lastWho = time.Time{}
	if e.stop != nil {
		e.stop()
	}
	e.mu.Unlock()
	e.Kick()
}

func (e *Engine) set(phase, text, detail string) {
	e.mu.Lock()
	e.phase, e.text, e.detail = phase, text, detail
	e.mu.Unlock()
}

// Status 现在的样子。
func (e *Engine) Status() Status {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.lastSeen = time.Now()
	s := Status{Phase: e.phase, Text: e.text, Detail: e.detail, User: e.me.Name, Approver: e.me.ApproverName,
		AutoApprove: e.me.AutoApprove, Tops: append([]Top{}, e.tops...), RootCount: e.rootCnt,
		Skipped: append([]Skipped{}, e.skipped...), Log: []LogItem{}}
	if e.cur != nil {
		c := *e.cur
		s.Current = &c
	}
	if e.confirm != nil {
		c := *e.confirm
		s.Confirm = &c
	}
	if !e.known {
		s.Phase, s.Text = "need_login", "登录公司系统以后才能同步"
		return s
	}
	if st := e.st; st != nil {
		s.Root, s.Enabled, s.Paused, s.RootFiles, s.Tracked, s.LastOK = st.Root, st.Enabled, st.Paused, st.RootFiles, len(st.Files), st.LastOK
		for i := len(st.Log) - 1; i >= 0 && len(s.Log) < 50; i-- {
			s.Log = append(s.Log, st.Log[i])
		}
		for i := range s.Tops {
			for _, p := range st.Picks {
				if p.ID == s.Tops[i].ID {
					s.Tops[i].Picked = true
				}
			}
		}
		switch {
		case !st.Enabled:
			s.Phase, s.Text, s.Detail = "off", "本地同步没有开", ""
		case st.Paused:
			s.Phase, s.Text, s.Detail = "paused", "同步暂停了", ""
		}
	}
	return s
}

// Run 一直跑到 ctx 结束。
func (e *Engine) Run(ctx context.Context) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-e.wake:
		}
		e.Tick(ctx)
	}
}

// Tick 看看现在该不该同步一轮；该的话就做。
func (e *Engine) Tick(ctx context.Context) {
	e.run.Lock()
	defer e.run.Unlock()
	now := time.Now()

	e.mu.Lock()
	known := e.known
	wait := 15 * time.Second
	if e.errs > 0 {
		wait = backoff(e.errs)
	}
	due := now.Sub(e.lastWho) >= wait
	e.mu.Unlock()
	if !known {
		if !due {
			return
		}
		e.mu.Lock()
		e.lastWho = now
		e.mu.Unlock()
		me, err := e.Who(ctx)
		if err != nil {
			if !errors.Is(err, ErrAuth) {
				e.Logf("同步：问不到现在登录的是谁：%v", err)
			}
			return
		}
		e.mu.Lock()
		e.me, e.known = me, true
		if e.st == nil || e.st.UserID != me.ID {
			e.st = loadState(e.Dir, me.ID)
			e.prev, e.fails, e.confirm, e.approved, e.skipped, e.tops, e.missing = nil, map[string]*fail{}, nil, nil, nil, nil, nil
			e.lastFull, e.lastTops = time.Time{}, time.Time{}
		}
		e.kick = true
		e.phase, e.text, e.detail = "syncing", "正在和服务器对一遍…", ""
		e.mu.Unlock()
		e.Logf("同步：现在登录的是 %s", me.Name)
	}

	e.mu.Lock()
	st := e.st
	ready := st != nil && st.Enabled && !st.Paused
	every := fullEvery
	if e.errs > 0 {
		every = backoff(e.errs)
	}
	full := e.kick || now.Sub(e.lastFull) >= every || (e.again && now.Sub(e.lastFull) >= againAfter)
	scan := now.Sub(e.lastScan) >= scanEvery
	lost := e.phase == "no_root"
	prev := e.prev
	watched := now.Sub(e.lastSeen) < 10*time.Second && now.Sub(e.lastTops) >= 15*time.Second
	if e.clear {
		e.clear, e.fails = false, map[string]*fail{}
	}
	e.mu.Unlock()
	if !ready {
		// 没开同步时，界面开着就把服务器上有哪些文件夹问回来（给用户勾选）
		if st != nil && watched {
			e.mu.Lock()
			e.lastTops = now
			e.mu.Unlock()
			e.loadTops(ctx, st)
		}
		return
	}
	if !full && scan {
		// 只看一眼电脑上的文件夹：有变化就马上同步一轮，不用等到点
		e.mu.Lock()
		e.lastScan = now
		e.mu.Unlock()
		if _, ok := readMarker(st.Root); ok {
			// 同步文件夹回来了（移动硬盘接上了）：马上接着同步
			if tree, err := Scan(st.Root, e.scope(st, nil), st.RootFiles); lost || (err == nil && !sameFiles(tree.Files, prev)) {
				full = true
			}
		}
	}
	if !full {
		return
	}
	e.mu.Lock()
	e.again, e.kick = false, false
	e.lastFull, e.lastScan, e.lastTops = now, now, now
	cctx, cancel := context.WithCancel(ctx)
	e.stop = cancel
	e.mu.Unlock()
	err := e.cycle(cctx, st)
	cancel()
	e.mu.Lock()
	e.stop = nil
	e.cur = nil
	switch {
	case err == nil:
		e.errs = 0
	case errors.Is(err, ErrAuth):
		e.known = false
		e.lastWho = time.Now()
		if e.AuthLost != nil {
			go e.AuthLost()
		}
	case errors.Is(err, errNoRoot):
	case ctx.Err() != nil || errors.Is(err, context.Canceled):
		e.kick = true // 被改设置打断的：改完马上重来
	default:
		e.errs++
		e.phase, e.text, e.detail = "error", "现在同步不了，等会自动再试", err.Error()
		e.Logf("同步：这一轮没做完：%v", err)
	}
	e.mu.Unlock()
	st.save(e.Dir)
}

func backoff(errs int) time.Duration {
	d := fullEvery << min(errs, 3)
	if d > backoffMax {
		d = backoffMax
	}
	return d
}

func sameFiles(a, b map[string]Local) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

var errNoRoot = errors.New("找不到同步文件夹")

// scope 这一轮电脑上要看哪些最外层文件夹：勾选的，加上「上次同步好的样子」里出现过的（服务器上改了名的旧文件夹还得看）。
func (e *Engine) scope(st *State, extra []string) []string {
	seen := map[string]string{}
	add := func(name string) {
		if name != "" {
			if _, ok := seen[Key(name)]; !ok {
				seen[Key(name)] = name
			}
		}
	}
	for _, p := range st.Picks {
		add(p.Name)
	}
	for _, n := range extra {
		add(n)
	}
	for _, f := range st.Files {
		if i := strings.Index(f.Path, "/"); i >= 0 {
			add(f.Path[:i])
		}
	}
	for k := range st.Folders {
		if t := topOf(k); t != "" {
			add(t)
		} else {
			add(k)
		}
	}
	out := make([]string, 0, len(seen))
	for _, v := range seen {
		out = append(out, v)
	}
	sort.Strings(out)
	return out
}

type remoteTree struct {
	folders []RFolder
	path    map[string]string // 文件夹编号 → 路径
	tops    []RFolder
}

func buildTree(folders []RFolder) remoteTree {
	t := remoteTree{folders: folders, path: map[string]string{}}
	byID := map[string]RFolder{}
	for _, f := range folders {
		byID[f.ID] = f
	}
	for _, f := range folders {
		parts := []string{}
		ok := true
		for cur, n := f, 0; ; n++ {
			parts = append([]string{cur.Name}, parts...)
			if cur.ParentID == "" {
				break
			}
			next, has := byID[cur.ParentID]
			if !has || n > maxDepth {
				ok = false
				break
			}
			cur = next
		}
		if ok {
			t.path[f.ID] = strings.Join(parts, "/")
		}
		if f.ParentID == "" {
			t.tops = append(t.tops, f)
		}
	}
	return t
}

// cycle 是一轮同步。出错就整轮停下，什么都不多做（尤其不删东西）。
func (e *Engine) cycle(ctx context.Context, st *State) error {
	now := time.Now()
	r := e.Open(st.UserID)

	if m, ok := readMarker(st.Root); !ok || m.UserID != st.UserID {
		e.set("no_root", "找不到同步文件夹", "原来的同步文件夹（"+st.Root+"）不见了，或者不是原来那个。同步停下了，两边的文件都没有动。文件夹在移动硬盘上的话接上就好；真的不要了就重新选一个。")
		return errNoRoot
	}
	e.mu.Lock()
	if e.phase != "syncing" && e.phase != "ok" && e.phase != "confirm" {
		e.phase, e.text, e.detail = "syncing", "正在和服务器对一遍…", ""
	}
	e.mu.Unlock()

	// ── 服务器上现在的样子 ──
	folders, err := r.Folders(ctx)
	if err != nil {
		return err
	}
	rt := buildTree(folders)
	topByID := map[string]RFolder{}
	topByKey := map[string]RFolder{}
	for _, f := range rt.tops {
		topByID[f.ID] = f
		topByKey[Key(f.Name)] = f
	}
	// 勾选的文件夹在服务器上改了名：跟着改
	for i, p := range st.Picks {
		if f, ok := topByID[p.ID]; ok {
			st.Picks[i].Name = f.Name
		}
	}
	// 电脑上最外层新建的文件夹：在服务器上也建一个，算作勾选
	localTops, err := TopDirs(st.Root)
	if err != nil {
		return err
	}
	for _, name := range localTops {
		k := Key(name)
		if _, ok := topByKey[k]; ok {
			continue
		}
		if _, was := st.Folders[k]; was || len([]rune(name)) > maxFolderName {
			continue
		}
		if !e.dirReady(st.Root, name, now) {
			continue
		}
		if f := e.fails["dir|"+k]; f != nil && f.n >= maxTries {
			continue
		}
		f, err := r.CreateFolder(ctx, "", name)
		if err != nil {
			if rejected(err) {
				e.bump("dir|"+k, err)
				continue
			}
			return err
		}
		if f.Name != name {
			if os.Rename(abs(st.Root, name), abs(st.Root, f.Name)) != nil {
				continue
			}
		}
		rt.folders = append(rt.folders, f)
		rt.tops = append(rt.tops, f)
		rt.path[f.ID] = f.Name
		topByID[f.ID], topByKey[Key(f.Name)] = f, f
		st.Picks = append(st.Picks, Pick{ID: f.ID, Name: f.Name})
		st.Folders[Key(f.Name)] = f.ID
		st.log(now.Unix(), f.Name, "电脑上新建的文件夹，服务器上也建了")
	}

	picked := map[string]bool{}
	for _, p := range st.Picks {
		if _, ok := topByID[p.ID]; ok {
			picked[Key(p.Name)] = true
		}
	}
	var skipped []Skipped
	remoteHeld := map[string]bool{}
	remoteDirs := map[string]RFolder{} // 认路径用的 → 文件夹
	dirPath := map[string]string{}     // 认路径用的 → 显示用的
	for _, f := range rt.folders {
		p, ok := rt.path[f.ID]
		if !ok || !picked[topOrSelf(Key(p))] {
			continue
		}
		bad := ""
		for _, seg := range strings.Split(p, "/") {
			if b := badName(seg); b != "" {
				bad = b
			}
		}
		if bad != "" {
			skipped = append(skipped, Skipped{p, "名字在这台电脑上用不了", bad + "。在网页上改个名字就能同步"})
			remoteHeld[Key(p)] = true
			continue
		}
		remoteDirs[Key(p)] = f
		dirPath[Key(p)] = p
	}
	heldUnder := func(k string) bool {
		for h := range remoteHeld {
			if under(k, h) {
				return true
			}
		}
		return false
	}
	remote := map[string]RFile{}
	counts := map[string]int{} // 每个最外层文件夹里一共多少个文件
	list := func(folderID, dir string) error {
		files, err := r.Files(ctx, folderID)
		if err != nil {
			return err
		}
		for _, f := range files {
			name := f.Path
			if dir != "" {
				f.Path = dir + "/" + name
			}
			k := Key(f.Path)
			switch b := badName(name); {
			case b != "":
				skipped = append(skipped, Skipped{f.Path, "名字在这台电脑上用不了", b + "。在网页上改个名字就能同步"})
				remoteHeld[k] = true
			case f.Size > MaxFile:
				skipped = append(skipped, Skipped{f.Path, "超过 512 MB", "单个文件最大 512 MB，这份 " + sizeText(f.Size) + "，没下载"})
				remoteHeld[k] = true
			default:
				if _, dup := remote[k]; dup {
					remoteHeld[k] = true
					continue
				}
				remote[k] = f
			}
		}
		return nil
	}
	for k, f := range remoteDirs {
		if heldUnder(k) {
			continue
		}
		if err := list(f.ID, dirPath[k]); err != nil {
			return err
		}
	}
	rootCount := 0
	if st.RootFiles {
		if err := list("", ""); err != nil {
			return err
		}
		for k := range remote {
			if !strings.Contains(k, "/") {
				rootCount++
			}
		}
	}
	for _, f := range rt.folders {
		if p, ok := rt.path[f.ID]; ok {
			counts[topOrSelf(Key(p))] += f.Files
		}
	}
	tops := make([]Top, 0, len(rt.tops))
	for _, f := range rt.tops {
		tops = append(tops, Top{ID: f.ID, Name: f.Name, Files: counts[Key(f.Name)]})
	}
	sort.Slice(tops, func(i, j int) bool { return tops[i].Name < tops[j].Name })
	e.mu.Lock()
	e.tops = tops
	if st.RootFiles {
		e.rootCnt = rootCount
	}
	e.mu.Unlock()

	// ── 电脑上现在的样子 ──
	tree, err := Scan(st.Root, e.scope(st, nil), st.RootFiles)
	if err != nil {
		return err
	}
	if _, ok := readMarker(st.Root); !ok {
		return errNoRoot // 扫到一半文件夹被拔掉了
	}
	skipped = append(skipped, tree.Skipped...)
	e.mu.Lock()
	prev := e.prev
	e.prev = tree.Files
	e.mu.Unlock()

	again := false
	held := map[string]bool{}
	hashes := map[string]string{}
	changedSet := map[string]bool{}
	for k, l := range tree.Files {
		s := st.Files[k]
		if s != nil && s.Size == l.Size && s.MTime == l.MTime {
			continue
		}
		// 还在写的文件先不动：连着两次看大小和时间都没变才算写完了
		if p, ok := prev[k]; !ok || p != l {
			held[k], again = true, true
			continue
		}
		if s == nil {
			continue
		}
		h, err := hashFile(abs(st.Root, l.Path))
		if err != nil {
			held[k] = true
			skipped = append(skipped, Skipped{l.Path, "打不开", "可能正被别的软件开着。能打开以后会自动同步"})
			continue
		}
		hashes[k] = h
		if h == s.Hash {
			s.MTime = l.MTime // 只是时间变了，内容没变
		} else {
			changedSet[k] = true
		}
	}
	isHeld := func(k string) bool {
		return held[k] || tree.IsHeld(k) || remoteHeld[k] || heldUnder(k)
	}
	stateV, localV, remoteV := map[string]*FileState{}, map[string]Local{}, map[string]RFile{}
	for k, v := range st.Files {
		if !isHeld(k) {
			stateV[k] = v
		}
	}
	for k, v := range tree.Files {
		if !isHeld(k) {
			localV[k] = v
		}
	}
	for k, v := range remote {
		if !isHeld(k) {
			remoteV[k] = v
		}
	}
	actions := Plan(stateV, localV, remoteV,
		func(k string) bool { return changedSet[k] },
		func(k string) (string, bool) {
			if h, ok := hashes[k]; ok {
				return h, true
			}
			h, err := hashFile(abs(st.Root, localV[k].Path))
			if err != nil {
				return "", false
			}
			hashes[k] = h
			return h, true
		})

	// ── 文件夹：两边互相补上 ──
	keys := sortedKeys(remoteDirs)
	sort.SliceStable(keys, func(i, j int) bool { return strings.Count(keys[i], "/") < strings.Count(keys[j], "/") })
	var remoteOnly []string
	for _, k := range keys {
		if heldUnder(k) {
			continue
		}
		if _, ok := tree.Dirs[k]; ok {
			st.Folders[k] = remoteDirs[k].ID
			continue
		}
		if st.Folders[k] == remoteDirs[k].ID {
			remoteOnly = append(remoteOnly, k) // 电脑上把这个文件夹删了
			continue
		}
		if err := os.MkdirAll(abs(st.Root, dirPath[k]), 0o755); err != nil {
			return err
		}
		st.Folders[k] = remoteDirs[k].ID
	}
	lkeys := sortedKeys(tree.Dirs)
	sort.SliceStable(lkeys, func(i, j int) bool { return strings.Count(lkeys[i], "/") < strings.Count(lkeys[j], "/") })
	var localOnly []string
	for _, k := range lkeys {
		if _, ok := remoteDirs[k]; ok || isHeld(k) {
			continue
		}
		if _, was := st.Folders[k]; was {
			localOnly = append(localOnly, k) // 服务器上把这个文件夹删了（或者改了名）
			continue
		}
		parent := parentOf(k)
		if parent == "" {
			continue // 最外层的上面已经办过
		}
		pf, ok := remoteDirs[parent]
		if !ok || !e.dirReady(st.Root, tree.Dirs[k], now) {
			again = again || ok
			continue
		}
		if f := e.fails["dir|"+k]; f != nil && f.n >= maxTries {
			skipped = append(skipped, Skipped{tree.Dirs[k], "文件夹建不上", f.detail})
			continue
		}
		f, err := r.CreateFolder(ctx, pf.ID, baseOf(tree.Dirs[k]))
		if err != nil {
			if rejected(err) {
				e.bump("dir|"+k, err)
				continue
			}
			return err
		}
		p := dirPath[parent] + "/" + f.Name
		if Key(p) != k {
			if os.Rename(abs(st.Root, tree.Dirs[k]), abs(st.Root, p)) != nil {
				continue
			}
			again = true
		}
		remoteDirs[Key(p)], dirPath[Key(p)] = f, p
		st.Folders[Key(p)] = f.ID
	}
	folderID := func(rel string) (string, bool) {
		parent := parentOf(rel)
		if parent == "" {
			return "", true
		}
		f, ok := remoteDirs[Key(parent)]
		return f.ID, ok
	}

	// ── 要删的太多：先停下来问 ──
	var dels []Action
	for _, a := range actions {
		if a.IsDelete() {
			dels = append(dels, a)
		}
	}
	// 电脑上的文件要连着两轮都不在，才当成删了：Word、Excel 保存时会把原文件挪开一下再放回来，那一瞬间不能算
	wasMissing := e.missing
	missing := map[string]bool{}
	for _, a := range actions {
		if a.Kind == DeleteRemote {
			missing[Key(a.Path)] = true
			if !wasMissing[Key(a.Path)] {
				again = true
			}
		}
	}
	e.missing = missing
	e.mu.Lock()
	holdDeletes := again // 有文件还没写完时先不删：可能是正在改名
	e.confirm = nil
	if limit := max(10, len(st.Files)*3/10); len(dels) > limit {
		ok := e.approved != nil
		for _, a := range dels {
			ok = ok && e.approved[Key(a.Path)]
		}
		if !ok {
			c := &Confirm{keys: map[string]bool{}}
			for _, a := range dels {
				c.keys[Key(a.Path)] = true
				if a.Kind == DeleteRemote {
					c.Remote++
				} else {
					c.Local++
				}
				if len(c.Names) < 8 {
					c.Names = append(c.Names, a.Path)
				}
			}
			e.confirm = c
			holdDeletes = true
		}
	}
	confirming := e.confirm != nil
	e.mu.Unlock()

	// ── 一件一件做 ──
	order := map[Kind]int{Forget: 0, MoveLocal: 1, MoveRemote: 2, Download: 3, Adopt: 4, Conflict: 5, Upload: 6, UploadVer: 7, TrashLocal: 8, DeleteRemote: 9}
	sort.SliceStable(actions, func(i, j int) bool { return order[actions[i].Kind] < order[actions[j].Kind] })
	x := &exec{e: e, st: st, r: r, ctx: ctx, tree: tree, remote: remoteV, folderID: folderID, now: now}
	saved := time.Now()
	for _, a := range actions {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// 做到一半软件被关掉的话，已经传好的要记得住：隔几秒存一次
		if x.touched && time.Since(saved) > 5*time.Second {
			st.save(e.Dir)
			saved = time.Now()
		}
		if a.IsDelete() && holdDeletes {
			continue
		}
		fk, sig := failKey(a, tree)
		if f := e.fails[fk]; f != nil && f.sig == sig && f.n >= maxTries {
			skipped = append(skipped, Skipped{a.Path, f.reason, f.detail})
			continue
		}
		err := x.do(a)
		var sk *skipErr
		switch {
		case err == nil:
			delete(e.fails, fk)
		case errors.As(err, &sk):
			if sk.retry {
				again = true
			} else {
				skipped = append(skipped, Skipped{a.Path, sk.reason, sk.detail})
				if sk.final {
					e.fails[fk] = &fail{n: maxTries, sig: sig, reason: sk.reason, detail: sk.detail}
				}
			}
		case errors.Is(err, ErrAuth) || !rejected(err):
			return err
		default:
			f := e.fails[fk]
			if f == nil || f.sig != sig {
				f = &fail{sig: sig}
				e.fails[fk] = f
			}
			f.n++
			f.reason, f.detail = "服务器没收", err.Error()
			var ae *APIError
			if errors.As(err, &ae) && ae.Code == "FILE_TOO_LARGE" {
				f.n, f.reason = maxTries, "文件太大"
			}
			if f.n >= maxTries {
				skipped = append(skipped, Skipped{a.Path, f.reason, f.detail})
			} else {
				again = true
			}
			e.Logf("同步：%s 没成：%v", a.Path, err)
		}
	}
	if !holdDeletes {
		e.mu.Lock()
		e.approved = nil
		e.mu.Unlock()
	}

	// ── 空了的文件夹收掉 ──
	if !holdDeletes && !x.touched {
		// 服务器上删掉的文件夹：电脑上那个空了就拿掉（里面还有没同步的文件就留着，下一轮当新文件夹传上去）
		for i := len(localOnly) - 1; i >= 0; i-- {
			k := localOnly[i]
			dir := abs(st.Root, tree.Dirs[k])
			for _, junk := range []string{".DS_Store", "Thumbs.db", "desktop.ini"} {
				os.Remove(filepath.Join(dir, junk))
			}
			if os.Remove(dir) == nil || !exists(dir) || hasFilesUnder(tree, k) {
				delete(st.Folders, k)
			}
		}
		// 电脑上删掉的文件夹：服务器上那个里面已经没有文件了才删
		for i := len(remoteOnly) - 1; i >= 0; i-- {
			k := remoteOnly[i]
			busy := false
			for rk := range remote {
				busy = busy || under(rk, k)
			}
			for rk := range remoteHeld {
				busy = busy || under(rk, k)
			}
			for dk := range remoteDirs {
				busy = busy || (dk != k && under(dk, k) && st.Folders[dk] != "")
			}
			if busy || exists(abs(st.Root, dirPath[k])) {
				continue
			}
			if err := r.DeleteFolder(ctx, remoteDirs[k].ID); err != nil && !rejected(err) {
				return err
			}
			delete(st.Folders, k)
			st.log(now.Unix(), dirPath[k], "电脑上删了这个文件夹，服务器上的也删了")
		}
		// 服务器上整个删掉的勾选文件夹：电脑上那个也没了以后，从勾选里拿掉
		keep := st.Picks[:0]
		for _, p := range st.Picks {
			_, live := topByID[p.ID]
			_, pending := st.Folders[Key(p.Name)]
			if live || (pending && st.Folders[Key(p.Name)] == p.ID) {
				keep = append(keep, p)
			}
		}
		st.Picks = keep
	}

	sort.Slice(skipped, func(i, j int) bool { return skipped[i].Path < skipped[j].Path })
	e.mu.Lock()
	e.skipped = skipped
	if x.touched || !again {
		e.spin = 0
	} else {
		e.spin++
	}
	e.again = x.touched || (again && e.spin <= maxSpin)
	switch {
	case confirming:
		e.phase, e.text, e.detail = "confirm", "要删的文件太多，先停下了", ""
	case again || x.touched:
		e.phase, e.text, e.detail = "syncing", "正在同步…", ""
	default:
		st.LastOK = time.Now().Unix()
		e.phase, e.text, e.detail = "ok", "都同步好了", ""
		if len(skipped) > 0 {
			e.text = fmt.Sprintf("同步好了，有 %d 个没同步", len(skipped))
		}
	}
	e.mu.Unlock()
	return nil
}

func topOrSelf(key string) string {
	if t := topOf(key); t != "" {
		return t
	}
	return key
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func hasFilesUnder(t Tree, dir string) bool {
	for k := range t.Files {
		if under(k, dir) {
			return true
		}
	}
	for k := range t.Held {
		if under(k, dir) {
			return true
		}
	}
	return false
}

// dirReady 电脑上新建的文件夹该不该在服务器上建了：里面有文件，或者已经建了一阵子。
func (e *Engine) dirReady(root, rel string, now time.Time) bool {
	entries, err := os.ReadDir(abs(root, rel))
	if err != nil {
		return false
	}
	for _, d := range entries {
		if !ignored(d.Name()) {
			return true
		}
	}
	st, err := os.Stat(abs(root, rel))
	return err == nil && now.Sub(st.ModTime()) >= emptyDirAge
}

// failKey 记「这个文件试过几次」用的：电脑上的文件变了、服务器上的版本变了，就重新算。
func failKey(a Action, t Tree) (key, sig string) {
	key = fmt.Sprintf("%d|%s", a.Kind, Key(a.Path))
	if l, ok := t.Files[Key(a.Path)]; ok {
		sig = fmt.Sprintf("%d/%d", l.Size, l.MTime)
	}
	if a.Remote != nil {
		sig += "@" + a.Remote.ID
	}
	return
}

// skipErr 这个文件这一轮没同步，不是服务器拒绝的。
type skipErr struct {
	reason, detail string
	retry          bool // 不用告诉用户，下一轮再来
	final          bool // 文件不变就不用再试了
}

func (s *skipErr) Error() string { return s.reason }

type exec struct {
	e        *Engine
	st       *State
	r        Remote
	ctx      context.Context
	tree     Tree
	remote   map[string]RFile
	folderID func(rel string) (string, bool)
	now      time.Time
	touched  bool // 这一轮动过东西：下一轮再对一遍，确认都对上了
}

func (x *exec) log(path, text string) { x.st.log(time.Now().Unix(), path, text) }

func (x *exec) do(a Action) error {
	k := Key(a.Path)
	root := x.st.Root
	switch a.Kind {
	case Forget:
		delete(x.st.Files, k)
		return nil

	case MoveLocal:
		from, to := abs(root, a.From), abs(root, a.Path)
		if exists(to) {
			return &skipErr{retry: true}
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			return &skipErr{reason: "电脑上改不了名", detail: err.Error()}
		}
		if err := os.Rename(from, to); err != nil {
			return &skipErr{reason: "电脑上改不了名", detail: "可能正被别的软件开着。关掉以后会自动改"}
		}
		s := *a.State
		s.Path = a.Path
		delete(x.st.Files, Key(a.From))
		x.st.Files[k] = &s
		x.touched = true
		x.log(a.Path, "服务器上改了名字或位置，电脑上跟着改了（原来是 "+a.From+"）")
		return nil

	case MoveRemote:
		fid, ok := x.folderID(a.Path)
		if !ok {
			return &skipErr{reason: "所在的文件夹服务器上还没有", detail: "文件夹建好以后会自动同步"}
		}
		if err := x.r.MoveFile(x.ctx, a.State.RemoteID, baseOf(a.Path), fid); err != nil {
			return err
		}
		s := *a.State
		s.Path = a.Path
		if l, ok := x.tree.Files[k]; ok {
			s.Size, s.MTime = l.Size, l.MTime
		}
		delete(x.st.Files, Key(a.From))
		x.st.Files[k] = &s
		x.touched = true
		x.log(a.Path, "电脑上改了名字或位置，服务器上跟着改了（原来是 "+a.From+"）")
		return nil

	case Download:
		return x.download(a, "")

	case Adopt:
		l := x.tree.Files[k]
		if l.Size != a.Remote.Size {
			return x.conflict(a, "")
		}
		tmp, hash, err := x.fetch(a)
		if err != nil {
			return err
		}
		mine, err := hashFile(abs(root, l.Path))
		if err != nil {
			os.Remove(tmp)
			return &skipErr{reason: "打不开", detail: "可能正被别的软件开着。能打开以后会自动同步"}
		}
		if mine == hash {
			os.Remove(tmp)
			x.st.Files[k] = &FileState{Path: l.Path, RemoteID: a.Remote.ID, Version: a.Remote.Version, Size: l.Size, MTime: l.MTime, Hash: mine}
			return nil
		}
		return x.conflict(a, tmp+"\x00"+hash)

	case Conflict:
		return x.conflict(a, "")

	case Upload, UploadVer:
		return x.upload(a)

	case TrashLocal:
		l, ok := x.tree.Files[k]
		path := abs(root, a.Path)
		st, err := os.Stat(path)
		if os.IsNotExist(err) {
			delete(x.st.Files, k)
			return nil
		}
		if err != nil || !ok || st.Size() != l.Size || st.ModTime().UnixNano() != l.MTime {
			return &skipErr{retry: true} // 刚刚又动过：下一轮重新看
		}
		if err := x.e.Trash(path); err != nil {
			return &skipErr{reason: "放不进" + TrashName, detail: err.Error()}
		}
		delete(x.st.Files, k)
		x.touched = true
		x.log(a.Path, "服务器上删了，电脑上那份放进了"+TrashName)
		return nil

	case DeleteRemote:
		if exists(abs(root, a.Path)) {
			return &skipErr{retry: true} // 文件又回来了
		}
		err := x.r.DeleteFile(x.ctx, a.State.RemoteID)
		var ae *APIError
		if err != nil && !(errors.As(err, &ae) && ae.Code == "DOC_NOT_FOUND") {
			return err
		}
		delete(x.st.Files, k)
		x.touched = true
		x.log(a.Path, "电脑上删了，服务器上那份放进了「最近删除」")
		// 删的要是「还在等审核的新版本」，服务器上会把原来通过了的旧版本重新显示出来。
		// 用户的意思是这个文件不要了：旧版本也一起放进「最近删除」，不然它下一轮又被下回电脑上。
		version := a.Remote.Version
		for i := 0; i < 20 && version > 1; i++ {
			files, err := x.r.Files(x.ctx, a.Remote.FolderID)
			if err != nil {
				break
			}
			older := ""
			for _, f := range files {
				if strings.EqualFold(f.Path, baseOf(a.Path)) && f.Version < version {
					older, version = f.ID, f.Version
				}
			}
			if older == "" || x.r.DeleteFile(x.ctx, older) != nil {
				break
			}
		}
		return nil
	}
	return nil
}

type counter struct {
	e *Engine
	n int64
}

func (c *counter) Write(p []byte) (int, error) {
	c.n += int64(len(p))
	c.e.mu.Lock()
	if c.e.cur != nil {
		c.e.cur.Done = c.n
	}
	c.e.mu.Unlock()
	return len(p), nil
}

func (x *exec) progress(path string, up bool, total int64) *counter {
	x.e.mu.Lock()
	x.e.cur = &Progress{Path: path, Up: up, Total: total}
	x.e.phase, x.e.text = "syncing", "正在同步…"
	x.e.mu.Unlock()
	return &counter{e: x.e}
}

// fetch 把服务器上的文件下到旁边的临时文件里，返回临时文件和内容指纹。
func (x *exec) fetch(a Action) (tmp, hash string, err error) {
	target := abs(x.st.Root, a.Path)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", "", &skipErr{reason: "电脑上写不进去", detail: err.Error()}
	}
	tmp = filepath.Join(filepath.Dir(target), "."+filepath.Base(target)+partSuffix)
	body, err := x.r.Download(x.ctx, a.Remote.ID)
	if err != nil {
		return "", "", err
	}
	defer body.Close()
	f, err := os.Create(tmp)
	if err != nil {
		return "", "", &skipErr{reason: "电脑上写不进去", detail: err.Error()}
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, h, x.progress(a.Path, false, a.Remote.Size)), body)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		if x.ctx.Err() != nil {
			return "", "", x.ctx.Err()
		}
		return "", "", fmt.Errorf("下载 %s 到一半断了：%w", a.Path, err)
	}
	return tmp, hex.EncodeToString(h.Sum(nil)), nil
}

// download 把服务器上的这一版放到电脑上。got 不空时是已经下好的（临时文件\x00指纹）。
func (x *exec) download(a Action, got string) error {
	k := Key(a.Path)
	target := abs(x.st.Root, a.Path)
	tmp, hash := "", ""
	if got != "" {
		parts := strings.SplitN(got, "\x00", 2)
		tmp, hash = parts[0], parts[1]
	} else {
		var err error
		if tmp, hash, err = x.fetch(a); err != nil {
			return err
		}
	}
	// 下的这会儿电脑上那份要是又动过，就不能盖：下一轮按两边都改了办
	l, had := x.tree.Files[k]
	st, err := os.Stat(target)
	switch {
	case err == nil && (!had || st.Size() != l.Size || st.ModTime().UnixNano() != l.MTime):
		os.Remove(tmp)
		return &skipErr{retry: true}
	case err != nil && !os.IsNotExist(err):
		os.Remove(tmp)
		return &skipErr{reason: "电脑上写不进去", detail: err.Error()}
	}
	if err := os.Rename(tmp, target); err != nil {
		os.Remove(tmp)
		return &skipErr{reason: "电脑上这份换不掉", detail: "可能正被别的软件开着。关掉以后会自动更新"}
	}
	st, err = os.Stat(target)
	if err != nil {
		return &skipErr{retry: true}
	}
	x.st.Files[k] = &FileState{Path: a.Path, RemoteID: a.Remote.ID, Version: a.Remote.Version, Size: st.Size(), MTime: st.ModTime().UnixNano(), Hash: hash}
	x.touched = true
	if a.State != nil && had {
		x.log(a.Path, fmt.Sprintf("服务器上有新的（第 %d 版），电脑上更新了", a.Remote.Version))
	} else {
		x.log(a.Path, "下载到电脑")
	}
	return nil
}

// conflict 两边都改了：电脑上那份改个名字留着，再把服务器上的下下来。
func (x *exec) conflict(a Action, got string) error {
	k := Key(a.Path)
	cleanup := func() {
		if got != "" {
			os.Remove(strings.SplitN(got, "\x00", 2)[0])
		}
	}
	copyRel := copyName(a.Path, func(rel string) bool {
		_, r := x.remote[Key(rel)]
		_, s := x.st.Files[Key(rel)]
		return r || s || exists(abs(x.st.Root, rel))
	})
	if err := os.Rename(abs(x.st.Root, a.Path), abs(x.st.Root, copyRel)); err != nil {
		cleanup()
		return &skipErr{reason: "两边都改了，电脑上那份改不了名", detail: "可能正被别的软件开着。关掉以后会自动处理"}
	}
	delete(x.st.Files, k)
	delete(x.tree.Files, k)
	x.touched = true
	x.log(a.Path, "两边都改了：电脑上那份改名叫「"+baseOf(copyRel)+"」留着，原来的名字换成了服务器上的")
	b := a
	b.State = nil
	return x.download(b, got)
}

func (x *exec) upload(a Action) error {
	k := Key(a.Path)
	path := abs(x.st.Root, a.Path)
	fid, ok := x.folderID(a.Path)
	if !ok {
		return &skipErr{reason: "所在的文件夹服务器上还没有", detail: "文件夹建好以后会自动同步"}
	}
	if isEncrypted(path) {
		return &skipErr{reason: "文件加密了", detail: "被加密软件加过密，没上传。先解密再放进来", final: true}
	}
	f, err := os.Open(path)
	if err != nil {
		return &skipErr{reason: "打不开", detail: "可能正被别的软件开着。能打开以后会自动同步"}
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() == 0 {
		return &skipErr{retry: true}
	}
	replace := ""
	if a.Kind == UploadVer {
		replace = a.State.RemoteID
	}
	h := sha256.New()
	body := io.TeeReader(f, io.MultiWriter(h, x.progress(a.Path, true, st.Size())))
	rf, err := x.r.Upload(x.ctx, fid, replace, baseOf(a.Path), st.Size(), body)
	if err != nil {
		var ae *APIError
		if errors.As(err, &ae) && (ae.Code == "NAME_TAKEN" || ae.Code == "DOC_NOT_FOUND" || ae.Code == "FOLDER_NOT_FOUND") {
			return &skipErr{retry: true} // 服务器那边刚好也变了：下一轮重新对
		}
		return err
	}
	rel := a.Path
	if rf.Path != baseOf(a.Path) && a.Kind == Upload {
		// 服务器把名字改了一点（去掉了不能用的字符之类）：电脑上跟着改，免得下一轮对不上
		want := rf.Path
		if p := parentOf(a.Path); p != "" {
			want = p + "/" + rf.Path
		}
		f.Close()
		if !exists(abs(x.st.Root, want)) && os.Rename(path, abs(x.st.Root, want)) == nil {
			rel = want
		}
	}
	delete(x.st.Files, k)
	x.st.Files[Key(rel)] = &FileState{Path: rel, RemoteID: rf.ID, Version: rf.Version, Size: st.Size(), MTime: st.ModTime().UnixNano(), Hash: hex.EncodeToString(h.Sum(nil))}
	x.touched = true
	what := "上传了"
	if a.Kind == UploadVer {
		what = fmt.Sprintf("上传了新版本（第 %d 版）", rf.Version)
	}
	if !x.e.me.AutoApprove {
		what += "，等主管审核"
	}
	x.log(rel, what)
	return nil
}

func (e *Engine) bump(key string, err error) {
	f := e.fails[key]
	if f == nil {
		f = &fail{}
		e.fails[key] = f
	}
	f.n++
	f.reason, f.detail = "服务器没收", err.Error()
}

// loadTops 问服务器最外层有哪些文件夹（界面上勾选用）。
func (e *Engine) loadTops(ctx context.Context, st *State) {
	r := e.Open(st.UserID)
	folders, err := r.Folders(ctx)
	if err != nil {
		if errors.Is(err, ErrAuth) {
			e.mu.Lock()
			e.known = false
			e.mu.Unlock()
		}
		return
	}
	rt := buildTree(folders)
	counts := map[string]int{}
	for _, f := range rt.folders {
		if p, ok := rt.path[f.ID]; ok {
			counts[topOrSelf(Key(p))] += f.Files
		}
	}
	tops := make([]Top, 0, len(rt.tops))
	for _, f := range rt.tops {
		tops = append(tops, Top{ID: f.ID, Name: f.Name, Files: counts[Key(f.Name)]})
	}
	sort.Slice(tops, func(i, j int) bool { return tops[i].Name < tops[j].Name })
	rootCount := 0
	if files, err := r.Files(ctx, ""); err == nil {
		rootCount = len(files)
	}
	e.mu.Lock()
	e.tops, e.rootCnt = tops, rootCount
	e.mu.Unlock()
}
