package app

import (
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

const (
	imageScheme           = "nicole-image"
	backgroundRoutePrefix = "/app/background/"
	appFrontendScheme     = "mygo"
	appFrontendHost       = "localhost"
	defaultDevOrigin      = "http://localhost:5173"
)

var imageContentTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".svg":  "image/svg+xml",
}

func imageContentType(name string) (string, bool) {
	contentType, ok := imageContentTypes[strings.ToLower(path.Ext(name))]
	return contentType, ok
}

func registerImageProtocol(workspace *Workspace, settings *settingsStore) error {
	return protocol.Handle(imageScheme, newImageHandler(workspace.state, settings))
}

func newImageHandler(state *workspaceState, settings *settingsStore) http.Handler {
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
		if name, ok := backgroundRequestFile(r.URL.Path); ok {
			serveBackgroundImage(w, r, settings, name)
			return
		}
		generation, rel, ok := imageRequestPath(r.URL.Path)
		if !ok {
			http.NotFound(w, r)
			return
		}
		root, current := state.snapshot()
		if root == "" || generation != current {
			http.NotFound(w, r)
			return
		}
		serveImage(w, r, root, rel)
	})
}

func backgroundRequestFile(requestPath string) (string, bool) {
	if !strings.HasPrefix(requestPath, backgroundRoutePrefix) {
		return "", false
	}
	name := strings.TrimPrefix(requestPath, backgroundRoutePrefix)
	if !validBackgroundFileName(name) {
		return "", false
	}
	return name, true
}

func serveBackgroundImage(w http.ResponseWriter, r *http.Request, settings *settingsStore, name string) {
	if settings == nil {
		http.NotFound(w, r)
		return
	}
	current, err := settings.get()
	if err != nil || current.Background.ImageFile != name {
		http.NotFound(w, r)
		return
	}
	contentType, ok := imageContentType(name)
	if !ok {
		http.NotFound(w, r)
		return
	}
	rootFS, err := os.OpenRoot(filepath.Dir(settings.filePath))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer rootFS.Close()
	info, err := rootFS.Lstat(name)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	file, err := rootFS.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	statInfo, err := file.Stat()
	if err != nil || !os.SameFile(info, statInfo) || !statInfo.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	writeImageHeaders(w, contentType)
	http.ServeContent(w, r, name, statInfo.ModTime(), file)
}

func imageRequestPath(requestPath string) (generation int, rel string, ok bool) {
	trimmed := strings.TrimPrefix(requestPath, "/")
	if trimmed == requestPath {
		return 0, "", false
	}
	generationPart, rel, found := strings.Cut(trimmed, "/")
	if !found || rel == "" {
		return 0, "", false
	}
	generation, err := strconv.Atoi(generationPart)
	if err != nil || generation <= 0 {
		return 0, "", false
	}
	return generation, rel, true
}

func serveImage(w http.ResponseWriter, r *http.Request, root, rel string) {
	target, file, info, err := openExistingImage(root, rel)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	contentType, ok := imageContentType(target)
	if !ok {
		http.NotFound(w, r)
		return
	}

	writeImageHeaders(w, contentType)
	http.ServeContent(w, r, path.Base(target), info.ModTime(), file)
}

func writeImageHeaders(w http.ResponseWriter, contentType string) {
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; sandbox")
	w.Header().Set("Cache-Control", "private, no-cache")
}

func lockMainWindowNavigation(page *mygo.Page, dev bool) {
	if page == nil {
		return
	}
	page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		guardMainWindowNavigation(event, dev)
	})
	page.SetWindowOpenHandler(denyMainWindowOpen)
}

func denyMainWindowOpen(mygo.WindowOpenRequest) *mygo.WindowOptions {
	return nil
}

func guardMainWindowNavigation(event *mygo.NavigateEvent, dev bool) {
	if event == nil {
		return
	}
	if !isAllowedMainNavigationURL(event.URL, dev) {
		event.PreventDefault()
	}
}

func isAllowedMainNavigationURL(rawURL string, dev bool) bool {
	if strings.IndexFunc(rawURL, func(character rune) bool {
		return character < 0x20 || character == 0x7f
	}) != -1 {
		return false
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Opaque != "" || parsed.User != nil || parsed.Host == "" || parsed.Hostname() == "" {
		return false
	}
	if strings.EqualFold(parsed.Scheme, appFrontendScheme) && strings.EqualFold(parsed.Host, appFrontendHost) {
		return true
	}
	if !dev {
		return false
	}
	devScheme, devHost, ok := activeDevOrigin()
	if !ok {
		return false
	}
	return strings.EqualFold(parsed.Scheme, devScheme) && strings.EqualFold(parsed.Host, devHost)
}

func activeDevOrigin() (scheme, host string, ok bool) {
	raw := strings.TrimSpace(os.Getenv("MYGO_DEV_URL"))
	if raw == "" {
		raw = defaultDevOrigin
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Opaque != "" || parsed.User != nil || parsed.Host == "" || parsed.Hostname() == "" {
		return "", "", false
	}
	lowerScheme := strings.ToLower(parsed.Scheme)
	if lowerScheme != "http" && lowerScheme != "https" {
		return "", "", false
	}
	return lowerScheme, parsed.Host, true
}
