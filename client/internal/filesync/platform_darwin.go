package filesync

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#include <stdlib.h>

static int rtqen_trash(const char *path) {
    @autoreleasepool {
        NSURL *u = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        NSError *err = nil;
        return [[NSFileManager defaultManager] trashItemAtURL:u resultingItemURL:nil error:&err] ? 0 : 1;
    }
}
*/
import "C"

import (
	"errors"
	"os"
	"unsafe"
)

// TrashName 这个系统上回收站叫什么。
const TrashName = "废纸篓"

// SystemTrash 把一个文件放进废纸篓（能从废纸篓里放回原处）。
func SystemTrash(path string) error {
	c := C.CString(path)
	defer C.free(unsafe.Pointer(c))
	if C.rtqen_trash(c) != 0 {
		return errors.New("放不进废纸篓")
	}
	return nil
}

// DefaultParent 同步文件夹默认建在哪：自己的个人文件夹里。
func DefaultParent() string {
	home, _ := os.UserHomeDir()
	return home
}
