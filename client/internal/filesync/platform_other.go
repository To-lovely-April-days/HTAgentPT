//go:build !darwin && !windows

package filesync

import (
	"os"
	"path/filepath"
)

// TrashName 这个系统上回收站叫什么。
const TrashName = "回收站"

// SystemTrash 别的系统上（只在开发时用）挪到一个 .rtqen-trash 文件夹里。
func SystemTrash(path string) error {
	dir := filepath.Join(filepath.Dir(path), ".rtqen-trash")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return os.Rename(path, filepath.Join(dir, filepath.Base(path)))
}

// DefaultParent 同步文件夹默认建在哪。
func DefaultParent() string {
	home, _ := os.UserHomeDir()
	return home
}
