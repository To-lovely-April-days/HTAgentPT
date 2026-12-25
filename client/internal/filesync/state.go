package filesync

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Pick 是勾选了要同步的一个最外层文件夹。认编号不认名字：服务器上改了名字还是它。
type Pick struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// LogItem 是同步记录里的一条。
type LogItem struct {
	Time int64  `json:"time"` // 秒
	Path string `json:"path"`
	Text string `json:"text"`
}

// State 是一个账号在这台电脑上的同步设置和「上次同步好的样子」。
type State struct {
	UserID    string                `json:"userId"`
	Root      string                `json:"root"`
	Enabled   bool                  `json:"enabled"`
	Paused    bool                  `json:"paused"`
	Picks     []Pick                `json:"picks"`
	RootFiles bool                  `json:"rootFiles"`
	Files     map[string]*FileState `json:"files"`
	Folders   map[string]string     `json:"folders"` // 两边都有过的文件夹：认路径用的 → 服务器上的编号
	Log       []LogItem             `json:"log"`
	LastOK    int64                 `json:"lastOk"`
}

var safeID = regexp.MustCompile(`[^A-Za-z0-9-]`)

func statePath(dir, userID string) string {
	return filepath.Join(dir, "sync-"+safeID.ReplaceAllString(userID, "")+".json")
}

func loadState(dir, userID string) *State {
	st := &State{UserID: userID}
	if raw, err := os.ReadFile(statePath(dir, userID)); err == nil {
		if json.Unmarshal(raw, st) != nil || st.UserID != userID {
			st = &State{UserID: userID}
		}
	}
	if st.Files == nil {
		st.Files = map[string]*FileState{}
	}
	if st.Folders == nil {
		st.Folders = map[string]string{}
	}
	return st
}

func (st *State) save(dir string) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return err
	}
	path := statePath(dir, st.UserID)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (st *State) log(now int64, path, text string) {
	st.Log = append(st.Log, LogItem{Time: now, Path: path, Text: text})
	if len(st.Log) > 200 {
		st.Log = st.Log[len(st.Log)-200:]
	}
}

// under 这个路径在不在某个最外层文件夹下面（top 是认路径用的）。
func under(key, top string) bool { return key == top || strings.HasPrefix(key, top+"/") }

// topOf 路径的最外层那一段；最外层的散文件返回空。
func topOf(key string) string {
	if i := strings.Index(key, "/"); i >= 0 {
		return key[:i]
	}
	return ""
}

// parentOf 上一层的路径；最外层返回空。
func parentOf(p string) string {
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[:i]
	}
	return ""
}

func baseOf(p string) string {
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}

type marker struct {
	UserID string `json:"userId"`
}

func readMarker(root string) (marker, bool) {
	var m marker
	raw, err := os.ReadFile(filepath.Join(root, Marker))
	if err != nil || json.Unmarshal(raw, &m) != nil {
		return m, false
	}
	return m, true
}

func writeMarker(root, userID string) error {
	raw, _ := json.Marshal(marker{UserID: userID})
	return os.WriteFile(filepath.Join(root, Marker), raw, 0o600)
}
