package shell

// Windows 的窗口：一个普通窗口里放系统的 WebView2（就是 Edge 的内核，Windows 11 自带，Windows 10 一般也已经随 Edge 装上）。
// 下载、选文件、页面的提示框 WebView2 自己都管；这里只管窗口、标题栏右键菜单里的几项，和把外面的链接交给系统浏览器。

import (
	"net/url"
	"runtime"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

const className = "RTQENWindow"

var (
	user32  = windows.NewLazySystemDLL("user32.dll")
	shell32 = windows.NewLazySystemDLL("shell32.dll")

	pRegisterClassEx      = user32.NewProc("RegisterClassExW")
	pCreateWindowEx       = user32.NewProc("CreateWindowExW")
	pDefWindowProc        = user32.NewProc("DefWindowProcW")
	pDestroyWindow        = user32.NewProc("DestroyWindow")
	pShowWindow           = user32.NewProc("ShowWindow")
	pUpdateWindow         = user32.NewProc("UpdateWindow")
	pSetFocus             = user32.NewProc("SetFocus")
	pGetMessage           = user32.NewProc("GetMessageW")
	pTranslateMessage     = user32.NewProc("TranslateMessage")
	pDispatchMessage      = user32.NewProc("DispatchMessageW")
	pPostQuitMessage      = user32.NewProc("PostQuitMessage")
	pPostThreadMessage    = user32.NewProc("PostThreadMessageW")
	pSetWindowText        = user32.NewProc("SetWindowTextW")
	pLoadImage            = user32.NewProc("LoadImageW")
	pLoadCursor           = user32.NewProc("LoadCursorW")
	pGetSystemMenu        = user32.NewProc("GetSystemMenu")
	pAppendMenu           = user32.NewProc("AppendMenuW")
	pMessageBox           = user32.NewProc("MessageBoxW")
	pFindWindow           = user32.NewProc("FindWindowW")
	pSetForegroundWindow  = user32.NewProc("SetForegroundWindow")
	pIsIconic             = user32.NewProc("IsIconic")
	pSystemParametersInfo = user32.NewProc("SystemParametersInfoW")
	pGetDpiForSystem      = user32.NewProc("GetDpiForSystem")
	pSetWindowPos         = user32.NewProc("SetWindowPos")
	pGetWindowRect        = user32.NewProc("GetWindowRect")
	pIsZoomed             = user32.NewProc("IsZoomed")
	pRegisterHotKey       = user32.NewProc("RegisterHotKey")
	pUnregisterHotKey     = user32.NewProc("UnregisterHotKey")
	pSetWindowAffinity    = user32.NewProc("SetWindowDisplayAffinity")
	pShellExecute         = shell32.NewProc("ShellExecuteW")
	pSHBrowseForFolder    = shell32.NewProc("SHBrowseForFolderW")
	pSHGetPathFromIDList  = shell32.NewProc("SHGetPathFromIDListW")

	ole32           = windows.NewLazySystemDLL("ole32.dll")
	pCoInitializeEx = ole32.NewProc("CoInitializeEx")
	pCoUninitialize = ole32.NewProc("CoUninitialize")
	pCoTaskMemFree  = ole32.NewProc("CoTaskMemFree")
)

const (
	wmDestroy       = 0x0002
	wmMove          = 0x0003
	wmSize          = 0x0005
	wmActivate      = 0x0006
	wmClose         = 0x0010
	wmGetMinMaxInfo = 0x0024
	wmSysCommand    = 0x0112
	wmMoving        = 0x0216
	wmHotkey        = 0x0312
	wmApp           = 0x8000

	swHide     = 0
	swMaximize = 3
	swShow     = 5
	swShowNA   = 8 // 显示出来但不抢焦点
	swRestore  = 9

	// 电脑助手的小窗口
	swpNoActivate = 0x0010
	swpShowWindow = 0x0040
	wdaExclude    = 0x11   // 截屏时当这个窗口不存在（Windows 10 2004 起）
	hotkeyStop    = 1      // 自己给「停下」这个快捷键起的编号
	modNoRepeat   = 0x4000 // 按住不放只算一次
	vkEscape      = 0x1B
	compactW      = 440
	compactH      = 340
	compactMargin = 16

	mfString    = 0x0000
	mfSeparator = 0x0800

	mbOK          = 0x0000
	mbOKCancel    = 0x0001
	mbIconInfo    = 0x0040
	mbIconWarning = 0x0030
	idOK          = 1

	// 标题栏右键菜单里自己加的几项（编号要小于 0xF000，低 4 位留给系统）
	cmdRetry  = 0x1000
	cmdForget = 0x1010
	cmdAbout  = 0x1020
	cmdSync   = 0x1030
	cmdGuide  = 0x1040

	spiGetWorkArea = 0x0030
)

type wndClassEx struct {
	size       uint32
	style      uint32
	wndProc    uintptr
	clsExtra   int32
	wndExtra   int32
	instance   windows.Handle
	icon       windows.Handle
	cursor     windows.Handle
	background windows.Handle
	menuName   *uint16
	className  *uint16
	iconSm     windows.Handle
}

type point struct{ x, y int32 }

type msg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
}

