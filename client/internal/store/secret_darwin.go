package store

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

// macOS：钥匙放在登录钥匙串里（跟着电脑的登录密码加密）。
// 用系统自带的 security 命令读写，并且允许本机的程序不弹窗读取（-A）：
// 这个软件没有苹果的开发者签名，每次更新后系统都会把它当成另一个程序，不这样的话每次更新都要输一遍电脑密码。
// 保护程度和 Windows 的 DPAPI 一样：换一个系统账号、或者把硬盘拿走，都读不出来。
const (
	kcService = "RTQEN"
	kcAccount = "tunnel-key"
	security  = "/usr/bin/security"
)

// ErrNotFound 这台电脑上没有存钥匙。
var ErrNotFound = errors.New("没有存钥匙")

// SaveSecret 存钥匙（覆盖原来的）。
func SaveSecret(data []byte) error {
	// 密文走标准输入，不出现在命令行参数里（参数本机别的程序看得到）
	cmd := exec.Command(security, "-i")
	cmd.Stdin = strings.NewReader(fmt.Sprintf("add-generic-password -U -A -s %s -a %s -w %s\n", kcService, kcAccount,
		base64.StdEncoding.EncodeToString(data)))
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("存进钥匙串没成：%v", err)
	}
	// security -i 里的命令出错时自己不返回错，要再读一遍确认
	got, err := LoadSecret()
	if err != nil || !bytes.Equal(got, data) {
		return errors.New("存进钥匙串没成")
	}
	return nil
}

// LoadSecret 读钥匙。
func LoadSecret() ([]byte, error) {
	out, err := exec.Command(security, "find-generic-password", "-s", kcService, "-a", kcAccount, "-w").Output()
	if err != nil {
		return nil, ErrNotFound
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(out)))
	if err != nil || len(data) == 0 {
		return nil, ErrNotFound
	}
	return data, nil
}

// DeleteSecret 删钥匙。
func DeleteSecret() error {
	exec.Command(security, "delete-generic-password", "-s", kcService, "-a", kcAccount).Run()
	return nil
}
