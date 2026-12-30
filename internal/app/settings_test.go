package app

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func seedBaselineSettings(env *testSettingsEnv, extra map[string]any) string {
	env.t.Helper()
	root := filepath.Join(env.dir, "notes")
	base := map[string]any{
		"theme":           themeDark,
		"sidebarWidth":    300,
		"recentFolders":   []string{root},
		"expandedFolders": map[string][]string{root: {"a"}},
		"workspaceClosed": true,
	}
	maps.Copy(base, extra)
	env.writeJSON(base)
	return root
}

func assertBaselineSiblings(t testing.TB, s AppSettings, root string) {
	t.Helper()
	requireTrue(t, s.Theme == themeDark && s.SidebarWidth == 300 && s.WorkspaceClosed, "siblings altered: %+v", s)
	requireDeepEqual(t, s.RecentFolders, []string{root})
	requireDeepEqual(t, s.ExpandedFolders[root], []string{"a"})
}

func TestSettingsDefaults(t *testing.T) {
	env := newTestSettingsEnv(t)
	s := env.mustGet()
	requireEqual(t, s.Theme, themeSystem)
	requireEqual(t, s.EditorMode, editorModeLive)
	requireTrue(t, !s.OutlineVisible && !s.FormatToolbarVisible, "unexpected visibility defaults: %+v", s)
	requireEqual(t, s.SidebarWidth, 240)
	requireTrue(t, s.RecentFolders != nil && len(s.RecentFolders) == 0, "RecentFolders = %#v", s.RecentFolders)
	requireTrue(t, s.ExpandedFolders != nil && len(s.ExpandedFolders) == 0, "ExpandedFolders = %#v", s.ExpandedFolders)
	requireTrue(t, s.ShowAllFiles && !s.HideMarkdownExtension, "file tree defaults: %+v", s)
	requireTrue(t, s.UIFont == "" && s.ReadingFont == "" && s.CodeFont == "", "font defaults: %+v", s)
	requireEqual(t, s.SlashEnabled, SlashEnabledSettings{Live: true, Immersive: true, Source: true})
	requireNotExist(t, env.file)
}

func TestSettingsSetThemePersistsAndApplies(t *testing.T) {
	env := newTestSettingsEnv(t)
	applied := captureThemeSource(t)

	requireNoErr(t, env.store.setTheme(themeDark))
	requireDeepEqual(t, *applied, []string{themeDark})
	requireEqual(t, env.mustGet().Theme, themeDark)

	data := mustReadFile(t, env.file)
	requireTrue(t, len(data) > 0 && data[len(data)-1] == '\n', "missing trailing newline: %q", data)
	requireEqual(t, env.readJSONMap()["theme"], any(themeDark))

	requireErrIs(t, env.store.setTheme("sepia"), errInvalidTheme)
	requireEqual(t, len(*applied), 1)
}

func TestSettingsEditorModeDefaultsToLive(t *testing.T) {
	env := newTestSettingsEnv(t)
	requireEqual(t, env.mustGet().EditorMode, editorModeLive)

	env.writeRaw(`{"theme":"dark","sidebarWidth":300,"recentFolders":["/notes"],"expandedFolders":{"/notes":["a"]},"workspaceClosed":true}` + "\n")
	s := env.mustGet()
	requireEqual(t, s.EditorMode, editorModeLive)
	requireTrue(t, s.WorkspaceClosed && s.Theme == themeDark && s.SidebarWidth == 300, "siblings changed: %+v", s)

	env.writeRaw(`{"editorMode":"sepia","workspaceClosed":true}` + "\n")
	s = env.mustGet()
	requireEqual(t, s.EditorMode, editorModeLive)
	requireTrue(t, s.WorkspaceClosed, "workspaceClosed cleared")
}

