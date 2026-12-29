package shell

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#include <stdlib.h>
#include "shell_darwin.h"
*/
import "C"

import (
	"runtime"
	"unsafe"
)

var onMenu func(string)

func init() {
	// 窗口只能在程序的第一个线程上画
	runtime.LockOSThread()
}

//export rtqenMenu
func rtqenMenu(id *C.char) {
	if onMenu != nil {
		go onMenu(C.GoString(id))
	}
}

// Run 开窗口，一直到用户关掉才返回。必须在 main 里直接调用。
func Run(o Options) {
	onMenu = o.OnMenu
	title, url, origin := C.CString(o.Title), C.CString(o.URL), C.CString(o.Origin)
	debug := C.int(0)
	if o.Debug {
		debug = 1
	}
	C.rtqen_run(title, url, origin, debug)
}

func call(f func(*C.char), s string) {
	c := C.CString(s)
	defer C.free(unsafe.Pointer(c))
	f(c)
}

// Eval 在当前页面里运行一段脚本。
func Eval(js string) { call(func(c *C.char) { C.rtqen_eval(c) }, js) }

// SetTitle 改窗口标题。
func SetTitle(title string) { call(func(c *C.char) { C.rtqen_set_title(c) }, title) }

// Navigate 让窗口打开一个地址。
func Navigate(url string) { call(func(c *C.char) { C.rtqen_navigate(c) }, url) }

// Alert 弹一个系统的提示框（窗口还没开出来时用）。
func Alert(title, text string) {
	t, x := C.CString(title), C.CString(text)
	defer C.free(unsafe.Pointer(t))
	defer C.free(unsafe.Pointer(x))
	C.rtqen_alert(t, x)
}

// ActivateExisting 这个软件已经开着的话，把它的窗口拿到前面来。macOS 自己会这么做（同一个 .app 不会开两次），这里不用管。
func ActivateExisting() bool { return false }

// ChooseFolder 让用户选一个文件夹；没选返回空。不能在窗口的线程上调。
func ChooseFolder(start string) string {
	c := C.CString(start)
	defer C.free(unsafe.Pointer(c))
	r := C.rtqen_choose_folder(c)
	if r == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(r))
	return C.GoString(r)
}

// 电脑助手的小窗口：Mac 版还没有做，什么都不做。
func Compact(on bool)     {}
func StopKey(on bool)     {}
func AvoidPoint(x, y int) {}
func BeforeShot()         {}
func AfterShot()          {}
