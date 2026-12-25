package filesync

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// fake 是内存里的假服务器，规矩照着真的来：新版本是一个新编号的文件，同一个文件夹里名字不分大小写不能重。
type fake struct {
	mu      sync.Mutex
	n       int
	folders map[string]*RFolder
	files   map[string]*ffile
	calls   []string
	failAll error            // 所有请求都回这个错
	reject  map[string]error // 上传这个名字时回这个错
}

type ffile struct {
	id, folder, name string
	data             []byte
	version          int
	under            *ffile // 压在下面的旧版本：删了这一版它就露出来
}

func newFake() *fake {
	return &fake{folders: map[string]*RFolder{}, files: map[string]*ffile{}, reject: map[string]error{}}
}

func (f *fake) id(p string) string { f.n++; return fmt.Sprintf("%s-%04d", p, f.n) }

func (f *fake) call(s string) error {
	f.calls = append(f.calls, s)
	return f.failAll
}

func (f *fake) count(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func (f *fake) Me(ctx context.Context) (Me, error) { return Me{ID: "u1", Name: "张三"}, nil }

func (f *fake) Folders(ctx context.Context) ([]RFolder, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("folders"); err != nil {
		return nil, err
	}
	var out []RFolder
	for _, d := range f.folders {
		c := *d
		c.Files = 0
		for _, x := range f.files {
			if x.folder == d.ID {
				c.Files++
			}
		}
		out = append(out, c)
	}
	return out, nil
}

func (f *fake) Files(ctx context.Context, folderID string) ([]RFile, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("files"); err != nil {
		return nil, err
	}
	var out []RFile
	for _, x := range f.files {
		if x.folder == folderID {
			out = append(out, RFile{ID: x.id, Path: x.name, FolderID: x.folder, Size: int64(len(x.data)), Version: x.version})
		}
	}
	return out, nil
}

func (f *fake) CreateFolder(ctx context.Context, parentID, name string) (RFolder, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("mkdir " + name); err != nil {
		return RFolder{}, err
	}
	for _, d := range f.folders {
		if d.ParentID == parentID && strings.EqualFold(d.Name, name) {
			return RFolder{}, &APIError{Status: 400, Code: "FOLDER_NAME_TAKEN", Message: "已经有了"}
		}
	}
	d := &RFolder{ID: f.id("d"), ParentID: parentID, Name: name}
	f.folders[d.ID] = d
	return *d, nil
}

func (f *fake) DeleteFolder(ctx context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("rmdir " + id); err != nil {
		return err
	}
	gone := map[string]bool{id: true}
	for added := true; added; {
		added = false
		for _, d := range f.folders {
			if gone[d.ParentID] && !gone[d.ID] {
				gone[d.ID], added = true, true
			}
		}
	}
	for k, x := range f.files {
		if gone[x.folder] {
			delete(f.files, k)
		}
	}
	for k := range gone {
		delete(f.folders, k)
	}
	return nil
}

func (f *fake) Upload(ctx context.Context, folderID, replaceID, name string, size int64, body io.Reader) (RFile, error) {
	data, err := io.ReadAll(body)
	if err != nil {
		return RFile{}, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("upload " + name); err != nil {
		return RFile{}, err
	}
	if err := f.reject[name]; err != nil {
		return RFile{}, err
	}
	x := &ffile{id: f.id("f"), folder: folderID, name: name, data: data, version: 1}
	if replaceID != "" {
		old := f.files[replaceID]
		if old == nil {
			return RFile{}, &APIError{Status: 400, Code: "DOC_NOT_FOUND", Message: "没有了"}
		}
		x.folder, x.name, x.version, x.under = old.folder, old.name, old.version+1, old
		delete(f.files, replaceID)
	} else {
		for _, o := range f.files {
			if o.folder == folderID && strings.EqualFold(o.name, name) {
				return RFile{}, &APIError{Status: 400, Code: "NAME_TAKEN", Message: "已经有了"}
			}
		}
	}
	f.files[x.id] = x
	return RFile{ID: x.id, Path: x.name, FolderID: x.folder, Size: int64(len(data)), Version: x.version}, nil
}

func (f *fake) Download(ctx context.Context, id string) (io.ReadCloser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("download " + id); err != nil {
		return nil, err
	}
	x := f.files[id]
	if x == nil {
		return nil, &APIError{Status: 400, Code: "DOC_NOT_FOUND", Message: "没有了"}
	}
	return io.NopCloser(bytes.NewReader(x.data)), nil
}

func (f *fake) DeleteFile(ctx context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("delete " + id); err != nil {
		return err
	}
	x := f.files[id]
	if x == nil {
		return &APIError{Status: 400, Code: "DOC_NOT_FOUND", Message: "没有了"}
	}
	delete(f.files, id)
	if x.under != nil {
		f.files[x.under.id] = x.under
	}
	return nil
}

func (f *fake) MoveFile(ctx context.Context, id, name, folderID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.call("move " + name); err != nil {
		return err
	}
	x := f.files[id]
	if x == nil {
		return &APIError{Status: 400, Code: "DOC_NOT_FOUND", Message: "没有了"}
	}
	x.name, x.folder = name, folderID
	return nil
}

// —— 假服务器上直接动手（模拟在网页上操作）——

func (f *fake) mkdir(parent, name string) string {
	d, _ := f.CreateFolder(context.Background(), parent, name)
	return d.ID
}

func (f *fake) put(folder, name, data string) string {
	r, err := f.Upload(context.Background(), folder, "", name, int64(len(data)), strings.NewReader(data))
	if err != nil {
		panic(err)
	}
	return r.ID
}

func (f *fake) find(folder, name string) *ffile {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, x := range f.files {
		if x.folder == folder && x.name == name {
			return x
		}
	}
	return nil
}

func (f *fake) names() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, x := range f.files {
		p := x.name
		for id := x.folder; id != ""; id = f.folders[id].ParentID {
			p = f.folders[id].Name + "/" + p
		}
		out = append(out, fmt.Sprintf("%s=%s", p, x.data))
	}
	sort.Strings(out)
	return strings.Join(out, " ")
}

type rig struct {
	t       *testing.T
	e       *Engine
	f       *fake
	root    string
	trashed []string
	clock   time.Time
}

func newRig(t *testing.T) *rig {
	r := &rig{t: t, f: newFake(), clock: time.Now().Add(-time.Hour)}
	r.e = New(t.TempDir())
	r.e.Who = r.f.Me
	r.e.Open = func(string) Remote { return r.f }
	r.e.Trash = func(p string) error {
		r.trashed = append(r.trashed, filepath.Base(p))
		return os.Remove(p)
	}
	r.e.Logf = t.Logf
	return r
}

// start 开启同步，勾上所有最外层文件夹和散文件。
func (r *rig) start() {
	r.e.Tick(context.Background()) // 认人
	r.e.mu.Lock()
	r.e.lastSeen, r.e.lastTops = time.Now(), time.Time{}
	r.e.mu.Unlock()
	r.e.Tick(context.Background()) // 问有哪些文件夹
	var ids []string
	for _, t := range r.e.Status().Tops {
		ids = append(ids, t.ID)
	}
	parent := r.t.TempDir()
	if err := r.e.Setup(parent, ids, true); err != nil {
		r.t.Fatal(err)
	}
	r.root = filepath.Join(parent, RootName)
	r.settle()
}

// settle 一轮一轮同步到对齐为止。
func (r *rig) settle() Status {
	r.t.Helper()
	for i := 0; i < 12; i++ {
		r.e.mu.Lock()
		r.e.kick = true
		r.e.mu.Unlock()
		r.e.Tick(context.Background())
		s := r.e.Status()
		r.e.mu.Lock()
		again := r.e.again || r.e.kick
		r.e.mu.Unlock()
		if !again && s.Phase != "syncing" {
			return s
		}
	}
	r.t.Fatalf("同步了 12 轮还没对齐：%+v", r.e.Status())
	return Status{}
}

func (r *rig) write(rel, data string) {
	r.t.Helper()
	p := filepath.Join(r.root, filepath.FromSlash(rel))
	os.MkdirAll(filepath.Dir(p), 0o755)
	if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
		r.t.Fatal(err)
	}
	r.clock = r.clock.Add(time.Second)
	os.Chtimes(p, r.clock, r.clock)
}

