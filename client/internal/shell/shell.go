// Package shell 是窗口：用系统自带的网页控件显示公司系统的页面。
// macOS 用 WKWebView，Windows 用 WebView2；别的系统没有窗口（只在开发时用）。
package shell

// Options 开窗口要的东西。
type Options struct {
	Title   string
	URL     string // 第一次打开的地址
	Origin  string // 本机入口的地址；这个地址以外的链接交给系统的浏览器打开
	DataDir string // 网页的缓存、登录状态放哪（Windows 用）
	Debug   bool
	// OnMenu 用户点了菜单里软件自己的项：retry（重新连接）、forget（退出这台电脑的登录）、about（关于）、sync（本地同步）、guide（使用教程）
	OnMenu func(id string)
}
