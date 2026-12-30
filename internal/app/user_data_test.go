package app

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestConfigureUserDataPathAndOverrides(t *testing.T) {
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
	requireNoErr(t, configureUserDataPath())

	for _, tc := range []struct {
		kind mygo.PathName
		want string
	}{
		{mygo.PathUserData, dir},
		{mygo.PathLogs, filepath.Join(dir, "logs")},
		{mygo.PathCache, filepath.Join(dir, "cache")},
	} {
		requireEqual(t, must2(mygo.App.Path(tc.kind))(t), tc.want)
	}

	override := filepath.Join(t.TempDir(), "user-data")
	t.Setenv(userDataDirEnv, override)
	got := must2(userDataDir())(t)
	requireEqual(t, got, override)
	requireTrue(t, requireExists(t, got).IsDir(), "override not created")

	captureThemeSource(t)
	store := newSettingsStoreIn(filepath.Join(got, settingsFileName))
	svc := NewSettings(store)
	requireNoErr(t, svc.SetTheme(themeDark))
	requireEqual(t, must2(svc.Get())(t).Theme, themeDark)
	requireExists(t, filepath.Join(override, settingsFileName))

	t.Setenv(userDataDirEnv, "relative/data")
	_, err := userDataDir()
	requireErr(t, err)
}

func TestUserDataDirIsIsolatedDuringTests(t *testing.T) {
	dir := must2(userDataDir())(t)
	requireTrue(t, dir != "" && filepath.IsAbs(dir), "dir = %q", dir)
	config, err := os.UserConfigDir()
	if err != nil {
		t.Skipf("no user config directory: %v", err)
	}
	real := filepath.Join(config, "Nicole")
	requireTrue(t, dir != real && !strings.HasPrefix(dir, real+string(filepath.Separator)), "using real Nicole dir: %q", dir)
}

func TestStartupStoresRespectGenerateModeAndOverrides(t *testing.T) {
	t.Run("avoidsUserDataWhileGenerating", func(t *testing.T) {
		t.Setenv("MYGO_GENERATE", filepath.Join(t.TempDir(), "bindings.ts"))
		config, err := os.UserConfigDir()
		if err != nil {
			t.Skipf("no user config directory: %v", err)
		}
		real := filepath.Join(config, "Nicole")
		genDir := filepath.Join(os.TempDir(), "nicole-generate")

		store := must2(startupSettingsStore())(t)
		requireTrue(t, store.filePath != "" && filepath.Dir(store.filePath) == genDir && !strings.HasPrefix(store.filePath, real+string(filepath.Separator)), "path = %q", store.filePath)
		requireNotExist(t, store.filePath)
		requireEqual(t, must2(store.get())(t).Theme, themeSystem)

		state := must2(startupWindowStateStore())(t)
		requireEqual(t, filepath.Dir(state.filePath), genDir)
		requireNotExist(t, state.filePath)
	})

	t.Run("usesOverrideOutsideGenerating", func(t *testing.T) {
		t.Setenv("MYGO_GENERATE", "")
		dir := filepath.Join(t.TempDir(), "user-data")
		t.Setenv(userDataDirEnv, dir)
		captureThemeSource(t)
		requireEqual(t, filepath.Dir(must2(startupSettingsStore())(t).filePath), dir)
		requireEqual(t, filepath.Dir(must2(startupWindowStateStore())(t).filePath), dir)
	})
}

func TestReadJSONFileWithBackupPrunesPerFilePrefix(t *testing.T) {
	dir := t.TempDir()
	settingsPath := filepath.Join(dir, settingsFileName)
	tabsBackup := filepath.Join(dir, tabsFileName+corruptBackupMarker+"20250101T000000.000000000Z")
	mustWriteText(t, tabsBackup, "keep")

	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range maxCorruptBackups + 3 {
		at := base.Add(time.Duration(i) * time.Minute)
		mustWriteText(t, filepath.Join(dir, fmt.Sprintf("%s%s%s", settingsFileName, corruptBackupMarker, at.Format(corruptBackupTimeLayout))), "old")
	}
	mustWriteText(t, settingsPath, "{corrupt")

	_, ok, err := readJSONFileWithBackup[map[string]any]("settings", settingsPath)
	requireNoErr(t, err)
	requireTrue(t, !ok, "want ok=false")
	requireEqual(t, len(mustGlob(t, settingsPath+corruptBackupMarker+"*")), maxCorruptBackups)
	requireExists(t, tabsBackup)
}