func (r *rig) read(rel string) string {
	b, err := os.ReadFile(filepath.Join(r.root, filepath.FromSlash(rel)))
	if err != nil {
		return "<没有>"
	}
	return string(b)
}

func (r *rig) local() string {
	var out []string
	filepath.WalkDir(r.root, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && !strings.HasPrefix(d.Name(), ".") {
			rel, _ := filepath.Rel(r.root, p)
			b, _ := os.ReadFile(p)
			out = append(out, filepath.ToSlash(rel)+"="+string(b))
		}
		return nil
	})
	sort.Strings(out)
	return strings.Join(out, " ")
}

func (r *rig) same(want string) {
	r.t.Helper()
	if got := r.local(); got != want {
		r.t.Fatalf("电脑上：\n  %s\n应该是：\n  %s", got, want)
	}
	if got := r.f.names(); got != want {
		r.t.Fatalf("服务器上：\n  %s\n应该是：\n  %s", got, want)
	}
}

func TestBothWays(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	r.f.put(a, "一.docx", "一")
	r.f.put("", "散.txt", "散")
	r.start()
	r.same("协议/一.docx=一 散.txt=散")

	// 电脑上新放一个、改一个
	r.write("协议/二.docx", "二")
	r.write("协议/一.docx", "一改")
	r.settle()
	r.same("协议/一.docx=一改 协议/二.docx=二 散.txt=散")
	if v := r.f.find(a, "一.docx").version; v != 2 {
		t.Fatalf("改了的应该是第 2 版，现在是第 %d 版", v)
	}

	// 服务器上出了新版本、多了一个文件
	r.f.Upload(context.Background(), "", r.f.find(a, "二.docx").id, "二.docx", 6, strings.NewReader("二新"))
	r.f.put(a, "三.pdf", "三")
	r.settle()
	r.same("协议/一.docx=一改 协议/三.pdf=三 协议/二.docx=二新 散.txt=散")

	// 电脑上删一个：服务器上跟着没；服务器上删一个：电脑上的进回收站
	os.Remove(filepath.Join(r.root, "协议", "三.pdf"))
	r.f.DeleteFile(context.Background(), r.f.find("", "散.txt").id)
	r.settle()
	r.same("协议/一.docx=一改 协议/二.docx=二新")
	if len(r.trashed) != 1 || r.trashed[0] != "散.txt" {
		t.Fatalf("进回收站的应该只有 散.txt：%v", r.trashed)
	}
	// 假服务器上自己放了 4 次，同步只该传 2 次（一个新文件、一个新版本）
	if n := r.f.count("upload"); n != 6 {
		t.Fatalf("同步应该只传 2 次，实际 %d 次", n-4)
	}
}

