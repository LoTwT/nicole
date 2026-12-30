package app

import (
	"fmt"
	"os"
	"runtime"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "nicole-test-user-data-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := os.Setenv(userDataDirEnv, dir); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	if err := configureUserDataPath(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	configureAppLanguage()
	mygo.Use(updater.Plugin)
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func TestApplicationInfoURLsAndUpdates(t *testing.T) {
	app := NewApplication("0.0.1")
	home, _ := os.UserHomeDir()
	requireEqual(t, app.Info(), AppInfo{
		Version:   "0.0.1",
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
		GoVersion: runtime.Version(),
		HomeDir:   home,
	})

	origOpen := openExternal
	t.Cleanup(func() { openExternal = origOpen })
	var calls []string
	openExternal = func(target string) error { calls = append(calls, target); return nil }

	for _, bad := range []string{
		"", "http://", "http://:8080", "https://:443/path", "https:///path",
		"https://example.com/\nnext", "ftp://example.com/a", "file:///tmp/a.md",
		"javascript:alert(1)", "mailto:user@example.com",
	} {
		requireErr(t, app.OpenExternalURL(bad))
	}
	requireEqual(t, len(calls), 0)

	valid := []string{"https://example.com/a?x=1&y=2", "HTTP://Example.com"}
	for _, target := range valid {
		requireNoErr(t, app.OpenExternalURL(target))
	}
	requireDeepEqual(t, calls, valid)

	origCheck := checkForUpdates
	t.Cleanup(func() { checkForUpdates = origCheck })
	called := 0
	checkForUpdates = func() { called++ }
	app.CheckForUpdates()
	requireEqual(t, called, 1)
}