type minMaxInfo struct {
	reserved, maxSize, maxPosition, minTrackSize, maxTrackSize point
}

type rect struct{ left, top, right, bottom int32 }

var (
	hwnd       uintptr
	chromium   *edge.Chromium
	mainThread uint32
	opts       Options
	scale      = 1.0

	queueMu sync.Mutex
	queue   []func()

	// 电脑助手：主窗口收成右下角一个小窗口。只在窗口的线程上读写。
	compact   bool
	savedRect rect // 收起来之前窗口在哪、多大
	savedMax  bool // 收起来之前是不是最大化
	excluded  bool // 截屏时系统肯不肯把小窗口去掉
	stopKeyOn bool
)

// 置顶和取消置顶时填在「放在谁后面」那一格的两个特殊值（-1 和 -2）
var (
	hwndTopmost   = ^uintptr(0)
	hwndNoTopmost = ^uintptr(1)
)

func init() {
	// 窗口的消息只能在创建它的那个线程上收
	runtime.LockOSThread()
}

func u16(s string) *uint16 {
	p, err := windows.UTF16PtrFromString(s)
	if err != nil {
		p, _ = windows.UTF16PtrFromString("")
	}
	return p
}

func messageBox(owner uintptr, title, text string, flags uintptr) uintptr {
	r, _, _ := pMessageBox.Call(owner, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16(title))), flags)
	return r
}

// openExternal 用系统的浏览器打开一个网址（只认 http、https）。
func openExternal(raw string) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return
	}
	pShellExecute.Call(0, uintptr(unsafe.Pointer(u16("open"))), uintptr(unsafe.Pointer(u16(u.String()))), 0, 0, swShow)
}

// dispatch 把一件事排到窗口的线程上做。
func dispatch(f func()) {
	queueMu.Lock()
	queue = append(queue, f)
	queueMu.Unlock()
	if mainThread != 0 {
		pPostThreadMessage.Call(uintptr(mainThread), wmApp, 0, 0)
	}
}

func wndProc(h, m, wp, lp uintptr) uintptr {
	switch m {
	case wmMove, wmMoving:
		if chromium != nil {
			chromium.NotifyParentWindowPositionChanged()
		}
	case wmSize:
		if chromium != nil {
			chromium.Resize()
		}
	case wmActivate:
		if wp&0xFFFF != 0 && chromium != nil {
			chromium.Focus()
		}
	case wmGetMinMaxInfo:
		info := (*minMaxInfo)(unsafe.Pointer(lp))
		if compact {
			info.minTrackSize = point{int32(320 * scale), int32(220 * scale)}
		} else {
			info.minTrackSize = point{int32(900 * scale), int32(600 * scale)}
		}
	case wmHotkey:
		// 电脑助手干活时按了 Esc：叫页面停下
		if wp == hotkeyStop && chromium != nil {
			chromium.Eval(`window.dispatchEvent(new Event("rtqen-pc-stop"))`)
		}
	case wmSysCommand:
		switch wp & 0xFFF0 {
		case cmdRetry:
			if opts.OnMenu != nil {
				go opts.OnMenu("retry")
			}
			return 0
		case cmdAbout:
			if opts.OnMenu != nil {
				go opts.OnMenu("about")
			}
			return 0
		case cmdSync:
			if opts.OnMenu != nil {
				go opts.OnMenu("sync")
			}
			return 0
		case cmdGuide:
			if opts.OnMenu != nil {
				go opts.OnMenu("guide")
			}
			return 0
		case cmdForget:
			if messageBox(h, "退出这台电脑的登录？", "这台电脑上存的钥匙会删掉。下次打开要重新用账号和口令登录。", mbOKCancel|mbIconWarning) == idOK && opts.OnMenu != nil {
				go opts.OnMenu("forget")
			}
			return 0
		}
		r, _, _ := pDefWindowProc.Call(h, m, wp, lp)
		return r
	case wmClose:
		// 小窗口上点关闭：不是退出软件，是回到主窗口（页面收到这个信号会停下手上的事、切回去）
		if compact {
			setCompact(false)
			if chromium != nil {
				chromium.Eval(`window.dispatchEvent(new Event("rtqen-pc-exit"))`)
			}
			return 0
		}
		pDestroyWindow.Call(h)
	case wmDestroy:
		pPostQuitMessage.Call(0)
	default:
		r, _, _ := pDefWindowProc.Call(h, m, wp, lp)
		return r
	}
	return 0
}