func TestConflictKeepsBoth(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	r.f.put(a, "一.docx", "原来")
	r.start()
	r.write("协议/一.docx", "电脑上改的")
	r.f.Upload(context.Background(), "", r.f.find(a, "一.docx").id, "一.docx", 0, strings.NewReader("网页上改的"))
	r.settle()
	r.same("协议/一.docx=网页上改的 协议/一" + CopyTag + ".docx=电脑上改的")
}

func TestRenameIsNotDeleteAndUpload(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	id := r.f.put(a, "一.docx", "一")
	r.start()
	before := r.f.count("upload")

	// 电脑上改名、挪进新的子文件夹
	os.MkdirAll(filepath.Join(r.root, "协议", "旧的"), 0o755)
	os.Rename(filepath.Join(r.root, "协议", "一.docx"), filepath.Join(r.root, "协议", "旧的", "壹.docx"))
	r.settle()
	r.same("协议/旧的/壹.docx=一")
	if x := r.f.files[id]; x == nil || x.name != "壹.docx" {
		t.Fatalf("应该还是原来那个文件（编号不变），只是改了名")
	}
	if r.f.count("upload") != before || r.f.count("delete") != 0 {
		t.Fatalf("改名不该重新上传、也不该删")
	}

	// 服务器上改名
	r.f.MoveFile(context.Background(), id, "1.docx", a)
	r.settle()
	r.same("协议/1.docx=一")

	// 服务器上把最外层文件夹改了名：电脑上跟着，不重新传
	r.f.folders[a].Name = "技术协议"
	r.settle()
	r.same("技术协议/1.docx=一")
	if r.f.count("upload") != before || r.f.count("delete") != 0 || len(r.trashed) != 0 {
		t.Fatalf("文件夹改名不该重新上传、删、进回收站：%v", r.trashed)
	}
	if exists(filepath.Join(r.root, "协议")) {
		t.Fatalf("旧名字的空文件夹应该收掉了")
	}
}

