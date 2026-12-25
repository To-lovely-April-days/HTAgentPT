package filesync

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"
)

const (
	// MaxFile 单个文件最大多大（两个方向都一样）。服务器的物理上限也是这个数。
	MaxFile = 512 << 20
	// 服务器上文件名、文件夹名最长多少个字
	maxFileName   = 160
	maxFolderName = 60
	maxDepth      = 20
	partSuffix    = ".rtqen-part"
	// Marker 放在同步文件夹里的记号：软件靠它认「这确实是那个同步文件夹」，找不到就停下，不当成文件全被删了
	Marker = ".rtqen-sync"
	// CopyTag 两边都改了的时候，电脑上那份的名字后面加这个
	CopyTag = "（电脑上的副本）"
)

// Skipped 是一个没同步的文件和原因。
type Skipped struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
	Detail string `json:"detail"`
}

// ignored 软件和系统自己用的临时文件：不同步，也不提。
func ignored(name string) bool {
	low := strings.ToLower(name)
	switch {
	case strings.HasPrefix(name, "."), strings.HasPrefix(name, "~$"), strings.HasSuffix(name, "~"):
		return true
	case low == "thumbs.db", low == "desktop.ini", low == "ehthumbs.db":
		return true
	}
	for _, s := range []string{".tmp", ".temp", ".part", ".crdownload", ".download", partSuffix} {
		if strings.HasSuffix(low, s) {
			return true
		}
	}
	return false
}

// badName 这个名字在这台电脑上能不能当文件名；不能的话返回原因。
func badName(name string) string {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") {
		return "名字不能用"
	}
	if runtime.GOOS != "windows" {
		return ""
	}
	if strings.ContainsAny(name, `\:*?"<>|`) {
		return `名字里有 Windows 不让用的符号（\ : * ? " < > |）`
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return "名字结尾是点或空格，Windows 上存不了"
	}
	base := strings.ToUpper(strings.SplitN(name, ".", 2)[0])
	switch base {
	case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return "这个名字是 Windows 留着自己用的"
	}
	return ""
}

// encryptedHead 是公司加密软件加过密的文件的开头（和服务器上认的是同一个）。
var encryptedHead = []byte{0x00, 0x00, 0x5B, 0x00, 0xE5, 0x8B, 0x87, 0x65}

func isEncrypted(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, len(encryptedHead))
	n, _ := io.ReadFull(f, head)
	return n == len(encryptedHead) && bytes.Equal(head, encryptedHead)
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// abs 把相对路径变成电脑上的完整路径。
func abs(root, rel string) string { return filepath.Join(root, filepath.FromSlash(rel)) }

// Tree 是电脑上扫出来的样子。
type Tree struct {
	Files   map[string]Local
	Dirs    map[string]string // 认路径用的 → 显示用的
	Skipped []Skipped
	// Held 是这一轮不要动的路径（没同步的那些）：电脑上明明有，不能当成「删了」
	Held     map[string]bool
	HeldDirs []string
}

// IsHeld 这个路径这一轮要不要放着不动。
func (t Tree) IsHeld(key string) bool {
	if t.Held[key] {
		return true
	}
	for _, d := range t.HeldDirs {
		if strings.HasPrefix(key, d+"/") {
			return true
		}
	}
	return false
}