// 页面一打开就装进去的脚本：点外面网站的链接、window.open 外面的网站，都改成告诉软件，由软件交给系统的浏览器。
const initScript = `(function(){
var own=location.origin;
function ext(u){try{var x=new URL(u,location.href);return (x.protocol==="http:"||x.protocol==="https:")&&x.origin!==own?x.href:null}catch(e){return null}}
document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var u=ext(a.href);if(u){e.preventDefault();window.chrome.webview.postMessage("open:"+u)}},true);
var wo=window.open;window.open=function(u){var x=u&&ext(String(u));if(x){window.chrome.webview.postMessage("open:"+x);return null}return wo.apply(window,arguments)};
})();`

// ActivateExisting 这个软件已经开着的话，把它的窗口拿到前面来。
func ActivateExisting() bool {
	h, _, _ := pFindWindow.Call(uintptr(unsafe.Pointer(u16(className))), 0)
	if h == 0 {
		return false
	}
	if r, _, _ := pIsIconic.Call(h); r != 0 {
		pShowWindow.Call(h, swRestore)
	}
	pSetForegroundWindow.Call(h)
	return true
}

// Run 开窗口，一直到用户关掉才返回。必须在 main 里直接调用。
func Run(o Options) {
	opts = o
	mainThread = windows.GetCurrentThreadId()

	var instance windows.Handle
	windows.GetModuleHandleEx(0, nil, &instance)
	if pGetDpiForSystem.Find() == nil {
		if dpi, _, _ := pGetDpiForSystem.Call(); dpi >= 96 {
			scale = float64(dpi) / 96
		}
	}

	// 图标是编进程序里的资源，编号 1（build.sh 用 go-winres 放进去的）
	icon, _, _ := pLoadImage.Call(uintptr(instance), 1, 1, 0, 0, 0x0040|0x8000) // LR_DEFAULTSIZE | LR_SHARED
	cursor, _, _ := pLoadCursor.Call(0, 32512)                                  // IDC_ARROW
	wc := wndClassEx{
		wndProc:   windows.NewCallback(wndProc),
		instance:  instance,
		icon:      windows.Handle(icon),
		iconSm:    windows.Handle(icon),
		cursor:    windows.Handle(cursor),
		className: u16(className),
	}
	wc.size = uint32(unsafe.Sizeof(wc))
	pRegisterClassEx.Call(uintptr(unsafe.Pointer(&wc)))

	// 开在屏幕中间，最大 1440×900（按屏幕缩放比例算），屏幕小就占九成
	var work rect
	pSystemParametersInfo.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&work)), 0)
	sw, sh := int(work.right-work.left), int(work.bottom-work.top)
	if sw <= 0 || sh <= 0 {
		sw, sh = 1280, 800
	}
	w, h := min(int(1440*scale), sw*9/10), min(int(900*scale), sh*9/10)
	x, y := int(work.left)+(sw-w)/2, int(work.top)+(sh-h)/2

	hwnd, _, _ = pCreateWindowEx.Call(0, uintptr(unsafe.Pointer(u16(className))), uintptr(unsafe.Pointer(u16(o.Title))),
		0x00CF0000, // WS_OVERLAPPEDWINDOW
		uintptr(x), uintptr(y), uintptr(w), uintptr(h), 0, 0, uintptr(instance), 0)
	if hwnd == 0 {
		messageBox(0, o.Title+" 打不开", "窗口没建出来。", mbOK|mbIconWarning)
		return
	}
	if menu, _, _ := pGetSystemMenu.Call(hwnd, 0); menu != 0 {
		pAppendMenu.Call(menu, mfSeparator, 0, 0)
		pAppendMenu.Call(menu, mfString, cmdSync, uintptr(unsafe.Pointer(u16("本地同步…"))))
		pAppendMenu.Call(menu, mfString, cmdRetry, uintptr(unsafe.Pointer(u16("重新连接"))))
		pAppendMenu.Call(menu, mfString, cmdForget, uintptr(unsafe.Pointer(u16("退出这台电脑的登录…"))))
		pAppendMenu.Call(menu, mfSeparator, 0, 0)
		pAppendMenu.Call(menu, mfString, cmdGuide, uintptr(unsafe.Pointer(u16("帮助：使用教程"))))
		pAppendMenu.Call(menu, mfString, cmdAbout, uintptr(unsafe.Pointer(u16("关于 "+o.Title))))
	}
	pShowWindow.Call(hwnd, swShow)
	pUpdateWindow.Call(hwnd)
	pSetFocus.Call(hwnd)

	c := edge.NewChromium()
	c.DataPath = o.DataDir
	c.MessageCallback = func(m string) {
		if u, ok := strings.CutPrefix(m, "open:"); ok {
			openExternal(u)
		}
	}
	c.SetPermission(edge.CoreWebView2PermissionKindClipboardRead, edge.CoreWebView2PermissionStateAllow)
	if !c.Embed(hwnd) {
		// 没有 WebView2 运行时（少数没更新过的 Windows 10）：告诉用户去微软官网装
		if messageBox(hwnd, o.Title+" 需要一个系统组件",
			"这台电脑上没有微软的 WebView2 运行时（Windows 11 自带，Windows 10 一般随 Edge 浏览器装上）。\n\n点「确定」打开微软的下载页，装「常青版引导程序」，装完再打开 "+o.Title+"。",
			mbOKCancel|mbIconInfo) == idOK {
			openExternal("https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/")
		}
		pDestroyWindow.Call(hwnd)
		return
	}
	chromium = c
	if settings, err := c.GetSettings(); err == nil {
		settings.PutAreDefaultContextMenusEnabled(true) // 右键能复制、粘贴
		settings.PutAreDevToolsEnabled(o.Debug)
		settings.PutIsStatusBarEnabled(false)
	}
	c.Init(initScript)
	c.Resize()
	c.Navigate(o.URL)

	// 窗口还没开好时排进来的事（改标题之类），现在补做
	pPostThreadMessage.Call(uintptr(mainThread), wmApp, 0, 0)
	var m msg
	for {
		r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 { // WM_QUIT 或者出错
			return
		}
		if m.message == wmApp && m.hwnd == 0 {
			queueMu.Lock()
			q := queue
			queue = nil
			queueMu.Unlock()
			for _, f := range q {
				f()
			}
			continue
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// Eval 在当前页面里运行一段脚本。
func Eval(js string) {
	dispatch(func() {
		if chromium != nil {
			chromium.Eval(js)
		}
	})
}

// SetTitle 改窗口标题。
func SetTitle(title string) {
	dispatch(func() {
		if hwnd != 0 {
			pSetWindowText.Call(hwnd, uintptr(unsafe.Pointer(u16(title))))
		}
	})
}

// Navigate 让窗口打开一个地址。
func Navigate(u string) {
	dispatch(func() {
		if chromium != nil {
			chromium.Navigate(u)
		}
	})
}

// Alert 弹一个系统的提示框（窗口还没开出来时用）。
func Alert(title, text string) {
	messageBox(0, title, text, mbOK|mbIconInfo)
}

// BROWSEINFOW
type browseInfo struct {
	owner   uintptr
	root    uintptr
	display *uint16
	title   *uint16
	flags   uint32
	fn      uintptr
	lparam  uintptr
	image   int32
}

// ChooseFolder 让用户选一个文件夹；没选返回空。在自己的线程上弹，不占窗口的线程。
func ChooseFolder(start string) string {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if r, _, _ := pCoInitializeEx.Call(0, 2); r == 0 || r == 1 { // 单线程套间；S_OK 或 S_FALSE 都要配一次反初始化
		defer pCoUninitialize.Call()
	}
	var display [260]uint16
	bi := browseInfo{
		owner:   hwnd,
		display: &display[0],
		title:   u16("同步文件夹放在哪"),
		flags:   0x0001 | 0x0040, // 只能选真的文件夹 | 新样式（能新建文件夹）
	}
	pidl, _, _ := pSHBrowseForFolder.Call(uintptr(unsafe.Pointer(&bi)))
	if pidl == 0 {
		return ""
	}
	defer pCoTaskMemFree.Call(pidl)
	var path [1024]uint16
	if ok, _, _ := pSHGetPathFromIDList.Call(pidl, uintptr(unsafe.Pointer(&path[0]))); ok == 0 {
		return ""
	}
	return windows.UTF16ToString(path[:])
}

// ---- 电脑助手：主窗口收成小窗口 ----

// dispatchWait 把一件事排到窗口的线程上做，等它做完（最多等 2 秒，窗口卡住了也不把调用的人拖死）。
func dispatchWait(f func()) {
	if windows.GetCurrentThreadId() == mainThread {
		f()
		return
	}
	done := make(chan struct{})
	dispatch(func() { f(); close(done) })
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}
}

func workArea() rect {
	var work rect
	pSystemParametersInfo.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&work)), 0)
	if work.right <= work.left || work.bottom <= work.top {
		work = rect{0, 0, 1280, 800}
	}
	return work
}