func TestTooManyDeletesAsks(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	want := []string{}
	for i := 0; i < 15; i++ {
		r.f.put(a, fmt.Sprintf("%02d.txt", i), "x")
		want = append(want, fmt.Sprintf("协议/%02d.txt=x", i))
	}
	all := strings.Join(want, " ")
	r.start()
	r.same(all)

	// 电脑上一下子少了 15 个：不删，先问
	os.RemoveAll(filepath.Join(r.root, "协议"))
	s := r.settle()
	if s.Phase != "confirm" || s.Confirm == nil || s.Confirm.Remote != 15 {
		t.Fatalf("应该停下来问：%+v", s)
	}
	if r.f.count("delete") != 0 || r.f.count("rmdir") != 0 {
		t.Fatalf("没问之前不该删")
	}
	// 回答「不是我删的」：补回来
	r.e.Answer(false)
	r.settle()
	r.same(all)

	// 再来一次，回答「是我删的」
	os.RemoveAll(filepath.Join(r.root, "协议"))
	r.settle()
	r.e.Answer(true)
	r.settle()
	r.same("")
	if len(r.f.folders) != 0 {
		t.Fatalf("文件都删了以后，服务器上的空文件夹也该删掉")
	}
}

func TestNothingHappensWhenUnsure(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	r.f.put(a, "一.docx", "一")
	r.start()

	// 同步文件夹不见了（移动硬盘拔了）：不能当成文件全删了
	moved := r.root + "-挪走"
	os.Rename(r.root, moved)
	r.e.Kick()
	r.e.Tick(context.Background())
	if s := r.e.Status(); s.Phase != "no_root" {
		t.Fatalf("应该说找不到同步文件夹：%+v", s)
	}
	if r.f.names() != "协议/一.docx=一" {
		t.Fatalf("服务器上不该动")
	}
	os.Rename(moved, r.root)
	r.settle()

	// 服务器列不出来：电脑上不该动
	r.f.failAll = errors.New("连不上")
	r.e.Kick()
	r.e.Tick(context.Background())
	if s := r.e.Status(); s.Phase != "error" {
		t.Fatalf("应该说现在同步不了：%+v", s)
	}
	r.f.failAll = nil
	if r.local() != "协议/一.docx=一" || len(r.trashed) != 0 {
		t.Fatalf("电脑上不该动")
	}

	// 同步过的文件变成 0 字节、或者被加密软件加了密：不上传，更不能把服务器上的删了
	r.write("协议/一.docx", "")
	r.write("协议/密.docx", string(encryptedHead)+"……")
	s := r.settle()
	if r.f.names() != "协议/一.docx=一" {
		t.Fatalf("服务器上不该动：%s", r.f.names())
	}
	if len(s.Skipped) != 2 {
		t.Fatalf("应该列出 2 个没同步的：%+v", s.Skipped)
	}
}

func TestRejectedUploadStopsAfterThree(t *testing.T) {
	r := newRig(t)
	r.f.mkdir("", "协议")
	r.start()
	r.f.reject["坏.docx"] = &APIError{Status: 400, Code: "META_DEVICE_TYPE", Message: "词表里没有"}
	r.write("协议/坏.docx", "x")
	r.write("协议/好.docx", "y")
	s := r.settle()
	for i := 0; i < 5; i++ {
		s = r.settle()
	}
	if n := r.f.count("upload 坏.docx"); n != maxTries {
		t.Fatalf("被拒绝的应该只试 %d 次，试了 %d 次", maxTries, n)
	}
	if len(s.Skipped) != 1 || s.Skipped[0].Detail != "词表里没有" {
		t.Fatalf("应该列在没同步里，带上服务器说的原因：%+v", s.Skipped)
	}
	if r.f.names() != "协议/好.docx=y" {
		t.Fatalf("别的文件照常同步：%s", r.f.names())
	}
	// 文件改了以后重新算
	r.f.reject = map[string]error{}
	r.write("协议/坏.docx", "改好了")
	r.settle()
	r.same("协议/坏.docx=改好了 协议/好.docx=y")
}

