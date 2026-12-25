// Package filesync 是资料夹的本地同步：把「我的资料夹」里勾选的文件夹放一份到电脑上，两边互相跟着变。
//
// 规矩（和用户定的）：
//   - 电脑上新放进去的、改了的：传上去（改了的当新版本，照旧要主管审核）
//   - 服务器上新的、变了的：下到电脑上
//   - 电脑上删了：服务器上那份进「最近删除」
//   - 服务器上删了：电脑上那份进回收站
//   - 两边都改了：两份都留，电脑上那份改名叫「…（电脑上的副本）」
//
// 这个文件只管「对比三样东西、决定要做什么」，不碰磁盘和网络，方便测。
package filesync

import (
	"path"
	"sort"
	"strings"
)

// Key 是认路径用的：不分大小写（服务器上同一个文件夹里名字不分大小写，Windows 和 macOS 的磁盘一般也不分）。
func Key(p string) string { return strings.ToLower(p) }

// Local 是电脑上的一个文件。
type Local struct {
	Path  string // 相对同步文件夹的路径，用 / 分隔
	Size  int64
	MTime int64 // 改动时间，纳秒
}

// RFile 是服务器上的一个文件（现在显示的那一版）。
type RFile struct {
	ID       string
	Path     string
	FolderID string // 空的是最外层
	Size     int64
	Version  int
}

// FileState 是上次同步好的时候两边的样子。
type FileState struct {
	Path     string `json:"path"`
	RemoteID string `json:"remoteId"`
	Version  int    `json:"version"`
	Size     int64  `json:"size"`
	MTime    int64  `json:"mtime"`
	Hash     string `json:"hash"`
}

// Kind 是要做的事。
type Kind int

const (
	Upload       Kind = iota // 电脑上新的：传上去
	UploadVer                // 电脑上改了：当新版本传上去
	Download                 // 服务器上新的或变了：下到电脑上
	DeleteRemote             // 电脑上删了：服务器上那份进「最近删除」
	TrashLocal               // 服务器上删了：电脑上那份进回收站
	Conflict                 // 两边都改了：电脑上那份改名留着，再把服务器上的下下来
	Adopt                    // 两边都有、以前没同步过：内容一样就认下，不一样按两边都改了办
	MoveRemote               // 电脑上改了名字或挪了地方：服务器上跟着改
	MoveLocal                // 服务器上改了名字或挪了地方：电脑上跟着改
	Forget                   // 两边都没了：忘掉
)

// Action 是一件要做的事。
type Action struct {
	Kind   Kind
	Path   string     // 做完以后这个文件在哪
	From   string     // MoveRemote / MoveLocal：原来在哪
	State  *FileState // 上次同步好的样子（有的话）
	Remote *RFile     // 服务器上现在的样子（有的话）
}

// IsDelete 这件事是不是删东西（要删的太多时先停下来问）。
func (a Action) IsDelete() bool { return a.Kind == DeleteRemote || a.Kind == TrashLocal }

// Plan 对比「上次同步好的样子、电脑上现在的、服务器上现在的」，给出要做的事。
// changed 说电脑上的这个文件和上次同步好的时候比内容变没变；hash 给电脑上一个文件的内容指纹（读不了时第二个值是 false）。
func Plan(state map[string]*FileState, local map[string]Local, remote map[string]RFile,
	changed func(key string) bool, hash func(key string) (string, bool)) []Action {

	var out []Action
	skip := map[string]bool{}

	// 服务器上改了名字或挪了地方：同一个文件编号出现在别的路径上
	byID := make(map[string]string, len(remote))
	for k, r := range remote {
		byID[r.ID] = k
	}
	for _, k := range sortedKeys(state) {
		s := state[k]
		if r, ok := remote[k]; ok && r.ID == s.RemoteID {
			continue
		}
		k2, moved := byID[s.RemoteID]
		if !moved || k2 == k {
			continue
		}
		if _, has := local[k]; !has {
			continue // 电脑上已经没有了：按「服务器上新的」下回来
		}
		if _, taken := local[k2]; taken {
			continue
		}
		if _, known := state[k2]; known {
			continue
		}
		if _, still := remote[k]; still {
			continue // 原来的位置上又有了别的文件：不猜，按普通情况办
		}
		r := remote[k2]
		out = append(out, Action{Kind: MoveLocal, From: s.Path, Path: r.Path, State: s, Remote: &r})
		skip[k], skip[k2] = true, true
	}

	keys := map[string]struct{}{}
	for k := range state {
		keys[k] = struct{}{}
	}
	for k := range local {
		keys[k] = struct{}{}
	}
	for k := range remote {
		keys[k] = struct{}{}
	}
	var newLocal, goneLocal []string
	for _, k := range sortedKeys(keys) {
		if skip[k] {
			continue
		}
		s := state[k]
		l, hasL := local[k]
		r, hasR := remote[k]
		rp := &r
		if !hasR {
			rp = nil
		}
		switch {
		case s == nil && hasL && !hasR:
			newLocal = append(newLocal, k)
		case s == nil && !hasL && hasR:
			out = append(out, Action{Kind: Download, Path: r.Path, Remote: rp})
		case s == nil && hasL && hasR:
			out = append(out, Action{Kind: Adopt, Path: l.Path, Remote: rp})
		case s == nil:
			// 哪边都没有
		case hasL && hasR:
			lc, rc := changed(k), r.ID != s.RemoteID
			switch {
			case lc && rc:
				out = append(out, Action{Kind: Conflict, Path: l.Path, State: s, Remote: rp})
			case lc:
				out = append(out, Action{Kind: UploadVer, Path: l.Path, State: s, Remote: rp})
			case rc:
				out = append(out, Action{Kind: Download, Path: l.Path, State: s, Remote: rp})
			}
		case !hasL && hasR:
			if r.ID != s.RemoteID {
				// 电脑上删了，可服务器上已经是没见过的新内容：不删，下回来
				out = append(out, Action{Kind: Download, Path: r.Path, State: s, Remote: rp})
			} else {
				goneLocal = append(goneLocal, k)
			}
		case hasL && !hasR:
			if changed(k) {
				// 服务器上删了，可电脑上这份改过：留着，当新文件传上去
				out = append(out, Action{Kind: Upload, Path: l.Path, State: s})
			} else {
				out = append(out, Action{Kind: TrashLocal, Path: l.Path, State: s})
			}
		default:
			out = append(out, Action{Kind: Forget, Path: s.Path, State: s})
		}
	}

	// 电脑上「少了一个、多了一个」而内容一样：是改了名字或挪了地方，不是删了再传
	used := map[string]bool{}
	for _, g := range goneLocal {
		s := state[g]
		r := remote[g]
		match := ""
		for _, n := range newLocal {
			if used[n] || local[n].Size != s.Size || !strings.EqualFold(path.Ext(local[n].Path), path.Ext(s.Path)) {
				continue
			}
			if h, ok := hash(n); ok && h == s.Hash {
				match = n
				break
			}
		}
		if match == "" {
			out = append(out, Action{Kind: DeleteRemote, Path: s.Path, State: s, Remote: &r})
			continue
		}
		used[match] = true
		out = append(out, Action{Kind: MoveRemote, From: s.Path, Path: local[match].Path, State: s, Remote: &r})
	}
	for _, n := range newLocal {
		if !used[n] {
			out = append(out, Action{Kind: Upload, Path: local[n].Path})
		}
	}
	return out
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
