package filesync

import (
	"errors"
	"os"
	"path/filepath"
)

// exclusive 改设置：先打断正在跑的那一轮，改完马上重新对一遍。
func (e *Engine) exclusive(f func(st *State) error) error {
	e.mu.Lock()
	if e.stop != nil {
		e.stop()
	}
	e.mu.Unlock()
	e.run.Lock()
	e.mu.Lock()
	st, known := e.st, e.known
	e.mu.Unlock()
	var err error
	if !known || st == nil {
		err = errors.New("先登录公司系统")
	} else if err = f(st); err == nil {
		err = st.save(e.Dir)
	}
	e.run.Unlock()
	if err == nil {
		e.Kick()
	}
	return err
}

// ResolveRoot 用户选了一个地方，同步文件夹实际放哪：选的就是同步文件夹（名字对，或者里面有记号）就用它，
// 不然在里面建一个「RTQEN资料夹」。这样不会把用户原有的一整个文件夹（比如「文档」）当成要上传的。
func ResolveRoot(chosen string) (string, error) {
	chosen = filepath.Clean(chosen)
	if chosen == "" || !filepath.IsAbs(chosen) {
		return "", errors.New("要写完整的路径")
	}
	if _, ok := readMarker(chosen); ok || filepath.Base(chosen) == RootName {
		return chosen, nil
	}
	return filepath.Join(chosen, RootName), nil
}

func dirEmpty(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, d := range entries {
		if !ignored(d.Name()) {
			return false
		}
	}
	return true
}

// Setup 开启同步（或者换一个同步文件夹、改勾选）。chosen 是用户选的地方，pickIDs 是勾选的最外层文件夹。
func (e *Engine) Setup(chosen string, pickIDs []string, rootFiles bool) error {
	root, err := ResolveRoot(chosen)
	if err != nil {
		return err
	}
	return e.exclusive(func(st *State) error {
		if err := os.MkdirAll(root, 0o755); err != nil {
			return errors.New("这个地方建不了文件夹：" + err.Error())
		}
		m, ok := readMarker(root)
		switch {
		case ok && m.UserID != st.UserID:
			return errors.New("这个文件夹是另一个账号在用的同步文件夹，换一个地方")
		case !ok && !dirEmpty(root):
			return errors.New("「" + root + "」里已经有东西了。换一个地方，或者先把里面的东西挪走")
		}
		if err := writeMarker(root, st.UserID); err != nil {
			return errors.New("这个文件夹写不进去：" + err.Error())
		}
		if st.Root != root {
			// 换了地方：以前记的都不算了，原来那个文件夹留在原处不动
			st.Files, st.Folders, st.Picks = map[string]*FileState{}, map[string]string{}, nil
		}
		st.Root, st.Enabled, st.Paused = root, true, false
		e.applyPicks(st, pickIDs, rootFiles)
		return nil
	})
}

// applyPicks 改勾选。不再同步的文件夹：电脑上和服务器上的文件都留着不动，只是以后不管它了。
func (e *Engine) applyPicks(st *State, ids []string, rootFiles bool) {
	e.mu.Lock()
	names := map[string]string{}
	for _, t := range e.tops {
		names[t.ID] = t.Name
	}
	e.prev = nil
	e.mu.Unlock()
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	var picks []Pick
	for _, p := range st.Picks {
		if want[p.ID] {
			picks = append(picks, p)
			delete(want, p.ID)
			continue
		}
		top := Key(p.Name)
		for k := range st.Files {
			if under(k, top) {
				delete(st.Files, k)
			}
		}
		for k := range st.Folders {
			if under(k, top) {
				delete(st.Folders, k)
			}
		}
	}
	for _, id := range ids {
		if name, ok := names[id]; ok && want[id] {
			picks = append(picks, Pick{ID: id, Name: name})
			delete(want, id)
		}
	}
	st.Picks = picks
	if !rootFiles {
		for k := range st.Files {
			if topOf(k) == "" {
				delete(st.Files, k)
			}
		}
	}
	st.RootFiles = rootFiles
}

// SetPicks 改「同步哪些文件夹」。
func (e *Engine) SetPicks(ids []string, rootFiles bool) error {
	return e.exclusive(func(st *State) error {
		if !st.Enabled {
			return errors.New("本地同步还没开")
		}
		e.applyPicks(st, ids, rootFiles)
		return nil
	})
}

// Pause 暂停、继续。
func (e *Engine) Pause(paused bool) error {
	return e.exclusive(func(st *State) error {
		st.Paused = paused
		return nil
	})
}

// Disable 停用这台电脑的同步。两边的文件都不动；以后再开、还选原来的文件夹，会接着同步。
func (e *Engine) Disable() error {
	return e.exclusive(func(st *State) error {
		st.Enabled = false
		return nil
	})
}

// Answer 用户对「要删的太多」的回答：yes 是确实是我删的，照删；no 是不删，两边都留着（少了的那边补回来）。
func (e *Engine) Answer(yes bool) error {
	return e.exclusive(func(st *State) error {
		e.mu.Lock()
		c := e.confirm
		e.confirm = nil
		if c != nil && yes {
			e.approved = c.keys
		}
		e.mu.Unlock()
		if c != nil && !yes {
			for k := range c.keys {
				delete(st.Files, k)
			}
		}
		return nil
	})
}

// Retry 没同步的那些再试一次。
func (e *Engine) Retry() {
	e.mu.Lock()
	e.clear = true
	e.mu.Unlock()
	e.Kick()
}

// Root 现在的同步文件夹（没开就是空的）。
func (e *Engine) Root() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.st == nil || !e.known {
		return ""
	}
	return e.st.Root
}