func TestFoldersAndPicks(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	b := r.f.mkdir("", "报价")
	r.f.put(a, "一.docx", "一")
	r.f.put(b, "价.xlsx", "价")
	r.start()

	// 电脑上最外层新建一个文件夹：服务器上也有了，算勾选
	r.write("图纸/子/图.pdf", "图")
	r.settle()
	r.same("协议/一.docx=一 图纸/子/图.pdf=图 报价/价.xlsx=价")

	// 不再同步「报价」：两边的文件都留着，以后各管各的
	var ids []string
	for _, tp := range r.e.Status().Tops {
		if tp.Name != "报价" {
			ids = append(ids, tp.ID)
		}
	}
	r.e.SetPicks(ids, true)
	r.settle()
	os.Remove(filepath.Join(r.root, "报价", "价.xlsx"))
	r.settle()
	if r.f.find(b, "价.xlsx") == nil {
		t.Fatalf("不同步的文件夹，电脑上删了不该影响服务器")
	}

	// 服务器上把「协议」整个删了：电脑上的进回收站，空文件夹收掉
	r.f.DeleteFolder(context.Background(), a)
	r.settle()
	if exists(filepath.Join(r.root, "协议")) || len(r.trashed) != 1 {
		t.Fatalf("协议 应该没了，一.docx 进回收站：%v", r.trashed)
	}
	if r.local() != "图纸/子/图.pdf=图" {
		t.Fatalf("电脑上：%s", r.local())
	}

	// 两边以前各有一份、没同步过：内容一样就认下，不一样两份都留
	r.e.Disable()
	r.f.put(b, "同.txt", "一样")
	r.f.put(b, "异.txt", "服务器的")
	r.write("报价/同.txt", "一样")
	r.write("报价/异.txt", "电脑上的")
	ids = nil
	for _, tp := range r.e.Status().Tops {
		ids = append(ids, tp.ID)
	}
	if err := r.e.Setup(r.root, ids, true); err != nil {
		t.Fatal(err)
	}
	r.settle()
	r.same("图纸/子/图.pdf=图 报价/价.xlsx=价 报价/同.txt=一样 报价/异.txt=服务器的 报价/异" + CopyTag + ".txt=电脑上的")
}

func TestSetupRefusesUsedFolder(t *testing.T) {
	r := newRig(t)
	r.e.Tick(context.Background())
	// 选了一个里面有东西的普通文件夹：在里面另建一个同步文件夹，不动原来的东西
	docs := t.TempDir()
	os.WriteFile(filepath.Join(docs, "我的文件.docx"), []byte("x"), 0o644)
	if err := r.e.Setup(docs, nil, true); err != nil {
		t.Fatal(err)
	}
	if got := r.e.Root(); got != filepath.Join(docs, RootName) {
		t.Fatalf("同步文件夹应该建在里面：%s", got)
	}
	r.root = r.e.Root()
	r.settle()
	if r.f.names() != "" {
		t.Fatalf("原来文件夹里的东西不该被传上去：%s", r.f.names())
	}
	// 另一个账号的同步文件夹不能用
	other := filepath.Join(t.TempDir(), RootName)
	os.MkdirAll(other, 0o755)
	writeMarker(other, "别人")
	if err := r.e.Setup(other, nil, true); err == nil {
		t.Fatalf("别的账号的同步文件夹应该不让用")
	}
}

func TestDeleteTakesOlderVersionsToo(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	r.f.put(a, "一.docx", "第一版")
	r.start()
	r.write("协议/一.docx", "第二版")
	r.settle()
	r.write("协议/一.docx", "第三版")
	r.settle()
	// 电脑上删了：三个版本都该没了，旧版本不能又被下回电脑上
	os.Remove(filepath.Join(r.root, "协议", "一.docx"))
	r.settle()
	r.same("")
}

func TestBriefDisappearanceIsNotDelete(t *testing.T) {
	r := newRig(t)
	a := r.f.mkdir("", "协议")
	r.f.put(a, "一.docx", "一")
	r.start()
	// Word 保存：原文件挪开一下，再放回来（内容变了）。中间正好赶上一轮同步
	p := filepath.Join(r.root, "协议", "一.docx")
	os.Rename(p, p+".tmp")
	r.e.Kick()
	r.e.Tick(context.Background())
	if r.f.count("delete") != 0 {
		t.Fatalf("只有一轮没看见，不该当成删了")
	}
	os.Remove(p + ".tmp")
	r.write("协议/一.docx", "保存后的")
	r.settle()
	r.same("协议/一.docx=保存后的")
	if v := r.f.find(a, "一.docx").version; v != 2 || r.f.count("delete") != 0 {
		t.Fatalf("应该是原来那个文件的第 2 版，没有删过：第 %d 版", v)
	}
}
