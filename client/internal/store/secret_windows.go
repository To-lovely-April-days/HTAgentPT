package store

import (
	"errors"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows：钥匙用系统的 DPAPI 加密后存成文件。只有这台电脑上的这个 Windows 账号解得开。

// ErrNotFound 这台电脑上没有存钥匙。
var ErrNotFound = errors.New("没有存钥匙")

func secretPath() string { return filepath.Join(Dir(), "key.bin") }

func blob(b []byte) *windows.DataBlob {
	if len(b) == 0 {
		return &windows.DataBlob{}
	}
	return &windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}

func take(b *windows.DataBlob) []byte {
	out := make([]byte, b.Size)
	copy(out, unsafe.Slice(b.Data, b.Size))
	windows.LocalFree(windows.Handle(unsafe.Pointer(b.Data)))
	return out
}

// SaveSecret 存钥匙（覆盖原来的）。
func SaveSecret(data []byte) error {
	var out windows.DataBlob
	if err := windows.CryptProtectData(blob(data), nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return err
	}
	tmp := secretPath() + ".tmp"
	if err := os.WriteFile(tmp, take(&out), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, secretPath())
}

// LoadSecret 读钥匙。
func LoadSecret() ([]byte, error) {
	raw, err := os.ReadFile(secretPath())
	if err != nil || len(raw) == 0 {
		return nil, ErrNotFound
	}
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(blob(raw), nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, ErrNotFound // 换了电脑或者换了 Windows 账号：解不开，当作没有
	}
	return take(&out), nil
}

// DeleteSecret 删钥匙。
func DeleteSecret() error {
	err := os.Remove(secretPath())
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