func TestSettingsToleratesWrongJSONTypes(t *testing.T) {
	t.Run("editorMode", func(t *testing.T) {
		for _, tc := range []struct{ name, val string }{
			{"number", "1"}, {"bool", "true"}, {"object", `{"mode":"source"}`}, {"array", `["source"]`}, {"null", "null"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				env := newTestSettingsEnv(t)
				root := filepath.Join(env.dir, "notes")
				want := env.writeJSON(map[string]any{
					"theme": themeDark, "editorMode": json.RawMessage(tc.val), "sidebarWidth": 300,
					"recentFolders": []string{root}, "expandedFolders": map[string][]string{root: {"a"}}, "workspaceClosed": true,
				})
				s := env.mustGet()
				requireEqual(t, s.EditorMode, editorModeLive)
				assertBaselineSiblings(t, s, root)
				env.assertUnchanged(want, "wrong editorMode")
			})
		}
	})

	t.Run("outlineVisible", func(t *testing.T) {
		for _, tc := range []struct{ name, val string }{
			{"string", `"yes"`}, {"number", "1"}, {"object", `{"visible":true}`}, {"array", "[true]"}, {"null", "null"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				env := newTestSettingsEnv(t)
				root := filepath.Join(env.dir, "notes")
				want := env.writeJSON(map[string]any{
					"theme": themeDark, "editorMode": editorModeSource, "outlineVisible": json.RawMessage(tc.val),
					"sidebarWidth": 300, "recentFolders": []string{root}, "expandedFolders": map[string][]string{root: {"a"}}, "workspaceClosed": true,
				})
				s := env.mustGet()
				requireTrue(t, !s.OutlineVisible && s.EditorMode == editorModeSource, "got %+v", s)
				assertBaselineSiblings(t, s, root)
				env.assertUnchanged(want, "wrong outlineVisible")
			})
		}
	})

	t.Run("formatToolbarVisible", func(t *testing.T) {
		for _, tc := range []struct {
			name, val string
			want      bool
		}{
			{"missing", "", false}, {"string", `"yes"`, false}, {"number", "1", false},
			{"object", `{"visible":true}`, false}, {"array", "[true]", false}, {"null", "null", false},
			{"explicit false", "false", false}, {"explicit true", "true", true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				env := newTestSettingsEnv(t)
				root := filepath.Join(env.dir, "notes")
				fixture := map[string]any{
					"theme": themeDark, "editorMode": editorModeSource, "outlineVisible": true,
					"sidebarWidth": 300, "recentFolders": []string{root}, "expandedFolders": map[string][]string{root: {"a"}}, "workspaceClosed": true,
				}
				if tc.val != "" {
					fixture["formatToolbarVisible"] = json.RawMessage(tc.val)
				}
				want := env.writeJSON(fixture)
				s := env.mustGet()
				requireEqual(t, s.FormatToolbarVisible, tc.want)
				requireTrue(t, s.EditorMode == editorModeSource && s.OutlineVisible, "got %+v", s)
				assertBaselineSiblings(t, s, root)
				env.assertUnchanged(want, "formatToolbarVisible="+tc.val)
			})
		}
	})

	t.Run("presentationFields", func(t *testing.T) {
		base := `"theme":"dark","outlineVisible":true,"sidebarWidth":300,"recentFolders":["/notes"],"editorMode":"source","formatToolbarVisible":true`
		for _, tc := range []struct{ name, extra string }{
			{"missing", ""},
			{"wrong types", `,"showAllFiles":"yes","hideMarkdownExtension":1,"uiFont":true,"readingFont":{"name":"Songti"},"codeFont":["SF Mono"],"slashEnabled":"all"`},
			{"null", `,"showAllFiles":null,"hideMarkdownExtension":null,"uiFont":null,"readingFont":null,"codeFont":null,"slashEnabled":null`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				env := newTestSettingsEnv(t)
				want := env.writeRaw("{" + base + tc.extra + "}\n")
				s := env.mustGet()
				requireTrue(t, s.ShowAllFiles && !s.HideMarkdownExtension, "tree defaults: %+v", s)
				requireTrue(t, s.UIFont == "" && s.ReadingFont == "" && s.CodeFont == "", "fonts: %+v", s)
				requireEqual(t, s.SlashEnabled, SlashEnabledSettings{Live: true, Immersive: true, Source: true})
				requireTrue(t, s.Theme == themeDark && s.OutlineVisible && s.SidebarWidth == 300 && s.EditorMode == editorModeSource && s.FormatToolbarVisible, "siblings: %+v", s)
				env.assertUnchanged(want, tc.name)
			})
		}
	})

	t.Run("slashEnabledPartialBadSibling", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		env.writeRaw(`{"slashEnabled":{"live":false,"immersive":"sometimes","source":false},"showAllFiles":false}` + "\n")
		s := env.mustGet()
		requireEqual(t, s.SlashEnabled, SlashEnabledSettings{Live: false, Immersive: true, Source: false})
		requireEqual(t, s.ShowAllFiles, false)
	})
}