// Scan 扫同步文件夹：tops 是要同步的那几个最外层文件夹（电脑上还没有的跳过），rootFiles 是最外层的散文件要不要。
// 只看文件的名字、大小、改动时间，不读内容（是不是被加密了，到要上传的时候再看）。
func Scan(root string, tops []string, rootFiles bool) (Tree, error) {
	t := Tree{Files: map[string]Local{}, Dirs: map[string]string{}, Held: map[string]bool{}}
	skip := func(rel, reason, detail string) {
		t.Skipped = append(t.Skipped, Skipped{rel, reason, detail})
		t.Held[Key(rel)] = true
	}
	add := func(rel string, d fs.DirEntry) {
		name := d.Name()
		info, err := d.Info()
		if err != nil || !info.Mode().IsRegular() {
			return
		}
		k := Key(rel)
		if _, dup := t.Files[k]; dup {
			t.Skipped = append(t.Skipped, Skipped{rel, "名字只差大小写", "同一个文件夹里有两个名字只差大小写的文件，服务器上分不开，只同步了一个"})
			return
		}
		switch {
		case utf8.RuneCountInString(name) > maxFileName:
			skip(rel, "名字太长", "文件名最长 160 个字，改短一点就能同步")
		case info.Size() == 0:
			skip(rel, "空文件", "文件里什么都没有（0 字节），有内容以后会自动同步")
		case info.Size() > MaxFile:
			skip(rel, "超过 512 MB", "单个文件最大 512 MB，这份 "+sizeText(info.Size())+"，没上传")
		default:
			t.Files[k] = Local{Path: rel, Size: info.Size(), MTime: info.ModTime().UnixNano()}
			return
		}
	}
	var walk func(rel string, depth int) error
	walk = func(rel string, depth int) error {
		entries, err := os.ReadDir(abs(root, rel))
		if err != nil {
			return err
		}
		for _, d := range entries {
			name := d.Name()
			if ignored(name) || d.Type()&fs.ModeSymlink != 0 {
				continue
			}
			child := rel + "/" + name
			if !d.IsDir() {
				add(child, d)
				continue
			}
			switch {
			case depth >= maxDepth:
				t.Skipped = append(t.Skipped, Skipped{child, "文件夹套得太深", "最多套 20 层"})
				t.HeldDirs = append(t.HeldDirs, Key(child))
			case utf8.RuneCountInString(name) > maxFolderName:
				t.Skipped = append(t.Skipped, Skipped{child, "文件夹名字太长", "文件夹名最长 60 个字，改短一点就能同步"})
				t.HeldDirs = append(t.HeldDirs, Key(child))
			case t.Dirs[Key(child)] != "":
				t.Skipped = append(t.Skipped, Skipped{child, "名字只差大小写", "和另一个文件夹的名字只差大小写，服务器上分不开"})
			default:
				t.Dirs[Key(child)] = child
				if err := walk(child, depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, top := range tops {
		st, err := os.Stat(abs(root, top))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return t, err
		}
		if !st.IsDir() {
			continue
		}
		t.Dirs[Key(top)] = top
		if err := walk(top, 1); err != nil {
			return t, err
		}
	}
	if rootFiles {
		entries, err := os.ReadDir(root)
		if err != nil {
			return t, err
		}
		for _, d := range entries {
			if d.IsDir() || ignored(d.Name()) || d.Type()&fs.ModeSymlink != 0 {
				continue
			}
			add(d.Name(), d)
		}
	}
	return t, nil
}

// TopDirs 同步文件夹里最外层有哪些文件夹（显示用的名字）。
func TopDirs(root string) ([]string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, d := range entries {
		if d.IsDir() && !ignored(d.Name()) && d.Type()&fs.ModeSymlink == 0 {
			out = append(out, d.Name())
		}
	}
	return out, nil
}

func sizeText(n int64) string {
	switch {
	case n >= 1<<30:
		return trimZero(float64(n)/(1<<30)) + " GB"
	case n >= 1<<20:
		return trimZero(float64(n)/(1<<20)) + " MB"
	case n >= 1<<10:
		return trimZero(float64(n)/(1<<10)) + " KB"
	}
	return trimZero(float64(n)) + " 字节"
}

func trimZero(f float64) string {
	s := strings.TrimRight(strings.TrimRight(formatFloat(f), "0"), ".")
	if s == "" {
		return "0"
	}
	return s
}

func formatFloat(f float64) string {
	// 一位小数就够了
	n := int64(f*10 + 0.5)
	return itoa(n/10) + "." + itoa(n%10)
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// copyName 给「电脑上的副本」起名字：在扩展名前面加上记号，已经有了就加 2、3……
func copyName(rel string, taken func(rel string) bool) string {
	dir, name := "", rel
	if i := strings.LastIndex(rel, "/"); i >= 0 {
		dir, name = rel[:i+1], rel[i+1:]
	}
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 1; i < 100; i++ {
		tag := CopyTag
		if i > 1 {
			tag = strings.TrimSuffix(CopyTag, "）") + " " + itoa(int64(i)) + "）"
		}
		// 名字太长时把前面截短，记号和扩展名留全
		s := []rune(stem)
		if room := maxFileName - utf8.RuneCountInString(tag) - utf8.RuneCountInString(ext); len(s) > room && room > 0 {
			s = s[:room]
		}
		cand := dir + string(s) + tag + ext
		if !taken(cand) {
			return cand
		}
	}
	return dir + stem + CopyTag + ext
}
