package filesync

import (
	"errors"
	"os"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	shell32          = windows.NewLazySystemDLL("shell32.dll")
	kernel32         = windows.NewLazySystemDLL("kernel32.dll")
	pSHFileOperation = shell32.NewProc("SHFileOperationW")
	pGetDriveType    = kernel32.NewProc("GetDriveTypeW")
)

// SHFILEOPSTRUCTW（64 位下按自然对齐）
type shFileOp struct {
	hwnd      uintptr
	fn        uint32
	from      *uint16
	to        *uint16
	flags     uint16
	aborted   int32
	mappings  uintptr
	progTitle *uint16
}

// TrashName 这个系统上回收站叫什么。
const TrashName = "回收站"

// SystemTrash 把一个文件放进回收站（能从回收站里还原）。
func SystemTrash(path string) error {
	from, err := syscall.UTF16FromString(path)
	if err != nil {
		return err
	}
	from = append(from, 0) // 要两个 0 结尾
	op := shFileOp{
		fn:   0x0003, // FO_DELETE
		from: &from[0],
		// FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
		flags: 0x0040 | 0x0010 | 0x0004 | 0x0400,
	}
	r, _, _ := pSHFileOperation.Call(uintptr(unsafe.Pointer(&op)))
	if r != 0 || op.aborted != 0 {
		return errors.New("放不进回收站")
	}
	return nil
}

// DefaultParent 同步文件夹默认建在哪：有 D 盘（本机硬盘）就放 D 盘，没有就放自己的个人文件夹。
func DefaultParent() string {
	d, _ := syscall.UTF16PtrFromString(`D:\`)
	if t, _, _ := pGetDriveType.Call(uintptr(unsafe.Pointer(d))); t == 3 { // DRIVE_FIXED
		if f, err := os.CreateTemp(`D:\`, ".rtqen-*"); err == nil {
			f.Close()
			os.Remove(f.Name())
			return `D:\`
		}
	}
	home, _ := os.UserHomeDir()
	return home
}
