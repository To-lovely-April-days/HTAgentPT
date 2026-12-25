package filesync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
)

// Me 是现在登录的人。
type Me struct {
	ID           string
	Name         string
	AutoApprove  bool   // 传上去的不用审（本人就是主管）
	ApproverName string // 交给谁审
}

// RFolder 是服务器上的一个文件夹。
type RFolder struct {
	ID       string `json:"id"`
	ParentID string `json:"parentId"`
	Name     string `json:"name"`
	Files    int    `json:"files"`
}

// Remote 是公司服务器上的资料夹（接口是网页本来就在用的那几个）。
type Remote interface {
	Me(ctx context.Context) (Me, error)
	Folders(ctx context.Context) ([]RFolder, error)
	// Files 一个文件夹里的文件；folderID 空的是最外层。返回的 Path 只有文件名。
	Files(ctx context.Context, folderID string) ([]RFile, error)
	CreateFolder(ctx context.Context, parentID, name string) (RFolder, error)
	DeleteFolder(ctx context.Context, id string) error
	// Upload 传一个文件；replaceID 不空就是当那个文件的新版本。
	Upload(ctx context.Context, folderID, replaceID, name string, size int64, body io.Reader) (RFile, error)
	Download(ctx context.Context, id string) (io.ReadCloser, error)
	DeleteFile(ctx context.Context, id string) error
	// MoveFile 改名字、挪文件夹（folderID 空的是挪到最外层）。
	MoveFile(ctx context.Context, id, name, folderID string) error
}

// APIError 是公司服务器明确说「不行」。
type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("公司服务器回了 %d", e.Status)
}

// ErrAuth 登录状态不能用了（没登录、过期了、在别处登录了）。
var ErrAuth = errors.New("登录状态不能用了")

// rejected 是不是公司服务器看过这个请求以后明确拒绝的（这种再试也一样）；连不上、超时不算。
func rejected(err error) bool {
	var ae *APIError
	return errors.As(err, &ae) && ae.Status >= 400 && ae.Status < 500 && ae.Status != http.StatusRequestTimeout && ae.Status != http.StatusTooManyRequests
}

// Link 是这一次请求走哪条路、带什么登录状态。
type Link struct {
	Client   *http.Client
	Base     string // 如 http://10.8.0.3:8080
	Token    string
	Terminal string
}

// HTTPRemote 用 HTTP 访问公司服务器。
type HTTPRemote struct {
	// Link 每次请求前问一次：没登录时返回 ErrAuth，连接没通时返回别的错。
	Link func() (Link, error)
}

func (h *HTTPRemote) do(ctx context.Context, method, p string, body io.Reader, contentType string, length int64) (*http.Response, error) {
	l, err := h.Link()
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, l.Base+p, body)
	if err != nil {
		return nil, err
	}
	if length > 0 {
		req.ContentLength = length
	}
	req.Header.Set("Authorization", "Bearer "+l.Token)
	if l.Terminal != "" {
		req.Header.Set("X-Terminal-Id", l.Terminal)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := l.Client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp, nil
	}
	defer resp.Body.Close()
	var e struct{ Code, Message string }
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	json.Unmarshal(raw, &e)
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, ErrAuth
	}
	return nil, &APIError{Status: resp.StatusCode, Code: e.Code, Message: e.Message}
}

