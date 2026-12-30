package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

const maxExportBytes, exportGrantLifetime = 48 << 20, 10 * time.Minute

type ExportDestination struct {
	Token    string `json:"token"`
	Canceled bool   `json:"canceled"`
}
type exportGrant struct {
	path, format string
	created      time.Time
	started      bool
	cancel       context.CancelFunc
}
type DocumentExports struct {
	mu        sync.Mutex
	grants    map[string]*exportGrant
	pick      func(ctx context.Context, format, name string) (string, error)
	printPDF  func(context.Context, string) ([]byte, error)
	writeFile func(string, []byte) error
	clipboard func(transfer.Data) error
	now       func() time.Time
}

var exportCallerWindow, exportSaveDialog = mygo.CallerWindow, mygo.Dialog.Save

func exportPrintWindowOptions() mygo.WindowOptions {
	return mygo.WindowOptions{
		Title: "Nicole PDF Export", Hidden: true, SkipTaskbar: true, Width: 794, Height: 1123,
		Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), Untrusted: true},
	}
}
func NewDocumentExports() *DocumentExports {
	const policy = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'">`
	const ready = `if (!document.querySelector("[data-nicole-reading]")) throw new Error("导出页面尚未加载"); document.body.getBoundingClientRect(); await document.fonts.ready; await Promise.all([...document.images].map(async image => { if (image.decode) await image.decode(); else if (!image.complete) await new Promise((r,j)=>{image.onload=r;image.onerror=j;}); if (!image.naturalWidth) throw new Error("导出图片加载失败"); })); document.body.getBoundingClientRect(); if ([...document.fonts].some(f => f.status === "error")) throw new Error("导出字体加载失败"); return true;`
	return &DocumentExports{
		grants: map[string]*exportGrant{}, writeFile: writeFileAtomicAbs, now: time.Now,
		clipboard: func(d transfer.Data) error { return mygo.Clipboard.Write(d) },
		pick: func(ctx context.Context, format, name string) (string, error) {
			up := strings.ToUpper(format)
			return exportSaveDialog(mygo.SaveDialogOptions{
				Parent: exportCallerWindow(ctx), Title: "导出为 " + up, DefaultPath: name, CreateDirectories: true,
				Filters: []mygo.FileFilter{{Name: up, Extensions: []string{format}}},
			})
		},
		printPDF: func(ctx context.Context, html string) ([]byte, error) {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			win := mygo.NewWindow(exportPrintWindowOptions())
			defer win.Destroy()
			defer context.AfterFunc(ctx, win.Destroy)()
			page, loaded := win.Page(), make(chan error, 1)
			page.OnWillNavigate(func(ev *mygo.NavigateEvent) {
				if ev.URL != "about:blank" {
					ev.PreventDefault()
				}
			})
			page.SetWindowOpenHandler(denyMainWindowOpen)
			send := func(err error) {
				select {
				case loaded <- err:
				default:
				}
			}
			defer page.OnDidFinishLoad(func() { send(nil) })()
			defer page.OnDidFailLoad(func(err *mygo.LoadError) { send(fmt.Errorf("导出页面加载失败: %v", err)) })()
			page.LoadHTML(policy+html, "about:blank")
			select {
			case err := <-loaded:
				if err != nil {
					return nil, err
				}
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			if _, err := page.EvalContext(ctx, ready); err != nil || ctx.Err() != nil {
				return nil, cmpError(err, ctx.Err())
			}
			return page.PrintToPDF(mygo.PDFOptions{PageSize: mygo.PageA4, Background: true, Margins: &mygo.Margins{Top: .5, Right: .5, Bottom: .5, Left: .5}})
		},
	}
}

func exportName(title, format string) string {
	name := strings.Trim(strings.Map(func(r rune) rune {
		if r < 32 || r == 0x7f || strings.ContainsRune(`/\:*?"<>|`, r) {
			return '-'
		}
		return r
	}, title), " \t\r\n")
	for _, ext := range []string{".markdown", ".md", ".html", ".pdf"} {
		if strings.HasSuffix(strings.ToLower(name), ext) {
			name = name[:len(name)-len(ext)]
			break
		}
	}
	runes := []rune(strings.Trim(name, ". -\t\r\n"))
	if name = strings.TrimRight(string(runes[:min(len(runes), 100)]), ". -\t\r\n"); name == "" {
		name = "未命名"
	}
	return name + "." + format
}
func checkExportTarget(path, errMsg string) error {
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return errors.New(errMsg)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (e *DocumentExports) Pick(ctx context.Context, format, title string) (ExportDestination, error) {
	if format != "html" && format != "pdf" {
		return ExportDestination{}, errors.New("不支持的导出格式")
	}
	if ctx.Err() != nil {
		return ExportDestination{}, ctx.Err()
	}
	path, err := e.pick(ctx, format, exportName(title, format))
	if err != nil || path == "" {
		return ExportDestination{Canceled: path == ""}, err
	}
	if filepath.Ext(path) == "" {
		path += "." + format
	}
	if ctx.Err() != nil {
		return ExportDestination{}, ctx.Err()
	}
	if !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), "."+format) {
		return ExportDestination{}, fmt.Errorf("请选择 .%s 文件，源文档不会被覆盖", format)
	}
	if err := checkExportTarget(path, "导出目标必须是普通文件，不能是符号链接或目录"); err != nil {
		return ExportDestination{}, err
	}
	token, err := randomHex(24)
	if err != nil {
		return ExportDestination{}, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	maps.DeleteFunc(e.grants, func(_ string, g *exportGrant) bool {
		if now.Sub(g.created) <= exportGrantLifetime {
			return false
		}
		if g.cancel != nil {
			g.cancel()
		}
		return true
	})
	if len(e.grants) >= 8 {
		return ExportDestination{}, errors.New("有过多未完成的导出，请取消后重试")
	}
	e.grants[token] = &exportGrant{path: path, format: format, created: now}
	return ExportDestination{Token: token}, nil
}
func (e *DocumentExports) Cancel(token string) {
	e.mu.Lock()
	if g := e.grants[token]; g != nil && g.cancel != nil {
		g.cancel()
	}
	delete(e.grants, token)
	e.mu.Unlock()
}
func validateExportHTML(html string) error {
	if !utf8.ValidString(html) || html == "" || len(html) > maxExportBytes {
		return errors.New("导出文档为空、编码无效或超过 48 MB")
	}
	return nil
}
func (e *DocumentExports) runExport(ctx context.Context, token, format, html string, produce func(context.Context) ([]byte, error)) (string, error) {
	if err := validateExportHTML(html); err != nil {
		return "", err
	}
	e.mu.Lock()
	grant := e.grants[token]
	if grant == nil || grant.started || grant.format != format || e.now().Sub(grant.created) > exportGrantLifetime || ctx.Err() != nil {
		e.mu.Unlock()
		return "", cmpError(ctx.Err(), errors.New("导出位置已失效，请重新选择"))
	}
	job, cancel := context.WithTimeout(ctx, 30*time.Second)
	grant.started, grant.cancel = true, cancel
	e.mu.Unlock()
	defer e.Cancel(token)
	data, err := produce(job)
	if err != nil {
		return "", err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.grants[token] != grant {
		return "", context.Canceled
	}
	if err := cmpError(job.Err(), checkExportTarget(grant.path, "导出目标已变化，请重新选择")); err != nil {
		return "", err
	}
	return grant.path, e.writeFile(grant.path, data)
}
func (e *DocumentExports) SaveHTML(ctx context.Context, token, html string) (string, error) {
	return e.runExport(ctx, token, "html", html, func(context.Context) ([]byte, error) { return []byte(html), nil })
}
func (e *DocumentExports) SavePDF(ctx context.Context, token, html string) (string, error) {
	return e.runExport(ctx, token, "pdf", html, func(job context.Context) ([]byte, error) {
		pdf, err := e.printPDF(job, html)
		if err == nil && !bytes.HasPrefix(pdf, []byte("%PDF-")) {
			err = errors.New("原生 PDF 生成失败，目标文件未写入")
		}
		return pdf, err
	})
}
func (e *DocumentExports) CopyRichText(html, plainText string) error {
	if err := validateExportHTML(html); err != nil {
		return err
	}
	if !utf8.ValidString(plainText) || len(plainText) > maxExportBytes {
		return errors.New("复制文本编码无效或过大")
	}
	return e.clipboard(transfer.New(transfer.NewItem(transfer.Bytes(transfer.HTML, []byte(html)), transfer.Bytes(transfer.Text, []byte(plainText)))))
}
