package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestConfigureUserDataPathIsolatesLogsAndCache(t *testing.T) {
	originalDir := os.Getenv(userDataDirEnv)
	t.Cleanup(func() {
		if originalDir != "" {
			mygo.App.SetPath(mygo.PathUserData, originalDir)
			mygo.App.SetPath(mygo.PathLogs, filepath.Join(originalDir, "logs"))
			mygo.App.SetPath(mygo.PathCache, filepath.Join(originalDir, "cache"))
		}
	})

	dir := filepath.Join(t.TempDir(), "isolated-data")
	t.Setenv(userDataDirEnv, dir)
	if err := configureUserDataPath(); err != nil {
		t.Fatal(err)
	}

	checks := []struct {
		name string
		kind mygo.PathName
		want string
	}{
		{"PathUserData", mygo.PathUserData, dir},
		{"PathLogs", mygo.PathLogs, filepath.Join(dir, "logs")},
		{"PathCache", mygo.PathCache, filepath.Join(dir, "cache")},
	}
	for _, check := range checks {
		got, err := mygo.App.Path(check.kind)
		if err != nil {
			t.Fatalf("App.Path(%s) error = %v", check.name, err)
		}
		if got != check.want {
			t.Errorf("App.Path(%s) = %q, want %q", check.name, got, check.want)
		}
	}
}

func TestUserDataDirUsesOverride(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "user-data")
	t.Setenv(userDataDirEnv, dir)

	got, err := userDataDir()
	if err != nil {
		t.Fatal(err)
	}
	if got != dir {
		t.Errorf("userDataDir() = %q, want %q", got, dir)
	}
	if info, err := os.Stat(got); err != nil || !info.IsDir() {
		t.Fatalf("userDataDir() did not create the override: %v", err)
	}
}

func TestUserDataDirRejectsRelativeOverride(t *testing.T) {
	t.Setenv(userDataDirEnv, "relative/data")
	if _, err := userDataDir(); err == nil {
		t.Fatal("userDataDir() accepted a relative override")
	}
}

func TestUserDataDirIsIsolatedDuringTests(t *testing.T) {
	dir, err := userDataDir()
	if err != nil {
		t.Fatal(err)
	}
	if dir == "" || !filepath.IsAbs(dir) {
		t.Fatalf("userDataDir() = %q, want an absolute test directory", dir)
	}
	config, err := os.UserConfigDir()
	if err != nil {
		t.Skipf("no user config directory: %v", err)
	}
	real := filepath.Join(config, "Nicole")
	if dir == real || strings.HasPrefix(dir, real+string(filepath.Separator)) {
		t.Fatalf("tests are using the real Nicole data directory: %q", dir)
	}
}

func newSettingsStore() (*settingsStore, error) {
	dir, err := userDataDir()
	if err != nil {
		return nil, err
	}
	return newSettingsStoreIn(filepath.Join(dir, settingsFileName)), nil
}

func TestSettingsStoreUsesUserDataOverride(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "user-data")
	t.Setenv(userDataDirEnv, dir)

	captureThemeSource(t)
	store, err := newSettingsStore()
	if err != nil {
		t.Fatal(err)
	}
	settings := NewSettings(store)
	if err := settings.SetTheme(themeDark); err != nil {
		t.Fatal(err)
	}
	got, err := settings.Get()
	if err != nil {
		t.Fatal(err)
	}
	if got.Theme != themeDark {
		t.Errorf("theme = %q, want %q", got.Theme, themeDark)
	}
	if _, err := os.Stat(filepath.Join(dir, settingsFileName)); err != nil {
		t.Fatalf("settings file was not written under the override: %v", err)
	}
}

func TestStartupStoresAvoidUserDataWhileGenerating(t *testing.T) {
	t.Setenv("MYGO_GENERATE", filepath.Join(t.TempDir(), "bindings.ts"))
	config, err := os.UserConfigDir()
	if err != nil {
		t.Skipf("no user config directory: %v", err)
	}
	real := filepath.Join(config, "Nicole")

	store, err := startupSettingsStore()
	if err != nil {
		t.Fatal(err)
	}
	if store.filePath == "" || filepath.Dir(store.filePath) != filepath.Join(os.TempDir(), "nicole-generate") {
		t.Errorf("generate settings path = %q", store.filePath)
	}
	if _, err := os.Stat(store.filePath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("generate settings path was created: %v", err)
	}
	if strings.HasPrefix(store.filePath, real+string(filepath.Separator)) {
		t.Errorf("generate settings path points at real user data: %q", store.filePath)
	}
	if settings, err := store.get(); err != nil || settings.Theme != themeSystem {
		t.Errorf("generate settings = %+v, %v", settings, err)
	}

	state, err := startupWindowStateStore()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(state.filePath) != filepath.Join(os.TempDir(), "nicole-generate") {
		t.Errorf("generate window state path = %q", state.filePath)
	}
	if _, err := os.Stat(state.filePath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("generate window state path was created: %v", err)
	}
}

func TestStartupStoresUseOverrideOutsideGenerating(t *testing.T) {
	t.Setenv("MYGO_GENERATE", "")
	dir := filepath.Join(t.TempDir(), "user-data")
	t.Setenv(userDataDirEnv, dir)
	captureThemeSource(t)
	store, err := startupSettingsStore()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(store.filePath) != dir {
		t.Errorf("settings path = %q, want under %q", store.filePath, dir)
	}
	state, err := startupWindowStateStore()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(state.filePath) != dir {
		t.Errorf("window state path = %q, want under %q", state.filePath, dir)
	}
}

func TestReadJSONFileWithBackupPrunesPerFilePrefix(t *testing.T) {
	dir := t.TempDir()
	settingsPath := filepath.Join(dir, settingsFileName)
	tabsBackup := filepath.Join(dir, tabsFileName+corruptBackupMarker+"20250101T000000.000000000Z")
	if err := os.WriteFile(tabsBackup, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < maxCorruptBackups+3; i++ {
		at := base.Add(time.Duration(i) * time.Minute)
		name := fmt.Sprintf("%s%s%s", settingsFileName, corruptBackupMarker, at.Format(corruptBackupTimeLayout))
		if err := os.WriteFile(filepath.Join(dir, name), []byte("old"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(settingsPath, []byte("{corrupt"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, ok, err := readJSONFileWithBackup[map[string]any]("settings", settingsPath)
	if err != nil || ok {
		t.Fatalf("readJSONFileWithBackup(corrupt) = (ok=%v, err=%v), want (false, nil)", ok, err)
	}
	matches, err := filepath.Glob(settingsPath + corruptBackupMarker + "*")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != maxCorruptBackups {
		t.Errorf("settings corrupt backups = %d, want %d", len(matches), maxCorruptBackups)
	}
	if _, err := os.Stat(tabsBackup); err != nil {
		t.Errorf("sibling tabs corrupt backup was removed: %v", err)
	}
}