// placeCompact 把小窗口放到屏幕下边：left 为真放左下角，否则右下角。
func placeCompact(left bool) {
	work := workArea()
	w, h, m := int32(compactW*scale), int32(compactH*scale), int32(compactMargin*scale)
	x := work.right - w - m
	if left {
		x = work.left + m
	}
	pSetWindowPos.Call(hwnd, hwndTopmost, uintptr(x), uintptr(work.bottom-h-m), uintptr(w), uintptr(h), swpShowWindow)
}

func setStopKey(on bool) {
	if hwnd == 0 || on == stopKeyOn {
		return
	}
	if on {
		if r, _, _ := pRegisterHotKey.Call(hwnd, hotkeyStop, modNoRepeat, vkEscape); r == 0 {
			return // 别的软件占着 Esc：那就只能点小窗口上的「停下」
		}
	} else {
		pUnregisterHotKey.Call(hwnd, hotkeyStop)
	}
	stopKeyOn = on
}

// setCompact 在窗口的线程上调用。
func setCompact(on bool) {
	if hwnd == 0 || on == compact {
		return
	}
	if on {
		savedMax = false
		if z, _, _ := pIsZoomed.Call(hwnd); z != 0 {
			savedMax = true
			pShowWindow.Call(hwnd, swRestore)
		}
		pGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&savedRect)))
		compact = true // 先记上，窗口才允许缩到这么小
		placeCompact(false)
		excluded = false
		if pSetWindowAffinity.Find() == nil {
			r, _, _ := pSetWindowAffinity.Call(hwnd, wdaExclude)
			excluded = r != 0
		}
		return
	}
	setStopKey(false)
	if pSetWindowAffinity.Find() == nil {
		pSetWindowAffinity.Call(hwnd, 0)
	}
	excluded = false
	compact = false
	pSetWindowPos.Call(hwnd, hwndNoTopmost, uintptr(savedRect.left), uintptr(savedRect.top),
		uintptr(savedRect.right-savedRect.left), uintptr(savedRect.bottom-savedRect.top), swpShowWindow)
	if savedMax {
		pShowWindow.Call(hwnd, swMaximize)
	}
}