func (h *HTTPRemote) json(ctx context.Context, method, p string, in, out any) error {
	var body io.Reader
	ct := ""
	if in != nil {
		raw, _ := json.Marshal(in)
		body, ct = bytes.NewReader(raw), "application/json"
	}
	resp, err := h.do(ctx, method, p, body, ct, 0)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil {
		io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func (h *HTTPRemote) Me(ctx context.Context) (Me, error) {
	var v struct {
		Me           struct{ ID, Name string }
		AutoApprove  bool
		ApproverName string
	}
	if err := h.json(ctx, "GET", "/api/drive/people", nil, &v); err != nil {
		return Me{}, err
	}
	if v.Me.ID == "" {
		return Me{}, errors.New("公司服务器没说现在登录的是谁")
	}
	return Me{ID: v.Me.ID, Name: v.Me.Name, AutoApprove: v.AutoApprove, ApproverName: v.ApproverName}, nil
}

// me 每次要用「我」的编号时问一次服务器太费；编号跟着登录状态走，由 Engine 记着传进来。
type fileRow struct {
	ID       string `json:"id"`
	FolderID string `json:"folderId"`
	FileName string `json:"fileName"`
	FileSize int64  `json:"fileSize"`
	Version  int    `json:"version"`
}

func (f fileRow) rfile() RFile {
	return RFile{ID: f.ID, Path: f.FileName, FolderID: f.FolderID, Size: f.FileSize, Version: f.Version}
}

// UserRemote 是认定了「我是谁」以后的 Remote（列文件夹、列文件的地址里要带自己的编号）。
type UserRemote struct {
	*HTTPRemote
	UserID string
}

func (u *UserRemote) Folders(ctx context.Context) ([]RFolder, error) {
	var v []RFolder
	err := u.json(ctx, "GET", "/api/drive/"+url.PathEscape(u.UserID)+"/folders", nil, &v)
	return v, err
}

func (u *UserRemote) Files(ctx context.Context, folderID string) ([]RFile, error) {
	p := "/api/drive/" + url.PathEscape(u.UserID) + "/items"
	if folderID != "" {
		p += "?folderId=" + url.QueryEscape(folderID)
	}
	var v struct{ Files []fileRow }
	if err := u.json(ctx, "GET", p, nil, &v); err != nil {
		return nil, err
	}
	out := make([]RFile, 0, len(v.Files))
	for _, f := range v.Files {
		out = append(out, f.rfile())
	}
	return out, nil
}

func (h *HTTPRemote) CreateFolder(ctx context.Context, parentID, name string) (RFolder, error) {
	in := map[string]any{"name": name}
	if parentID != "" {
		in["parentId"] = parentID
	}
	var v RFolder
	err := h.json(ctx, "POST", "/api/drive/folders", in, &v)
	return v, err
}

func (h *HTTPRemote) DeleteFolder(ctx context.Context, id string) error {
	return h.json(ctx, "DELETE", "/api/drive/folders/"+url.PathEscape(id), nil, nil)
}

func (h *HTTPRemote) Upload(ctx context.Context, folderID, replaceID, name string, size int64, body io.Reader) (RFile, error) {
	// 表单的头和尾先写好，中间直接接文件内容：不把整个文件读进内存，长度也能事先算准
	var head bytes.Buffer
	w := multipart.NewWriter(&head)
	if folderID != "" {
		w.WriteField("folderId", folderID)
	}
	if replaceID != "" {
		w.WriteField("replaceId", replaceID)
	}
	hd := textproto.MIMEHeader{}
	// 文件名照浏览器的写法：直接写 UTF-8
	hd.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`,
		strings.NewReplacer(`\`, `_`, `"`, `_`, "\r", "", "\n", "").Replace(name)))
	hd.Set("Content-Type", "application/octet-stream")
	if _, err := w.CreatePart(hd); err != nil {
		return RFile{}, err
	}
	tail := "\r\n--" + w.Boundary() + "--\r\n"
	total := int64(head.Len()) + size + int64(len(tail))
	resp, err := h.do(ctx, "POST", "/api/drive/files", io.MultiReader(&head, io.LimitReader(body, size), strings.NewReader(tail)),
		w.FormDataContentType(), total)
	if err != nil {
		return RFile{}, err
	}
	defer resp.Body.Close()
	var v fileRow
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return RFile{}, err
	}
	if v.ID == "" {
		return RFile{}, errors.New("传上去了，可公司服务器没说存成了哪个文件")
	}
	return v.rfile(), nil
}

func (h *HTTPRemote) Download(ctx context.Context, id string) (io.ReadCloser, error) {
	resp, err := h.do(ctx, "GET", "/api/files/"+url.PathEscape(id), nil, "", 0)
	if err != nil {
		return nil, err
	}
	return resp.Body, nil
}

func (h *HTTPRemote) DeleteFile(ctx context.Context, id string) error {
	return h.json(ctx, "DELETE", "/api/drive/files/"+url.PathEscape(id), nil, nil)
}

func (h *HTTPRemote) MoveFile(ctx context.Context, id, name, folderID string) error {
	in := map[string]any{"name": name}
	if folderID == "" {
		in["toRoot"] = true
	} else {
		in["folderId"] = folderID
	}
	return h.json(ctx, "PATCH", "/api/drive/files/"+url.PathEscape(id), in, nil)
}
