// Package store 管这台电脑上存的东西：钥匙（加密存，Windows 用系统的 DPAPI，macOS 用钥匙串）和几项不保密的设置。
package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
)

// AppName 是设置文件夹的名字。
const AppName = "RTQEN"

// Dir 是这个软件自己的文件夹（放设置、日志、网页的缓存）。
func Dir() string {
	// 开发时可以另指一个地方，不碰正在用的那份
	if dir := os.Getenv("RTQEN_DIR"); dir != "" {
		os.MkdirAll(dir, 0o700)
		return dir
	}
	base, err := os.UserConfigDir()
	if err != nil {
		base = os.TempDir()
	}
	dir := filepath.Join(base, AppName)
	os.MkdirAll(dir, 0o700)
	return dir
}

// Config 是不保密的设置。
type Config struct {
	Secret   string `json:"secret"`   // 窗口进本机入口用的暗号，别的程序进不来
	DeviceID string `json:"deviceId"` // 这台电脑的编号（登录换钥匙时报给公司服务器）
}

func random(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// LoadConfig 读设置；第一次运行时生成。
func LoadConfig() Config {
	path := filepath.Join(Dir(), "config.json")
	var c Config
	if raw, err := os.ReadFile(path); err == nil {
		json.Unmarshal(raw, &c)
	}
	changed := false
	if c.Secret == "" {
		c.Secret, changed = random(24), true
	}
	if c.DeviceID == "" {
		c.DeviceID, changed = random(8), true
	}
	if changed {
		raw, _ := json.MarshalIndent(c, "", "  ")
		os.WriteFile(path, raw, 0o600)
	}
	return c
}
