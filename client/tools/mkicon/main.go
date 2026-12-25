// mkicon 把一张带白边的方图标截图收拾成软件图标：找出图标本身的范围，四个圆角外面的白底变透明，再缩放成各个尺寸。
//
//	go run ./tools/mkicon <原图.png> <输出目录>
//
// 输出：icon-<尺寸>.png（铺满，Windows 用），mac-<尺寸>.png（四周留边，macOS 的图标都这样）。
package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log"
	"os"
	"path/filepath"
)

func white(c color.NRGBA) bool { return c.R > 236 && c.G > 236 && c.B > 236 }

// resize 缩放（面积平均，放大时就是取最近的几个点平均），结果是带透明度的图。
func resize(src *image.NRGBA, size int) *image.NRGBA {
	dst := image.NewNRGBA(image.Rect(0, 0, size, size))
	sw, sh := src.Bounds().Dx(), src.Bounds().Dy()
	for y := 0; y < size; y++ {
		y0, y1 := float64(y)*float64(sh)/float64(size), float64(y+1)*float64(sh)/float64(size)
		for x := 0; x < size; x++ {
			x0, x1 := float64(x)*float64(sw)/float64(size), float64(x+1)*float64(sw)/float64(size)
			var r, g, b, a, wsum float64
			for sy := int(y0); float64(sy) < y1 && sy < sh; sy++ {
				wy := min(y1, float64(sy+1)) - max(y0, float64(sy))
				for sx := int(x0); float64(sx) < x1 && sx < sw; sx++ {
					wx := min(x1, float64(sx+1)) - max(x0, float64(sx))
					c := src.NRGBAAt(sx, sy)
					w := wx * wy
					al := float64(c.A) / 255 * w
					r, g, b, a = r+float64(c.R)*al, g+float64(c.G)*al, b+float64(c.B)*al, a+al
					wsum += w
				}
			}
			if a > 0 {
				dst.SetNRGBA(x, y, color.NRGBA{uint8(r/a + .5), uint8(g/a + .5), uint8(b/a + .5), uint8(a/wsum*255 + .5)})
			}
		}
	}
	return dst
}

func save(img image.Image, path string) {
	f, err := os.Create(path)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		log.Fatal(err)
	}
}

func main() {
	if len(os.Args) != 3 {
		log.Fatal("用法：mkicon <原图.png> <输出目录>")
	}
	f, err := os.Open(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	raw, err := png.Decode(f)
	f.Close()
	if err != nil {
		log.Fatal(err)
	}
	b := raw.Bounds()
	src := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			src.Set(x, y, raw.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	w, h := b.Dx(), b.Dy()

	// 从四边往里把连着的白底找出来（图标里面的白字不连着边，不会被算进去）
	outside := make([]bool, w*h)
	var stack []int
	push := func(x, y int) {
		if x < 0 || y < 0 || x >= w || y >= h || outside[y*w+x] || !white(src.NRGBAAt(x, y)) {
			return
		}
		outside[y*w+x] = true
		stack = append(stack, y*w+x)
	}
	for x := 0; x < w; x++ {
		push(x, 0)
		push(x, h-1)
	}
	for y := 0; y < h; y++ {
		push(0, y)
		push(w-1, y)
	}
	for len(stack) > 0 {
		p := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		x, y := p%w, p/w
		push(x+1, y)
		push(x-1, y)
		push(x, y+1)
		push(x, y-1)
	}
	x0, y0, x1, y1 := w, h, 0, 0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if outside[y*w+x] {
				src.SetNRGBA(x, y, color.NRGBA{})
				continue
			}
			x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x+1), max(y1, y+1)
		}
	}
	// 边上那一圈半白的点（原图的抗锯齿）改成半透明，不然放在深色背景上有一圈白边
	edge := func(x, y int) bool {
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				nx, ny := x+dx, y+dy
				if nx >= 0 && ny >= 0 && nx < w && ny < h && outside[ny*w+nx] {
					return true
				}
			}
		}
		return false
	}
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			if outside[y*w+x] || !edge(x, y) {
				continue
			}
			c := src.NRGBAAt(x, y)
			light := (int(c.R) + int(c.G) + int(c.B)) / 3
			if light > 150 {
				c.A = uint8(max(0, 255-(light-150)*255/90))
				src.SetNRGBA(x, y, c)
			}
		}
	}
	// 裁成正方形（以图标的中心为准）
	side := max(x1-x0, y1-y0)
	cx, cy := (x0+x1)/2, (y0+y1)/2
	sq := image.NewNRGBA(image.Rect(0, 0, side, side))
	for y := 0; y < side; y++ {
		for x := 0; x < side; x++ {
			sx, sy := cx-side/2+x, cy-side/2+y
			if sx >= 0 && sy >= 0 && sx < w && sy < h {
				sq.SetNRGBA(x, y, src.NRGBAAt(sx, sy))
			}
		}
	}
	fmt.Printf("图标范围 %d,%d – %d,%d，裁成 %d×%d\n", x0, y0, x1, y1, side, side)

	out := os.Args[2]
	os.MkdirAll(out, 0o755)
	for _, size := range []int{16, 32, 48, 64, 128, 256, 512, 1024} {
		full := resize(sq, size)
		save(full, filepath.Join(out, fmt.Sprintf("icon-%d.png", size)))
		// macOS：1024 的画布里图标占 824，四周留边
		inner := size * 824 / 1024
		small := resize(sq, inner)
		canvas := image.NewNRGBA(image.Rect(0, 0, size, size))
		off := (size - inner) / 2
		for y := 0; y < inner; y++ {
			for x := 0; x < inner; x++ {
				canvas.SetNRGBA(off+x, off+y, small.NRGBAAt(x, y))
			}
		}
		save(canvas, filepath.Join(out, fmt.Sprintf("mac-%d.png", size)))
	}
}
