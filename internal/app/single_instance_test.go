package app

import (
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func stubSingleInstanceLock(t *testing.T, dataDir string, acquired bool) (*[]string, *int) {
	t.Helper()
	t.Setenv(userDataDirEnv, dataDir)
	t.Setenv("MYGO_GENERATE", "")
	origName, origSetName, origReq := appName, setAppName, requestSingleInstance
	t.Cleanup(func() { appName, setAppName, requestSingleInstance = origName, origSetName, origReq })

	var names []string
	var requests int
	appName = func() string { return "Nicole" }
	setAppName = func(name string) { names = append(names, name) }
	requestSingleInstance = func() bool { requests++; return acquired }
	return &names, &requests
}

func TestSingleInstanceLockAndFocusMainWindow(t *testing.T) {
	firstDir := filepath.Join(t.TempDir(), "first")
	secondDir := filepath.Join(t.TempDir(), "second")
	first := instanceNameForDataDir("Nicole", firstDir)
	requireEqual(t, instanceNameForDataDir("Nicole", firstDir), first)
	requireTrue(t, first != instanceNameForDataDir("Nicole", secondDir) && first != "Nicole", "first = %q", first)

	names, requests := stubSingleInstanceLock(t, t.TempDir(), true)
	requireTrue(t, acquireSingleInstanceLock() && *requests == 1, "lock acquire failed")
	requireDeepEqual(t, *names, []string{instanceNameForDataDir("Nicole", instanceDataDir()), "Nicole"})

	failNames, _ := stubSingleInstanceLock(t, t.TempDir(), false)
	requireTrue(t, !acquireSingleInstanceLock(), "expected failed lock")
	requireTrue(t, len(*failNames) == 2 && (*failNames)[1] == "Nicole", "names = %q", *failNames)

	plainNames, plainReqs := stubSingleInstanceLock(t, "", true)
	requireTrue(t, acquireSingleInstanceLock() && *plainReqs == 1 && len(*plainNames) == 0, "plain = %d %q", *plainReqs, *plainNames)

	w1, w2 := &mygo.Window{}, &mygo.Window{}
	var focused *mygo.Window
	focusMainWindowWith(func() []*mygo.Window { return []*mygo.Window{w1, w2} }, func(w *mygo.Window) { focused = w })
	requireTrue(t, focused == w1, "focused = %p, want %p", focused, w1)
}
