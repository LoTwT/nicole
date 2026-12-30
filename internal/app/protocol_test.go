package app

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestImageProtocolServesAllowedExtensions(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, nil)
	for ext, want := range imageContentTypes {
		name := "assets/picture" + ext
		mustWriteText(t, filepath.Join(root, filepath.FromSlash(name)), "image")
		res := imageRequest(ws.state, http.MethodGet, imageURL(gen, name))
		requireEqual(t, res.Code, http.StatusOK)
		requireEqual(t, res.Header().Get("Content-Type"), want)
		requireEqual(t, res.Header().Get("X-Content-Type-Options"), "nosniff")
		policy := res.Header().Get("Content-Security-Policy")
		for _, directive := range []string{"default-src 'none'", "script-src 'none'", "sandbox"} {
			requireTrue(t, strings.Contains(policy, directive), "CSP for %s = %q, want %q", name, policy, directive)
		}
	}
}

func TestImageProtocolRejectsInvalidRequestsSymlinksAndGenerations(t *testing.T) {
	ws, _, gen := newTestWorkspace(t, map[string]string{
		"assets/ok.png":             "ok",
		"notes.md":                  "# notes",
		".secret/hidden.png":        "hidden",
		"node_modules/pkg/icon.png": "dependency",
	})

	for _, rel := range []string{
		"../outside.png", "..%2Foutside.png", "/etc/passwd.png",
		".secret/hidden.png", "node_modules/pkg/icon.png", "notes.md",
		"assets/", "assets", "assets/missing.png",
	} {
		requireEqual(t, imageRequest(ws.state, http.MethodGet, imageURL(gen, rel)).Code, http.StatusNotFound)
	}

	for _, target := range []string{
		fmt.Sprintf("nicole-image://localhost/%d/assets/ok.png", gen+1),
		fmt.Sprintf("nicole-image://elsewhere/%d/assets/ok.png", gen),
		"nicole-image://localhost/assets/ok.png",
		"nicole-image://localhost/0/assets/ok.png",
		"nicole-image://localhost/abc/assets/ok.png",
	} {
		requireTrue(t, imageRequest(ws.state, http.MethodGet, target).Code != http.StatusOK, "GET %q succeeded", target)
	}

	requireEqual(t, imageRequest(ws.state, http.MethodPost, imageURL(gen, "assets/ok.png")).Code, http.StatusMethodNotAllowed)
	head := imageRequest(ws.state, http.MethodHead, imageURL(gen, "assets/ok.png"))
	requireTrue(t, head.Code == http.StatusOK && head.Body.Len() == 0, "HEAD = %d len=%d", head.Code, head.Body.Len())

	requireEqual(t, imageRequest(&workspaceState{}, http.MethodGet, imageURL(1, "assets/image.png")).Code, http.StatusNotFound)

	second := realTempDir(t)
	mustWriteText(t, filepath.Join(second, "assets", "ok.png"), "second")
	newGen := must2(ws.open(second))(t).Generation
	requireEqual(t, imageRequest(ws.state, http.MethodGet, imageURL(gen, "assets/ok.png")).Code, http.StatusNotFound)
	res := imageRequest(ws.state, http.MethodGet, imageURL(newGen, "assets/ok.png"))
	requireTrue(t, res.Code == http.StatusOK && res.Body.String() == "second", "got %d %q", res.Code, res.Body.String())

	t.Run("symlinkEscapes", func(t *testing.T) {
		symWS, symRoot, symGen := newTestWorkspace(t, map[string]string{"assets/ok.png": "ok"})
		outside := realTempDir(t)
		mustWriteText(t, filepath.Join(outside, "outside.png"), "outside")
		mustSymlink(t, filepath.Join(outside, "outside.png"), filepath.Join(symRoot, "assets", "escape.png"))
		mustSymlink(t, outside, filepath.Join(symRoot, "assets", "escaped-dir"))
		for _, rel := range []string{"assets/escape.png", "assets/escaped-dir/outside.png"} {
			requireEqual(t, imageRequest(symWS.state, http.MethodGet, imageURL(symGen, rel)).Code, http.StatusNotFound)
		}
	})
}

func TestMainWindowNavigationGuard(t *testing.T) {
	t.Setenv("MYGO_DEV_URL", "")
	for _, tc := range []struct {
		url                    string
		allowRelease, allowDev bool
	}{
		{"mygo://localhost/", true, true},
		{"mygo://localhost/index.html#heading", true, true},
		{"MYGO://LOCALHOST/?tab=1", true, true},
		{"http://localhost:5173/", false, true},
		{"http://localhost:5173/src/main.ts", false, true},
		{"http://localhost:8080/", false, false},
		{"https://localhost:5173/", false, false},
		{"nicole-image://localhost/1/assets/a.png", false, false},
		{"NICOLE-IMAGE://localhost/1/assets/a.svg", false, false},
		{"file:///tmp/evil.html", false, false},
		{"file://localhost/tmp/evil.svg", false, false},
		{"about:blank", false, false},
		{"about:srcdoc", false, false},
		{"data:text/html,<script>alert(1)</script>", false, false},
		{"blob:mygo://localhost/1234", false, false},
		{"blob:http://localhost:5173/1234", false, false},
		{"https://example.com/docs", false, false},
		{"javascript:alert(1)", false, false},
		{"mygo://user@localhost/", false, false},
		{"mygo://localhost:5173/", false, false},
		{"mygo://elsewhere/", false, false},
		{"mygo://localhost/\nnext", false, false},
		{"", false, false},
	} {
		relEv := &mygo.NavigateEvent{URL: tc.url}
		guardMainWindowNavigation(relEv, false)
		requireEqual(t, !relEv.DefaultPrevented(), tc.allowRelease)

		devEv := &mygo.NavigateEvent{URL: tc.url}
		guardMainWindowNavigation(devEv, true)
		requireEqual(t, !devEv.DefaultPrevented(), tc.allowDev)
	}

	t.Setenv("MYGO_DEV_URL", "http://127.0.0.1:5173")
	requireTrue(t, isAllowedMainNavigationURL("http://127.0.0.1:5173/", true), "dev origin blocked")
	requireTrue(t, !isAllowedMainNavigationURL("http://127.0.0.1:5173/", false), "dev origin allowed in release")
	requireTrue(t, !isAllowedMainNavigationURL("http://localhost:5173/", true), "default dev origin remained allowed")

	t.Setenv("MYGO_DEV_URL", "file:///tmp/dev")
	requireTrue(t, !isAllowedMainNavigationURL("file:///tmp/dev", true), "file MYGO_DEV_URL allowed")

	requireTrue(t, denyMainWindowOpen(mygo.WindowOpenRequest{URL: "https://example.com", UserInitiated: true}) == nil, "denyMainWindowOpen non-nil")
	lockMainWindowNavigation(nil, false)
	guardMainWindowNavigation(nil, false)
}