func TestSettingsSettersPreserveSiblings(t *testing.T) {
	t.Run("SetEditorMode", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		root := seedBaselineSettings(env, nil)
		for _, mode := range []string{editorModeImmersive, editorModeSource, editorModeLive} {
			requireNoErr(t, env.svc.SetEditorMode(mode))
			requireEqual(t, env.mustGet().EditorMode, mode)
		}
		assertBaselineSiblings(t, env.mustGet(), root)
		before := mustReadFile(t, env.file)
		requireErrIs(t, env.svc.SetEditorMode("sepia"), errInvalidEditorMode)
		env.assertUnchanged(before, "invalid editorMode")
	})

	t.Run("SetOutlineVisible", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		root := seedBaselineSettings(env, map[string]any{"editorMode": editorModeSource})
		for _, v := range []bool{true, false, true} {
			requireNoErr(t, env.svc.SetOutlineVisible(v))
			s := env.mustGet()
			requireEqual(t, s.OutlineVisible, v)
			requireEqual(t, s.EditorMode, editorModeSource)
			assertBaselineSiblings(t, s, root)
		}
		requireEqual(t, env.readJSONMap()["outlineVisible"], any(true))
	})

	t.Run("SetFormatToolbarVisible", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		root := seedBaselineSettings(env, map[string]any{"editorMode": editorModeSource, "outlineVisible": true})
		for _, v := range []bool{true, false, true, false} {
			requireNoErr(t, env.svc.SetFormatToolbarVisible(v))
			s := env.mustGet()
			requireEqual(t, s.FormatToolbarVisible, v)
			requireTrue(t, s.EditorMode == editorModeSource && s.OutlineVisible, "siblings: %+v", s)
			assertBaselineSiblings(t, s, root)
		}
		requireEqual(t, env.readJSONMap()["formatToolbarVisible"], any(false))
	})

	t.Run("SetPresentationFields", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		env.writeRaw(`{"theme":"dark","outlineVisible":true,"sidebarWidth":300,"recentFolders":["/notes"]}` + "\n")
		requireNoErr(t, env.svc.SetFonts("  Hannotate SC  ", "Songti SC", " SF Mono "))
		requireNoErr(t, env.svc.SetShowAllFiles(false))
		requireNoErr(t, env.svc.SetHideMarkdownExtension(true))
		requireNoErr(t, env.svc.SetSlashEnabled(editorModeImmersive, false))
		s := env.mustGet()
		requireTrue(t, s.UIFont == "Hannotate SC" && s.ReadingFont == "Songti SC" && s.CodeFont == "SF Mono", "fonts: %+v", s)
		requireTrue(t, !s.ShowAllFiles && s.HideMarkdownExtension, "tree prefs: %+v", s)
		requireEqual(t, s.SlashEnabled, SlashEnabledSettings{Live: true, Immersive: false, Source: true})
		requireTrue(t, s.Theme == themeDark && s.OutlineVisible && s.SidebarWidth == 300, "siblings: %+v", s)
		requireErrIs(t, env.svc.SetSlashEnabled("sepia", false), errInvalidEditorMode)
	})
}

func TestSettingsConcurrentWrites(t *testing.T) {
	t.Run("formatToolbarAndOutline", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		env.writeRaw(`{"theme":"dark","sidebarWidth":300}` + "\n")
		mustRunConcurrent(t, 2, func(i int) error {
			if i == 0 {
				return env.svc.SetFormatToolbarVisible(true)
			}
			return env.store.update(func(s *AppSettings) { s.OutlineVisible = true })
		})
		s := env.mustGet()
		requireTrue(t, s.FormatToolbarVisible && s.OutlineVisible && s.Theme == themeDark && s.SidebarWidth == 300, "got %+v", s)
	})

	t.Run("atomicSidebarUpdates", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		mustRunConcurrent(t, 40, func(i int) error {
			return env.store.update(func(s *AppSettings) { s.SidebarWidth = minSidebarWidth + i })
		})
		s := env.mustGet()
		requireTrue(t, s.SidebarWidth >= minSidebarWidth && s.SidebarWidth <= maxSidebarWidth, "SidebarWidth = %d", s.SidebarWidth)
		requireNoTempFiles(t, env.dir)
	})

	t.Run("presentationUpdates", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		updates := []func(*AppSettings){
			func(v *AppSettings) { v.UIFont = "Interface" },
			func(v *AppSettings) { v.ReadingFont = "Reading" },
			func(v *AppSettings) { v.CodeFont = "Code" },
			func(v *AppSettings) { v.ShowAllFiles = false },
			func(v *AppSettings) { v.HideMarkdownExtension = true },
			func(v *AppSettings) { v.SlashEnabled.Source = false },
		}
		mustRunConcurrent(t, len(updates), func(i int) error {
			return env.store.update(updates[i])
		})
		s := env.mustGet()
		requireTrue(t, s.UIFont == "Interface" && s.ReadingFont == "Reading" && s.CodeFont == "Code", "fonts: %+v", s)
		requireTrue(t, !s.ShowAllFiles && s.HideMarkdownExtension, "tree: %+v", s)
		requireEqual(t, s.SlashEnabled, SlashEnabledSettings{Live: true, Immersive: true, Source: false})
		requireNoTempFiles(t, env.dir)
	})
}

