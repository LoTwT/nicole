package app

import (
	"net/http"
	"path"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

const imageScheme = "nicole-image"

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

func registerImageProtocol(workspace *Workspace) error {
	return protocol.Handle(imageScheme, newImageHandler(workspace.state))
}

func newImageHandler(state *workspaceState) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		generation, rel, ok := imageRequestPath(r.URL.Path)
		if !ok || !strings.EqualFold(r.Host, "localhost") {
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

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")

	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; sandbox")

	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, path.Base(target), info.ModTime(), file)
}

func blockImageNavigation(page *mygo.Page) {
	if page == nil {
		return
	}
	page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if isImageURL(event.URL) {
			event.PreventDefault()
		}
	})
}

func isImageURL(rawURL string) bool {
	return strings.HasPrefix(strings.ToLower(rawURL), imageScheme+":")
}
