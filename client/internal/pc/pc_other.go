//go:build !windows

package pc

// 别的系统还没有做。

func Supported() bool                 { return false }
func Screenshot() ([]byte, error)     { return nil, ErrUnsupported }
func Do(a Action) error               { return ErrUnsupported }
func UserMoved() bool                 { return false }
func Resync()                         {}
func ScreenPoint(x, y int) (int, int) { return 0, 0 }