func TestSettingsMigrateLegacyTheme(t *testing.T) {
	t.Run("migratesOnceAndPreservesSiblings", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		applied := captureThemeSource(t)
		env.writeRaw(`{"sidebarWidth":300}` + "\n")

		s := must2(env.store.migrateLegacyTheme("dark"))(t)
		requireTrue(t, s.Theme == themeDark && s.SidebarWidth == 300, "got %+v", s)
		requireDeepEqual(t, *applied, []string{themeDark})

		s = must2(env.store.migrateLegacyTheme("light"))(t)
		requireEqual(t, s.Theme, themeDark)
		requireEqual(t, len(*applied), 1)
	})

	t.Run("ignoresInvalidValue", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		captureThemeSource(t)
		requireEqual(t, must2(env.store.migrateLegacyTheme("sepia"))(t).Theme, themeSystem)
	})

	t.Run("explicitSystemNotMigrated", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		captureThemeSource(t)
		env.writeRaw(`{"theme":"system"}` + "\n")
		requireEqual(t, must2(env.store.migrateLegacyTheme("dark"))(t).Theme, themeSystem)
	})
}

func TestSettingsClampsSidebarWidth(t *testing.T) {
	env := newTestSettingsEnv(t)
	for _, tc := range []struct{ width, want int }{{100, minSidebarWidth}, {240, 240}, {1000, maxSidebarWidth}} {
		requireNoErr(t, env.store.update(func(s *AppSettings) { s.SidebarWidth = tc.width }))
		requireEqual(t, env.mustGet().SidebarWidth, tc.want)
	}
}

func TestSettingsRecentFolders(t *testing.T) {
	env := newTestSettingsEnv(t)
	base := t.TempDir()
	for i := range maxRecentFolders + 2 {
		folder := filepath.Join(base, "folder", string(rune('a'+i)))
		requireNoErr(t, env.store.update(func(s *AppSettings) {
			s.RecentFolders = prependRecentFolder(s.RecentFolders, folder)
		}))
	}
	s := env.mustGet()
	requireEqual(t, len(s.RecentFolders), maxRecentFolders)
	newest := filepath.Join(base, "folder", string(rune('a'+maxRecentFolders+1)))
	requireEqual(t, s.RecentFolders[0], newest)

	requireNoErr(t, env.store.update(func(s *AppSettings) {
		s.RecentFolders = prependRecentFolder(s.RecentFolders, newest)
	}))
	s = env.mustGet()
	requireTrue(t, len(s.RecentFolders) == maxRecentFolders && s.RecentFolders[0] == newest, "recent = %q", s.RecentFolders)

	requireNoErr(t, env.svc.RemoveRecentFolder(newest+string(os.PathSeparator)+"."))
	s = env.mustGet()
	requireEqual(t, len(s.RecentFolders), maxRecentFolders-1)
	for _, f := range s.RecentFolders {
		requireTrue(t, f != newest, "removed folder still present: %q", s.RecentFolders)
	}

	next := s.RecentFolders[0]
	requireNoErr(t, env.svc.RemoveRecentFolder(next))
	afterNext := env.mustGet()
	requireEqual(t, len(afterNext.RecentFolders), maxRecentFolders-2)
	for _, f := range afterNext.RecentFolders {
		requireTrue(t, f != next, "second removed folder still present: %q", afterNext.RecentFolders)
	}

	requireNoErr(t, env.svc.RemoveRecentFolder(filepath.Join(base, "folder", "missing")))
	requireDeepEqual(t, env.mustGet().RecentFolders, afterNext.RecentFolders)
}

