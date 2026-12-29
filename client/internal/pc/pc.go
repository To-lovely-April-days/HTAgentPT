// Package pc 是「电脑助手」的手和眼：截屏、动鼠标、敲键盘。
// 现在只有 Windows 版；别的系统上 Supported 是假的，每个动作都回「这台电脑还不支持」。
//
// 位置一律用 0–1000 的比例（左上角 0,0，右下角 1000,1000），不用像素：模型报的就是比例，
// 屏幕缩放（125%、150%）怎么设也不用换算。只管主屏幕。
package pc

import (
	"errors"
	"strings"
)

// ErrUnsupported 这个系统上还没有做。
var ErrUnsupported = errors.New("这台电脑的系统还不支持电脑助手（现在只有 Windows 版）")

// Action 是一步动作。Kind：click 点 / double 双击 / right 右键 / type 打字 / key 按键 / scroll 滚动。
type Action struct {
	Kind      string
	X, Y      int    // 0–1000 的比例；type、key 不用
	Text      string // type 打的字
	Enter     bool   // type 打完按不按回车
	Keys      string // key 按的键：enter、ctrl+s 这样的写法
	Direction string // scroll：up / down
	Amount    int    // scroll 滚几格
}

// 能按的键和它们的编号（Windows 的虚拟键码）。ext 是「扩展键」（方向键、Delete 这些，不标的话有的软件会当成小键盘上的键）。
var keyCodes = map[string]struct {
	vk  uint16
	ext bool
}{
	"enter": {0x0D, false}, "esc": {0x1B, false}, "tab": {0x09, false}, "space": {0x20, false}, "backspace": {0x08, false},
	"delete": {0x2E, true}, "up": {0x26, true}, "down": {0x28, true}, "left": {0x25, true}, "right": {0x27, true},
	"home": {0x24, true}, "end": {0x23, true}, "pageup": {0x21, true}, "pagedown": {0x22, true},
	"win": {0x5B, true}, "ctrl": {0x11, false}, "alt": {0x12, false}, "shift": {0x10, false},
	"f1": {0x70, false}, "f2": {0x71, false}, "f3": {0x72, false}, "f4": {0x73, false}, "f5": {0x74, false}, "f6": {0x75, false},
	"f7": {0x76, false}, "f8": {0x77, false}, "f9": {0x78, false}, "f10": {0x79, false}, "f11": {0x7A, false}, "f12": {0x7B, false},
}

type keyStroke struct {
	vk  uint16
	ext bool
}

// ParseKeys 把 "ctrl+s" 这样的写法拆成要按的键，按顺序按下、倒着松开。不认识的键报错。
func ParseKeys(keys string) ([]keyStroke, error) {
	var out []keyStroke
	for _, p := range strings.FieldsFunc(strings.ToLower(keys), func(r rune) bool { return r == '+' || r == ' ' }) {
		if k, ok := keyCodes[p]; ok {
			out = append(out, keyStroke{k.vk, k.ext})
			continue
		}
		if len(p) == 1 && (p[0] >= 'a' && p[0] <= 'z' || p[0] >= '0' && p[0] <= '9') {
			c := p[0]
			if c >= 'a' {
				c -= 'a' - 'A'
			}
			out = append(out, keyStroke{uint16(c), false}) // 字母、数字的编号就是它的大写字符
			continue
		}
		return nil, errors.New("不认识的键：" + p)
	}
	if len(out) == 0 || len(out) > 4 {
		return nil, errors.New("按键写得不对：" + keys)
	}
	return out, nil
}

// ContainsEsc 这次按键里有没有 Esc（Esc 同时是「停下」的快捷键，助手自己要按时得先让开）。
func ContainsEsc(keys string) bool {
	for _, p := range strings.FieldsFunc(strings.ToLower(keys), func(r rune) bool { return r == '+' || r == ' ' }) {
		if p == "esc" {
			return true
		}
	}
	return false
}

func clampRatio(v int) int {
	if v < 0 {
		return 0
	}
	if v > 1000 {
		return 1000
	}
	return v
}
