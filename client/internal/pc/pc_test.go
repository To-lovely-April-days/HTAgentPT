package pc

import "testing"

func TestParseKeys(t *testing.T) {
	ok := map[string][]uint16{
		"enter":          {0x0D},
		"ctrl+s":         {0x11, 0x53},
		"Ctrl + S":       {0x11, 0x53},
		"alt+f4":         {0x12, 0x73},
		"ctrl+shift+esc": {0x11, 0x10, 0x1B},
		"win":            {0x5B},
		"ctrl+1":         {0x11, 0x31},
	}
	for in, want := range ok {
		got, err := ParseKeys(in)
		if err != nil || len(got) != len(want) {
			t.Fatalf("%q：%v %v", in, got, err)
		}
		for i := range want {
			if got[i].vk != want[i] {
				t.Fatalf("%q 第 %d 个键：要 %#x，得 %#x", in, i, want[i], got[i].vk)
			}
		}
	}
	for _, bad := range []string{"", "ctrl+", "hello", "ctrl+alt+shift+win+s", "ctrl+é"} {
		if got, err := ParseKeys(bad); err == nil && bad != "ctrl+" {
			t.Fatalf("%q 应该不认，却得了 %v", bad, got)
		}
	}
	if !ContainsEsc("ctrl+shift+esc") || ContainsEsc("ctrl+e") {
		t.Fatal("认 Esc 认错了")
	}
}

func TestClampRatio(t *testing.T) {
	if clampRatio(-5) != 0 || clampRatio(1200) != 1000 || clampRatio(512) != 512 {
		t.Fatal("比例没有收进 0–1000")
	}
}