func TestSettingsExpandedFolders(t *testing.T) {
	env := newTestSettingsEnv(t)
	root := t.TempDir()
	requireNoErr(t, env.store.update(func(s *AppSettings) {
		s.ExpandedFolders[root] = []string{"b", "a", "a", "../escape", "/absolute", "", "notes/b"}
	}))
	requireDeepEqual(t, env.mustGet().ExpandedFolders[root], []string{"a", "b", "notes/b"})

	requireNoErr(t, env.store.update(func(s *AppSettings) { s.ExpandedFolders[root] = []string{"../escape"} }))
	_, ok := env.mustGet().ExpandedFolders[root]
	requireTrue(t, !ok, "empty expanded folders left entry")

	requireErr(t, env.svc.SetExpandedFolders("relative", []string{"notes"}))
}

func TestSettingsCorruptFileIsBackedUpAndRecovered(t *testing.T) {
	env := newTestSettingsEnv(t)
	captureThemeSource(t)
	corrupt := env.writeRaw("{not json")

	s := env.mustGet()
	requireTrue(t, s.Theme == themeSystem && s.SidebarWidth == defaultSidebarWidth, "defaults = %+v", s)
	requireNotExist(t, env.file)

	backups := must2(filepath.Glob(env.file + ".corrupt-*"))(t)
	requireEqual(t, len(backups), 1)
	requireFileBytes(t, backups[0], corrupt)

	requireNoErr(t, env.store.setTheme(themeDark))
	requireEqual(t, env.mustGet().Theme, themeDark)
}

func TestSettingsWritingPreferencesCJKTypography(t *testing.T) {
	t.Run("defaultsToTrueWhenAbsent", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		requireTrue(t, env.mustGet().WritingPreferences.CJKTypography, "want default true")
		requireNotExist(t, env.file)
	})

	t.Run("defaultsMissingFieldToTrue", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		want := env.writeRaw(`{"theme":"dark","writingPreferences":{"focusMode":true,"fontSize":22}}` + "\n")
		s := env.mustGet()
		requireTrue(t, s.WritingPreferences.CJKTypography && s.WritingPreferences.FocusMode && s.WritingPreferences.FontSize == 22 && s.Theme == themeDark, "got %+v", s)
		env.assertUnchanged(want, "missing cjkTypography")
	})

	t.Run("persistsExplicitFalse", func(t *testing.T) {
		env := newTestSettingsEnv(t)
		captureThemeSource(t)
		requireNoErr(t, env.store.setTheme(themeDark))
		prefs := defaultWritingPreferences()
		prefs.CJKTypography = false
		requireNoErr(t, env.svc.SetWritingPreferences(prefs))
		wp, ok := env.readJSONMap()["writingPreferences"].(map[string]any)
		requireTrue(t, ok && wp["cjkTypography"] == false, "wp = %#v", wp)
		reloaded := env.mustGet()
		requireTrue(t, !reloaded.WritingPreferences.CJKTypography && reloaded.Theme == themeDark, "got %+v", reloaded)
	})

	t.Run("toleratesCorruptValues", func(t *testing.T) {
		for _, tc := range []struct{ name, raw string }{
			{"string", `"false"`}, {"number", `0`}, {"null", `null`}, {"object", `{}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				env := newTestSettingsEnv(t)
				want := env.writeRaw(`{"theme":"light","writingPreferences":{"focusMode":true,"fontSize":20,"cjkTypography":` + tc.raw + `}}` + "\n")
				s := env.mustGet()
				requireTrue(t, s.WritingPreferences.CJKTypography && s.WritingPreferences.FocusMode && s.WritingPreferences.FontSize == 20 && s.Theme == themeLight, "got %+v", s)
				env.assertUnchanged(want, "corrupt cjkTypography "+tc.name)
			})
		}
	})
}

func TestSettingsCodeTheme(t *testing.T) {
	env := newTestSettingsEnv(t)
	requireEqual(t, must2(env.svc.Get())(t).CodeTheme, codeThemeDefault)

	for _, id := range []string{
		codeThemeVitesse, codeThemeGitHub, codeThemeOne, codeThemeCatppuccin,
		codeThemeRosePine, codeThemeTokyoNight, codeThemeMonochrome, codeThemeDefault,
	} {
		requireNoErr(t, env.svc.SetCodeTheme(" "+strings.ToUpper(id)+" "))
		requireEqual(t, env.mustGet().CodeTheme, id)
	}

	before := mustReadFile(t, env.file)
	requireErrIs(t, env.svc.SetCodeTheme("invalid-theme"), errInvalidCodeTheme)
	env.assertUnchanged(before, "invalid codeTheme")

	env.writeRaw(`{"theme":"dark","codeTheme":"unknown-legacy"}` + "\n")
	requireEqual(t, env.mustGet().CodeTheme, codeThemeDefault)
}
