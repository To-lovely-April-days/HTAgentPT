//go:build windows

package pc

// Windows 上的截屏和键鼠：直接叫系统的接口（GDI 截屏、SendInput 发键鼠），不带别的库。
// 进不去的地方：以管理员身份运行的软件（系统不让普通程序往里发键鼠）、锁屏和「是否允许此应用更改」那种提示。

import (
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"sync"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32 = windows.NewLazySystemDLL("user32.dll")
	gdi32  = windows.NewLazySystemDLL("gdi32.dll")

	pGetSystemMetrics   = user32.NewProc("GetSystemMetrics")
	pGetDC              = user32.NewProc("GetDC")
	pReleaseDC          = user32.NewProc("ReleaseDC")
	pSendInput          = user32.NewProc("SendInput")
	pGetCursorPos       = user32.NewProc("GetCursorPos")
	pCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	pCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	pSelectObject       = gdi32.NewProc("SelectObject")
	pBitBlt             = gdi32.NewProc("BitBlt")
	pDeleteObject       = gdi32.NewProc("DeleteObject")
	pDeleteDC           = gdi32.NewProc("DeleteDC")
)

const (
	smCxScreen = 0
	smCyScreen = 1

	srcCopy    = 0x00CC0020
	captureBlt = 0x40000000 // 连半透明的窗口一起截

	inputMouse    = 0
	inputKeyboard = 1

	mouseMove      = 0x0001
	mouseLeftDown  = 0x0002
	mouseLeftUp    = 0x0004
	mouseRightDown = 0x0008
	mouseRightUp   = 0x0010
	mouseWheel     = 0x0800
	mouseAbsolute  = 0x8000

	keyExtended = 0x0001
	keyUp       = 0x0002
	keyUnicode  = 0x0004

	vkReturn = 0x0D
	vkTab    = 0x09

	maxWidth  = 2200 // 再宽的屏幕（4K）截出来缩一半再传：模型用不上那么细，传起来还慢
	maxTyping = 2000
)

// 64 位 Windows 上的 INPUT 是 40 个字节：前 4 个字节是类型，空 4 个，后面 32 个是鼠标或键盘的内容。
type mouseInput struct {
	typ       uint32
	_         uint32
	dx, dy    int32
	mouseData uint32
	flags     uint32
	time      uint32
	_         uint32
	extra     uintptr
}

type keyInput struct {
	typ   uint32
	_     uint32
	vk    uint16
	scan  uint16
	flags uint32
	time  uint32
	_     uint32
	extra uintptr
	_     [8]byte
}

type bitmapInfo struct {
	size          uint32
	width, height int32
	planes        uint16
	bitCount      uint16
	compression   uint32
	sizeImage     uint32
	xPels, yPels  int32
	clrUsed       uint32
	clrImportant  uint32
	colors        [4]byte
}

type point struct{ x, y int32 }

// 这几个结构的大小系统是定死的，写错一个字节键鼠就发不出去：编译时就查。
var (
	_ [40]byte = [unsafe.Sizeof(mouseInput{})]byte{}
	_ [40]byte = [unsafe.Sizeof(keyInput{})]byte{}
	_ [44]byte = [unsafe.Sizeof(bitmapInfo{})]byte{}
)

var (
	mu      sync.Mutex
	lastPos point // 自己上一次动完鼠标停在哪
	havePos bool
)

func Supported() bool { return true }

func screenSize() (int, int) {
	w, _, _ := pGetSystemMetrics.Call(smCxScreen)
	h, _, _ := pGetSystemMetrics.Call(smCyScreen)
	return int(w), int(h)
}

// ScreenPoint 把 0–1000 的比例换成主屏幕上的像素位置。
func ScreenPoint(x, y int) (int, int) {
	w, h := screenSize()
	return clampRatio(x) * (w - 1) / 1000, clampRatio(y) * (h - 1) / 1000
}

func cursor() point {
	var p point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	return p
}

// Resync 忘掉「鼠标上次停在哪」：用户刚在小窗口里点过按钮、打过字（开始、同意、回答问题）之后叫一次。
// 他点完手还在挪鼠标，这一段不算抢；等助手自己下一次动完鼠标，再从那里开始盯。
func Resync() {
	mu.Lock()
	havePos = false
	mu.Unlock()
}

// UserMoved 从自己上一次动完到现在，鼠标是不是被人挪过（差几个像素以内不算，免得桌子一震就停）。
func UserMoved() bool {
	mu.Lock()
	defer mu.Unlock()
	if !havePos {
		return false
	}
	p := cursor()
	dx, dy := p.x-lastPos.x, p.y-lastPos.y
	return dx > 6 || dx < -6 || dy > 6 || dy < -6
}

