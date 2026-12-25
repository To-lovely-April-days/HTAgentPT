//go:build !darwin && !windows

package store

import (
	"errors"
	"os"
	"path/filepath"
)

// 别的系统（只在开发时用）：直接存成只有自己能读的文件。

// ErrNotFound 这台电脑上没有存钥匙。
var ErrNotFound = errors.New("没有存钥匙")

func secretPath() string { return filepath.Join(Dir(), "key.bin") }

// SaveSecret 存钥匙。
func SaveSecret(data []byte) error { return os.WriteFile(secretPath(), data, 0o600) }

// LoadSecret 读钥匙。
func LoadSecret() ([]byte, error) {
	raw, err := os.ReadFile(secretPath())
	if err != nil || len(raw) == 0 {
		return nil, ErrNotFound
	}
	return raw, nil
}

// DeleteSecret 删钥匙。
func DeleteSecret() error { os.Remove(secretPath()); return nil }
