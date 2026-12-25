//go:build !darwin && !windows

package shell

import "log"

// 别的系统没有窗口：只把本机入口开着（开发时用浏览器看）。

func Run(o Options) {
	log.Printf("没有窗口，用浏览器打开：%s", o.URL)
	select {}
}
func Eval(js string)           {}
func SetTitle(title string)    {}
func Navigate(url string)      {}
func Alert(title, text string) { log.Printf("%s：%s", title, text) }

func ActivateExisting() bool { return false }

// ChooseFolder 没有窗口就没法选。
func ChooseFolder(start string) string { return "" }