// Compact 主窗口收成右下角的小窗口（一直在最上面，截屏时系统会把它去掉），或者还原。
func Compact(on bool) { dispatchWait(func() { setCompact(on) }) }

// StopKey 开关「按 Esc 停下」。只在助手干活时开：开着的时候别的软件收不到 Esc。
func StopKey(on bool) { dispatchWait(func() { setStopKey(on) }) }

// AvoidPoint 要点的地方（屏幕上的像素位置）正好被小窗口挡住时，把小窗口挪到另一边。
func AvoidPoint(x, y int) {
	moved := false
	dispatchWait(func() {
		if !compact || hwnd == 0 {
			return
		}
		var r rect
		pGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
		pad := int32(12 * scale)
		if int32(x) < r.left-pad || int32(x) > r.right+pad || int32(y) < r.top-pad || int32(y) > r.bottom+pad {
			return
		}
		work := workArea()
		placeCompact((r.left+r.right)/2 > (work.left+work.right)/2) // 现在在右边就挪到左边，反过来也一样
		moved = true
	})
	if moved {
		time.Sleep(200 * time.Millisecond) // 等它挪开、底下的窗口重画好
	}
}

// BeforeShot / AfterShot 夹在截屏前后：系统不肯把小窗口从截屏里去掉的老系统上，截之前先藏起来，截完再露出来。
func BeforeShot() {
	hidden := false
	dispatchWait(func() {
		if compact && !excluded && hwnd != 0 {
			pShowWindow.Call(hwnd, swHide)
			hidden = true
		}
	})
	if hidden {
		time.Sleep(160 * time.Millisecond)
	}
}

func AfterShot() {
	dispatchWait(func() {
		if compact && !excluded && hwnd != 0 {
			pShowWindow.Call(hwnd, swShowNA)
		}
	})
}
