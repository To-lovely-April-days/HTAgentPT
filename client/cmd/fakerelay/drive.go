package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
)

// 假的资料夹：接口的地址、字段照着真服务器来，用来测本地同步。登录状态只认 Bearer test-token。
// 新版本是一个新编号的文件；同一个文件夹里名字不分大小写不能重。

type dFolder struct {
	ID       string  `json:"id"`
	ParentID *string `json:"parentId"`
	Name     string  `json:"name"`
	Files    int     `json:"files"`
	Pending  int     `json:"pending"`
}

type dFile struct {
	ID       string  `json:"id"`
	FolderID *string `json:"folderId"`
	FileName string  `json:"fileName"`
	FileSize int64   `json:"fileSize"`
	Version  int     `json:"version"`
	data     []byte
}

type drive struct {
	mu      sync.Mutex
	n       int
	folders map[string]*dFolder
	files   map[string]*dFile
}

const driveUser = "00000000-0000-0000-0000-00000000test"

func (d *drive) id(p string) string { d.n++; return fmt.Sprintf("%s0000000-0000-0000-0000-%012d", p, d.n) }

func ptr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func val(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (d *drive) taken(folder, name, except string) bool {
	for _, f := range d.files {
		if val(f.FolderID) == folder && f.ID != except && strings.EqualFold(f.FileName, name) {
			return true
		}
	}
	return false
}

func registerDrive(mux *http.ServeMux) {
	d := &drive{folders: map[string]*dFolder{}, files: map[string]*dFile{}}
	// 先放一点东西
	a := &dFolder{ID: d.id("d"), Name: "技术协议"}
	b := &dFolder{ID: d.id("d"), Name: "报价"}
	d.folders[a.ID], d.folders[b.ID] = a, b
	for _, f := range []*dFile{
		{FolderID: &a.ID, FileName: "2L 反应釜技术协议.docx", data: []byte("PK 假的 docx：2L 反应釜")},
		{FolderID: &a.ID, FileName: "LDPE 连续聚合装置方案.docx", data: []byte("PK 假的 docx：LDPE")},
		{FolderID: &b.ID, FileName: "连续流装置报价明细.xlsx", data: []byte("PK 假的 xlsx")},
		{FileName: "散着放的说明.txt", data: []byte("不在任何文件夹里")},
	} {
		f.ID, f.Version, f.FileSize = d.id("f"), 1, int64(len(f.data))
		d.files[f.ID] = f
	}

	deny := func(w http.ResponseWriter, status int, code, msg string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(map[string]string{"code": code, "message": msg})
	}
	ok := func(w http.ResponseWriter, v any) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(v)
	}
	guard := func(h func(w http.ResponseWriter, r *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if h := r.Header.Get("Authorization"); h != "Bearer test-token" && !strings.HasPrefix(h, "Bearer fake-token-") {
				deny(w, 401, "SESSION_EXPIRED", "没登录")
				return
			}
			d.mu.Lock()
			defer d.mu.Unlock()
			h(w, r)
		}
	}
	folderRows := func() []dFolder {
		out := []dFolder{}
		for _, f := range d.folders {
			c := *f
			for _, x := range d.files {
				if val(x.FolderID) == f.ID {
					c.Files++
				}
			}
			out = append(out, c)
		}
		return out
	}

	mux.HandleFunc("GET /api/drive/people", guard(func(w http.ResponseWriter, r *http.Request) {
		ok(w, map[string]any{"me": map[string]any{"id": driveUser, "name": "测试员", "pending": 0}, "autoApprove": false, "approverName": "王主管"})
	}))
	mux.HandleFunc("GET /api/drive/{owner}/folders", guard(func(w http.ResponseWriter, r *http.Request) { ok(w, folderRows()) }))
	mux.HandleFunc("GET /api/drive/{owner}/items", guard(func(w http.ResponseWriter, r *http.Request) {
		fid := r.URL.Query().Get("folderId")
		if fid != "" && d.folders[fid] == nil {
			deny(w, 400, "FOLDER_NOT_FOUND", "文件夹不存在，可能已经删了")
			return
		}
		files := []*dFile{}
		for _, f := range d.files {
			if val(f.FolderID) == fid {
				files = append(files, f)
			}
		}
		ok(w, map[string]any{"ownerId": driveUser, "mine": true, "folders": []any{}, "files": files})
	}))
	mux.HandleFunc("POST /api/drive/folders", guard(func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Name     string
			ParentID *string
		}
		json.NewDecoder(r.Body).Decode(&b)
		for _, f := range d.folders {
			if val(f.ParentID) == val(b.ParentID) && strings.EqualFold(f.Name, b.Name) {
				deny(w, 400, "FOLDER_NAME_TAKEN", "这里已经有叫「"+b.Name+"」的文件夹了")
				return
			}
		}
		f := &dFolder{ID: d.id("d"), ParentID: b.ParentID, Name: strings.TrimSpace(b.Name)}
		d.folders[f.ID] = f
		ok(w, f)
	}))
	mux.HandleFunc("DELETE /api/drive/folders/{id}", guard(func(w http.ResponseWriter, r *http.Request) {
		gone := map[string]bool{r.PathValue("id"): true}
		for added := true; added; {
			added = false
			for _, f := range d.folders {
				if gone[val(f.ParentID)] && !gone[f.ID] {
					gone[f.ID], added = true, true
				}
			}
		}
		n := 0
		for k, f := range d.files {
			if gone[val(f.FolderID)] {
				delete(d.files, k)
				n++
			}
		}
		for k := range gone {
			delete(d.folders, k)
		}
		ok(w, map[string]int{"trashed": n})
	}))
	mux.HandleFunc("POST /api/drive/files", guard(func(w http.ResponseWriter, r *http.Request) {
		file, hd, err := r.FormFile("file")
		if err != nil {
			deny(w, 400, "BAD_FORM", err.Error())
			return
		}
		data, _ := io.ReadAll(file)
		f := &dFile{ID: d.id("f"), FolderID: ptr(r.FormValue("folderId")), FileName: hd.Filename, FileSize: int64(len(data)), Version: 1, data: data}
		if strings.Contains(hd.Filename, "拒收") {
			deny(w, 400, "META_DEVICE_TYPE", "假服务器：名字里带「拒收」的不收")
			return
		}
		if rep := r.FormValue("replaceId"); rep != "" {
			old := d.files[rep]
			if old == nil {
				deny(w, 400, "DOC_NOT_FOUND", "文件不存在，可能已经删了")
				return
			}
			f.FolderID, f.FileName, f.Version = old.FolderID, old.FileName, old.Version+1
			delete(d.files, rep)
		} else if d.taken(val(f.FolderID), f.FileName, "") {
			deny(w, 400, "NAME_TAKEN", "这个文件夹里已经有「"+f.FileName+"」了")
			return
		}
		d.files[f.ID] = f
		ok(w, f)
	}))
	mux.HandleFunc("PATCH /api/drive/files/{id}", guard(func(w http.ResponseWriter, r *http.Request) {
		f := d.files[r.PathValue("id")]
		if f == nil {
			deny(w, 400, "DOC_NOT_FOUND", "文件不存在，可能已经删了")
			return
		}
		var b struct {
			Name     *string
			FolderID *string
			ToRoot   bool
		}
		json.NewDecoder(r.Body).Decode(&b)
		folder, name := f.FolderID, f.FileName
		if b.ToRoot {
			folder = nil
		} else if b.FolderID != nil {
			folder = b.FolderID
		}
		if b.Name != nil {
			name = *b.Name
		}
		if d.taken(val(folder), name, f.ID) {
			deny(w, 400, "NAME_TAKEN", "这里已经有「"+name+"」了")
			return
		}
		f.FolderID, f.FileName = folder, name
		w.WriteHeader(204)
	}))
	mux.HandleFunc("DELETE /api/drive/files/{id}", guard(func(w http.ResponseWriter, r *http.Request) {
		if d.files[r.PathValue("id")] == nil {
			deny(w, 400, "DOC_NOT_FOUND", "文件不存在，可能已经删了")
			return
		}
		delete(d.files, r.PathValue("id"))
		w.WriteHeader(204)
	}))
	mux.HandleFunc("GET /api/files/{id}", guard(func(w http.ResponseWriter, r *http.Request) {
		f := d.files[r.PathValue("id")]
		if f == nil {
			deny(w, 400, "DOC_NOT_FOUND", "文档不存在")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write(f.data)
	}))
}