// Screenshot 截主屏幕，返回 JPEG。
func Screenshot() ([]byte, error) {
	w, h := screenSize()
	if w <= 0 || h <= 0 {
		return nil, errors.New("读不到屏幕的大小")
	}
	screen, _, _ := pGetDC.Call(0)
	if screen == 0 {
		return nil, errors.New("截不了屏（拿不到屏幕）")
	}
	defer pReleaseDC.Call(0, screen)
	mem, _, _ := pCreateCompatibleDC.Call(screen)
	if mem == 0 {
		return nil, errors.New("截不了屏（内存不够）")
	}
	defer pDeleteDC.Call(mem)
	// 高写成负数：第一行就是最上面那一行
	bi := bitmapInfo{width: int32(w), height: -int32(h), planes: 1, bitCount: 32}
	bi.size = 40
	var bits unsafe.Pointer
	bmp, _, _ := pCreateDIBSection.Call(mem, uintptr(unsafe.Pointer(&bi)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bmp == 0 || bits == nil {
		return nil, errors.New("截不了屏（内存不够）")
	}
	defer pDeleteObject.Call(bmp)
	old, _, _ := pSelectObject.Call(mem, bmp)
	ok, _, _ := pBitBlt.Call(mem, 0, 0, uintptr(w), uintptr(h), screen, 0, 0, srcCopy|captureBlt)
	pSelectObject.Call(mem, old)
	if ok == 0 {
		return nil, errors.New("截不了屏（系统不让截，可能在锁屏或权限提示上）")
	}
	// 系统给的是 蓝绿红空 的顺序，换成 红绿蓝
	src := unsafe.Slice((*byte)(bits), w*h*4)
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	dst := img.Pix
	for i := 0; i+3 < len(src); i += 4 {
		dst[i], dst[i+1], dst[i+2], dst[i+3] = src[i+2], src[i+1], src[i], 255
	}
	if w > maxWidth {
		img = half(img)
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 75}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// half 把图缩成一半（每四个点取平均）。
func half(src *image.RGBA) *image.RGBA {
	w, h := src.Rect.Dx()/2, src.Rect.Dy()/2
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		a := src.Pix[(2*y)*src.Stride:]
		b := src.Pix[(2*y+1)*src.Stride:]
		d := dst.Pix[y*dst.Stride:]
		for x := 0; x < w; x++ {
			i, o := x*8, x*4
			for c := 0; c < 3; c++ {
				d[o+c] = uint8((uint(a[i+c]) + uint(a[i+4+c]) + uint(b[i+c]) + uint(b[i+4+c])) / 4)
			}
			d[o+3] = 255
		}
	}
	return dst
}

func sendMouse(in ...mouseInput) {
	for i := range in {
		in[i].typ = inputMouse
	}
	pSendInput.Call(uintptr(len(in)), uintptr(unsafe.Pointer(&in[0])), unsafe.Sizeof(in[0]))
}

func sendKeys(in ...keyInput) {
	for i := range in {
		in[i].typ = inputKeyboard
	}
	pSendInput.Call(uintptr(len(in)), uintptr(unsafe.Pointer(&in[0])), unsafe.Sizeof(in[0]))
}

// moveTo 把鼠标挪到比例位置上（主屏幕；系统用 0–65535 表示整块屏幕）。
func moveTo(x, y int) {
	sendMouse(mouseInput{dx: int32(clampRatio(x) * 65535 / 1000), dy: int32(clampRatio(y) * 65535 / 1000), flags: mouseMove | mouseAbsolute})
	time.Sleep(70 * time.Millisecond)
}

func press(k keyStroke, up bool) {
	var f uint32
	if k.ext {
		f |= keyExtended
	}
	if up {
		f |= keyUp
	}
	sendKeys(keyInput{vk: k.vk, flags: f})
}

func tap(vk uint16) {
	press(keyStroke{vk, false}, false)
	time.Sleep(15 * time.Millisecond)
	press(keyStroke{vk, false}, true)
}

// typeText 把字一个一个「打」出去：按字符发，不经过输入法，中文也直接出字。
func typeText(s string) {
	n := 0
	for _, r := range s {
		if n++; n > maxTyping {
			break
		}
		switch r {
		case '\r':
			continue
		case '\n':
			tap(vkReturn)
		case '\t':
			tap(vkTab)
		default:
			for _, u := range utf16.Encode([]rune{r}) {
				sendKeys(keyInput{scan: u, flags: keyUnicode}, keyInput{scan: u, flags: keyUnicode | keyUp})
			}
		}
		time.Sleep(8 * time.Millisecond)
	}
}

// Do 做一步。做完记下鼠标停在哪（下一步用来看用户有没有动鼠标）。
func Do(a Action) error {
	mu.Lock()
	defer mu.Unlock()
	defer func() { lastPos, havePos = cursor(), true }()
	switch a.Kind {
	case "click", "double", "right":
		moveTo(a.X, a.Y)
		down, up := uint32(mouseLeftDown), uint32(mouseLeftUp)
		if a.Kind == "right" {
			down, up = mouseRightDown, mouseRightUp
		}
		times := 1
		if a.Kind == "double" {
			times = 2
		}
		for i := 0; i < times; i++ {
			sendMouse(mouseInput{flags: down})
			time.Sleep(40 * time.Millisecond)
			sendMouse(mouseInput{flags: up})
			time.Sleep(70 * time.Millisecond)
		}
	case "type":
		if a.Text == "" {
			return errors.New("没有要打的字")
		}
		typeText(a.Text)
		if a.Enter {
			time.Sleep(60 * time.Millisecond)
			tap(vkReturn)
		}
	case "key":
		keys, err := ParseKeys(a.Keys)
		if err != nil {
			return err
		}
		for _, k := range keys {
			press(k, false)
			time.Sleep(25 * time.Millisecond)
		}
		for i := len(keys) - 1; i >= 0; i-- {
			press(keys[i], true)
			time.Sleep(15 * time.Millisecond)
		}
	case "scroll":
		moveTo(a.X, a.Y)
		n := a.Amount
		if n < 1 {
			n = 3
		}
		if n > 10 {
			n = 10
		}
		delta := int32(120 * n) // 往上滚是正的
		if a.Direction != "up" {
			delta = -delta
		}
		sendMouse(mouseInput{mouseData: uint32(delta), flags: mouseWheel})
	default:
		return errors.New("不认识的动作：" + a.Kind)
	}
	return nil
}
