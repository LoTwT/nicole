package app

import (
	"cmp"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

var imageContentTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
}

func imageContentType(name string) (string, bool) {
	ct, ok := imageContentTypes[strings.ToLower(path.Ext(name))]
	return ct, ok
}
func registerImageProtocol(workspace *Workspace, settings *settingsStore) error {
	return protocol.Handle("nicole-image", newImageHandler(workspace.state, settings))
}
func newImageHandler(state *workspaceState, settings *settingsStore) http.Handler {
	serve := func(w http.ResponseWriter, r *http.Request, name string, modTime time.Time, file *os.File) {
		if ct, ok := imageContentType(name); ok {
			h := w.Header()
			h.Set("Content-Type", ct)
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; sandbox")
			h.Set("Cache-Control", "private, no-cache")
			http.ServeContent(w, r, name, modTime, file)
		} else {
			http.NotFound(w, r)
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !strings.EqualFold(r.Host, "localhost") {
			http.NotFound(w, r)
			return
		}
		if name, ok := strings.CutPrefix(r.URL.Path, "/app/background/"); ok {
			if settings != nil && validBackgroundFileName(name) {
				if cur, err := settings.get(); err == nil && cur.Background.ImageFile == name {
					if rootFS, err := os.OpenRoot(filepath.Dir(settings.filePath)); err == nil {
						defer rootFS.Close()
						if file, info, err := openVerifiedRootFile(rootFS, name); err == nil {
							defer file.Close()
							serve(w, r, name, info.ModTime(), file)
							return
						}
					}
				}
			}
			http.NotFound(w, r)
			return
		}
		trimmed, ok := strings.CutPrefix(r.URL.Path, "/")
		genStr, rel, found := strings.Cut(trimmed, "/")
		gen, err := strconv.Atoi(genStr)
		if root, current := state.snapshot(); !ok || !found || rel == "" || err != nil || gen <= 0 || root == "" || gen != current {
			http.NotFound(w, r)
		} else if target, file, info, err := openExistingImage(root, rel); err != nil {
			http.NotFound(w, r)
		} else {
			defer file.Close()
			serve(w, r, path.Base(target), info.ModTime(), file)
		}
	})
}
func lockMainWindowNavigation(page *mygo.Page, dev bool) {
	if page != nil {
		page.OnWillNavigate(func(ev *mygo.NavigateEvent) { guardMainWindowNavigation(ev, dev) })
		page.SetWindowOpenHandler(denyMainWindowOpen)
	}
}
func denyMainWindowOpen(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil }
func guardMainWindowNavigation(event *mygo.NavigateEvent, dev bool) {
	if event != nil && !isAllowedMainNavigationURL(event.URL, dev) {
		event.PreventDefault()
	}
}
func parseAuthorityURL(raw string, allowUser bool) (*url.URL, bool) {
	if strings.IndexFunc(raw, func(c rune) bool { return c < 0x20 || c == 0x7f }) >= 0 {
		return nil, false
	}
	p, err := url.Parse(raw)
	return p, err == nil && p.Opaque == "" && (allowUser || p.User == nil) && p.Host != "" && p.Hostname() != ""
}
func isAllowedMainNavigationURL(rawURL string, dev bool) bool {
	parsed, ok := parseAuthorityURL(rawURL, false)
	if !ok {
		return false
	}
	if strings.EqualFold(parsed.Scheme, "mygo") && strings.EqualFold(parsed.Host, "localhost") {
		return true
	}
	devURL, valid := parseAuthorityURL(cmp.Or(strings.TrimSpace(os.Getenv("MYGO_DEV_URL")), "http://localhost:5173"), false)
	return dev && valid && (strings.EqualFold(devURL.Scheme, "http") || strings.EqualFold(devURL.Scheme, "https")) &&
		strings.EqualFold(parsed.Scheme, devURL.Scheme) && strings.EqualFold(parsed.Host, devURL.Host)
}
