package main

// 电脑助手：页面（小窗口）要软件在这台电脑上做的事——收成小窗口、截屏、动鼠标、敲键盘。
// 「要做什么」是公司服务器上的助手一步一步定的；页面把每一步拿到这里来做，做完把结果送回去。
// 这几个地址只有软件自己的窗口能用（本机入口认暗号），别的程序、别的网页叫不动。

import (
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"runtime"

	"rtqen/client/internal/local"
	"rtqen/client/internal/pc"
	"rtqen/client/internal/shell"
)

func (a *app) pcHTTP(w http.ResponseWriter, r *http.Request, name string) {
	post := r.Method == http.MethodPost
	switch {
	case name == "info" && r.Method == http.MethodGet:
		local.WriteJSON(w, 200, map[string]any{"supported": pc.Supported(), "os": runtime.GOOS})

	case name == "compact" && post:
		// 收成小窗口 / 回到主窗口
		var body struct{ On bool }
		json.NewDecoder(r.Body).Decode(&body)
		if !body.On {
			shell.StopKey(false)
		}
		log.Printf("电脑助手：页面要%s", map[bool]string{true: "收成小窗口", false: "回到主窗口"}[body.On])
		shell.Compact(body.On)
		if body.On {
			pc.Resync()
		}
		local.WriteJSON(w, 200, map[string]any{})

	case name == "working" && post:
		// 助手开始干活 / 停了：干活时按 Esc 能停下；开始时记下鼠标在哪（用户刚按过回车、点过按钮）
		var body struct{ On bool }
		json.NewDecoder(r.Body).Decode(&body)
		shell.StopKey(body.On)
		pc.Resync()
		local.WriteJSON(w, 200, map[string]any{})

	case name == "resync" && post:
		// 用户刚在小窗口里点了「同意」或回答了问题：鼠标是他自己挪的，不算抢
		pc.Resync()
		local.WriteJSON(w, 200, map[string]any{})

	case name == "shot" && post:
		if !pc.Supported() {
			local.WriteJSON(w, 200, map[string]any{"ok": false, "error": pc.ErrUnsupported.Error()})
			return
		}
		shell.BeforeShot()
		img, err := pc.Screenshot()
		shell.AfterShot()
		if err != nil {
			log.Printf("电脑助手：截屏没成：%v", err)
			local.WriteJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		local.WriteJSON(w, 200, map[string]any{"ok": true, "image": base64.StdEncoding.EncodeToString(img)})

	case name == "act" && post:
		var body struct {
			Kind      string
			X, Y      int
			Text      string
			Enter     bool
			Keys      string
			Direction string
			Amount    int
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			local.WriteJSON(w, 200, map[string]any{"ok": false, "error": "这一步没读懂"})
			return
		}
		if !pc.Supported() {
			local.WriteJSON(w, 200, map[string]any{"ok": false, "error": pc.ErrUnsupported.Error()})
			return
		}
		// 用户自己动了鼠标：这一步不做，让助手停下
		if pc.UserMoved() {
			local.WriteJSON(w, 200, map[string]any{"ok": false, "moved": true})
			return
		}
		if body.Kind == "click" || body.Kind == "double" || body.Kind == "right" || body.Kind == "scroll" {
			shell.AvoidPoint(pc.ScreenPoint(body.X, body.Y)) // 要点的地方被小窗口挡着就先挪开
		}
		// 助手自己要按 Esc 时，「按 Esc 停下」先让开，不然会把自己停掉
		esc := body.Kind == "key" && pc.ContainsEsc(body.Keys)
		if esc {
			shell.StopKey(false)
		}
		err := pc.Do(pc.Action{Kind: body.Kind, X: body.X, Y: body.Y, Text: body.Text, Enter: body.Enter,
			Keys: body.Keys, Direction: body.Direction, Amount: body.Amount})
		if esc {
			shell.StopKey(true)
		}
		if err != nil {
			log.Printf("电脑助手：%s 没做成：%v", body.Kind, err)
			local.WriteJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		log.Printf("电脑助手：%s", body.Kind) // 只记动作的种类，不记打了什么字
		local.WriteJSON(w, 200, map[string]any{"ok": true})

	default:
		http.NotFound(w, r)
	}
}
