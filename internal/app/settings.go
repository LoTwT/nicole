package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

const (
	settingsFileName, defaultSidebarWidth, minSidebarWidth, maxSidebarWidth, maxRecentFolders = "settings.json", 252, 200, 400, 10
	themeSystem, themeLight, themeDark, themeBackground                                       = "system", "light", "dark", "background"
	codeThemeDefault, codeThemeVitesse, codeThemeGitHub, codeThemeOne                         = "default", "vitesse", "github", "one"
	codeThemeCatppuccin, codeThemeRosePine, codeThemeTokyoNight, codeThemeMonochrome          = "catppuccin", "rose-pine", "tokyo-night", "monochrome"
	editorModeLive, editorModeImmersive, editorModeSource                                     = "live", "immersive", "source"
)

var (
	errInvalidTheme, errInvalidCodeTheme = errors.New("settings: theme must be system, light, dark or background"), errors.New("settings: invalid code theme")
	errInvalidEditorMode                 = errors.New("settings: editor mode must be live, immersive or source")
	validThemes                          = stringSet("system light dark background")
	validEditorModes                     = stringSet("live immersive source")
	validCodeThemes                      = stringSet("default vitesse github one catppuccin rose-pine tokyo-night monochrome")
)

type SlashEnabledSettings struct {
	Live      bool `json:"live"`
	Immersive bool `json:"immersive"`
	Source    bool `json:"source"`
}

type AppSettings struct {
	WritingPreferences    WritingPreferences   `json:"writingPreferences,omitempty"`
	Theme                 string               `json:"theme"`
	CodeTheme             string               `json:"codeTheme"`
	Background            BackgroundSettings   `json:"background"`
	EditorMode            string               `json:"editorMode"`
	OutlineVisible        bool                 `json:"outlineVisible"`
	FormatToolbarVisible  bool                 `json:"formatToolbarVisible"`
	ShowAllFiles          bool                 `json:"showAllFiles"`
	HideMarkdownExtension bool                 `json:"hideMarkdownExtension"`
	UIFont                string               `json:"uiFont"`
	ReadingFont           string               `json:"readingFont"`
	CodeFont              string               `json:"codeFont"`
	SlashEnabled          SlashEnabledSettings `json:"slashEnabled"`
	SidebarWidth          int                  `json:"sidebarWidth"`
	RecentFolders         []string             `json:"recentFolders"`
	ExpandedFolders       map[string][]string  `json:"expandedFolders"`
	WorkspaceClosed       bool                 `json:"workspaceClosed,omitempty"`
}

type Settings struct {
	store          *settingsStore
	pickBackground func(context.Context) ([]string, error)
}

func NewSettings(store *settingsStore) *Settings {
	return &Settings{store: store, pickBackground: func(ctx context.Context) ([]string, error) {
		return mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent: mygo.CallerWindow(ctx), Title: "选择背景图片", ButtonLabel: "选择",
			Filters: []mygo.FileFilter{{Name: "图片", Extensions: []string{"png", "jpg", "jpeg", "webp", "gif"}}},
		})
	}}
}

func (s *Settings) set(fn func(*AppSettings)) error { return s.store.update(fn) }
func (s *Settings) Get() (AppSettings, error)       { return s.store.get() }
func (s *Settings) MigrateLegacyTheme(l string) (AppSettings, error) {
	return s.store.migrateLegacyTheme(l)
}
func (s *Settings) SetTheme(theme string) error { return s.store.setTheme(theme) }
func (s *Settings) SetOutlineVisible(v bool) error {
	return s.set(func(a *AppSettings) { a.OutlineVisible = v })
}
func (s *Settings) SetFormatToolbarVisible(v bool) error {
	return s.set(func(a *AppSettings) { a.FormatToolbarVisible = v })
}
func (s *Settings) SetShowAllFiles(v bool) error {
	return s.set(func(a *AppSettings) { a.ShowAllFiles = v })
}
func (s *Settings) SetHideMarkdownExtension(v bool) error {
	return s.set(func(a *AppSettings) { a.HideMarkdownExtension = v })
}
func (s *Settings) SetSidebarWidth(w int) error {
	return s.set(func(a *AppSettings) { a.SidebarWidth = w })
}
func (s *Settings) SetFonts(ui, reading, code string) error {
	return s.set(func(v *AppSettings) {
		v.UIFont, v.ReadingFont, v.CodeFont = strings.TrimSpace(ui), strings.TrimSpace(reading), strings.TrimSpace(code)
	})
}
func (s *Settings) SetCodeTheme(theme string) error {
	if theme = strings.TrimSpace(strings.ToLower(theme)); !validCodeThemes[theme] {
		return errInvalidCodeTheme
	}
	return s.set(func(a *AppSettings) { a.CodeTheme = theme })
}
func (s *Settings) SetEditorMode(mode string) error {
	if mode = strings.TrimSpace(strings.ToLower(mode)); !validEditorModes[mode] {
		return errInvalidEditorMode
	}
	return s.set(func(a *AppSettings) { a.EditorMode = mode })
}
func (s *Settings) SetSlashEnabled(mode string, enabled bool) error {
	if mode = strings.TrimSpace(strings.ToLower(mode)); !validEditorModes[mode] {
		return errInvalidEditorMode
	}
	return s.set(func(a *AppSettings) {
		*map[string]*bool{editorModeLive: &a.SlashEnabled.Live, editorModeImmersive: &a.SlashEnabled.Immersive, editorModeSource: &a.SlashEnabled.Source}[mode] = enabled
	})
}
func (s *Settings) SetExpandedFolders(root string, folders []string) error {
	if root = filepath.Clean(root); root == "." || !filepath.IsAbs(root) {
		return fmt.Errorf("settings: workspace root must be absolute: %q", root)
	}
	return s.set(func(a *AppSettings) {
		if folders = sanitizeRelativeFolders(folders); len(folders) == 0 {
			delete(a.ExpandedFolders, root)
		} else {
			a.ExpandedFolders[root] = folders
		}
	})
}
func (s *Settings) RemoveRecentFolder(folder string) error {
	folder = filepath.Clean(folder)
	return s.set(func(a *AppSettings) {
		a.RecentFolders = slices.DeleteFunc(slices.Clone(a.RecentFolders), func(item string) bool { return item == folder })
	})
}

type settingsStore struct {
	mu       sync.Mutex
	filePath string
}

func startupSettingsStore() (*settingsStore, error) {
	p, err := startupUserDataPath(settingsFileName)
	return newSettingsStoreIn(p), err
}
func newSettingsStoreIn(filePath string) *settingsStore { return &settingsStore{filePath: filePath} }
func (s *settingsStore) get() (AppSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, _, err := s.readLocked()
	return settings, err
}
func (s *settingsStore) setTheme(theme string) error {
	if theme = strings.TrimSpace(strings.ToLower(theme)); !validThemes[theme] {
		return errInvalidTheme
	}
	_, err := s.updateWithHook(func(c *AppSettings) { c.Theme = theme }, func(saved AppSettings) { applyThemeSource(resolvedTheme(saved)) })
	return err
}
func (s *settingsStore) migrateLegacyTheme(legacy string) (AppSettings, error) {
	legacy = strings.TrimSpace(strings.ToLower(legacy))
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, themePresent, err := s.readLocked()
	if err != nil || themePresent || !validThemes[legacy] {
		return settings, err
	}
	settings.Theme = legacy
	settings = normalizeSettings(settings)
	if err := writeJSONFileAtomic(s.filePath, settings); err != nil {
		return settings, err
	}
	applyThemeSource(resolvedTheme(settings))
	return settings, nil
}
func (s *settingsStore) recordRecentFolder(f string) error {
	return s.update(func(a *AppSettings) { a.RecentFolders = prependRecentFolder(a.RecentFolders, f) })
}
func (s *settingsStore) markWorkspaceClosed() error {
	return s.update(func(a *AppSettings) { a.WorkspaceClosed = true })
}
func (s *settingsStore) clearWorkspaceClosed() error {
	return s.update(func(a *AppSettings) { a.WorkspaceClosed = false })
}
func (s *settingsStore) update(fn func(*AppSettings)) error {
	_, err := s.updateWithHook(fn, nil)
	return err
}
func (s *settingsStore) updateWithHook(change func(*AppSettings), afterWrite func(AppSettings)) (AppSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, _, err := s.readLocked()
	if err != nil {
		return AppSettings{}, err
	}
	change(&settings)
	settings = normalizeSettings(settings)
	if err := writeJSONFileAtomic(s.filePath, settings); err != nil {
		return AppSettings{}, err
	}
	if afterWrite != nil {
		afterWrite(settings)
	}
	return settings, nil
}
func (s *settingsStore) readLocked() (AppSettings, bool, error) {
	f, ok, err := readJSONFileWithBackup[map[string]json.RawMessage]("settings", s.filePath)
	if err != nil || !ok {
		return normalizeSettings(AppSettings{WritingPreferences: defaultWritingPreferences(), ShowAllFiles: true, SlashEnabled: SlashEnabledSettings{Live: true, Immersive: true, Source: true}}), false, err
	}
	var rawTheme string
	raw, slash := f["theme"], decodeFields(f["slashEnabled"])
	themePresent := len(raw) > 0 && string(raw) != "null" && json.Unmarshal(raw, &rawTheme) == nil
	settings := AppSettings{
		WritingPreferences: decodeWritingPreferences(f["writingPreferences"]), Theme: themeSystem,
		CodeTheme: decodeJSON(f["codeTheme"], ""), Background: decodeBackgroundSettings(f["background"]),
		EditorMode: decodeJSON(f["editorMode"], editorModeLive), OutlineVisible: decodeJSON(f["outlineVisible"], false),
		FormatToolbarVisible: decodeJSON(f["formatToolbarVisible"], false), ShowAllFiles: decodeJSON(f["showAllFiles"], true),
		HideMarkdownExtension: decodeJSON(f["hideMarkdownExtension"], false),
		UIFont:                decodeJSON(f["uiFont"], ""), ReadingFont: decodeJSON(f["readingFont"], ""), CodeFont: decodeJSON(f["codeFont"], ""),
		SlashEnabled:    SlashEnabledSettings{Live: decodeJSON(slash["live"], true), Immersive: decodeJSON(slash["immersive"], true), Source: decodeJSON(slash["source"], true)},
		SidebarWidth:    decodeJSON(f["sidebarWidth"], 0),
		RecentFolders:   decodeJSON[[]string](f["recentFolders"], nil),
		ExpandedFolders: decodeJSON[map[string][]string](f["expandedFolders"], nil),
		WorkspaceClosed: decodeJSON(f["workspaceClosed"], false),
	}
	if themePresent {
		settings.Theme = rawTheme
	}
	settings = normalizeSettings(settings)
	if settings.Background.ImageFile != "" && !backgroundFilePresent(filepath.Dir(s.filePath), settings.Background.ImageFile) {
		settings.Background.ImageFile, settings.Background.DetectedTheme = "", ""
	}
	return settings, themePresent, nil
}
func decodeFields(raw json.RawMessage) (fields map[string]json.RawMessage) {
	if len(raw) > 0 && string(raw) != "null" {
		_ = json.Unmarshal(raw, &fields)
	}
	return fields
}
func decodeJSON[T any](raw json.RawMessage, fallback T) T {
	var value T
	if len(raw) == 0 || string(raw) == "null" || json.Unmarshal(raw, &value) != nil {
		return fallback
	}
	return value
}
func normalizeSettings(s AppSettings) AppSettings {
	s.WritingPreferences, s.Background = normalizeWritingPreferences(s.WritingPreferences), normalizeBackgroundSettings(s.Background)
	if s.Theme = strings.TrimSpace(strings.ToLower(s.Theme)); !validThemes[s.Theme] {
		s.Theme = themeSystem
	}
	if s.CodeTheme = strings.TrimSpace(strings.ToLower(s.CodeTheme)); !validCodeThemes[s.CodeTheme] {
		s.CodeTheme = codeThemeDefault
	}
	if s.EditorMode = strings.TrimSpace(strings.ToLower(s.EditorMode)); !validEditorModes[s.EditorMode] {
		s.EditorMode = editorModeLive
	}
	s.UIFont, s.ReadingFont, s.CodeFont = strings.TrimSpace(s.UIFont), strings.TrimSpace(s.ReadingFont), strings.TrimSpace(s.CodeFont)
	if s.SidebarWidth <= 0 {
		s.SidebarWidth = defaultSidebarWidth
	}
	s.SidebarWidth = min(max(s.SidebarWidth, minSidebarWidth), maxSidebarWidth)
	recent := make([]string, 0, len(s.RecentFolders))
	for _, f := range s.RecentFolders {
		if f = filepath.Clean(strings.TrimSpace(f)); f != "." && filepath.IsAbs(f) && !slices.Contains(recent, f) && len(recent) < maxRecentFolders {
			recent = append(recent, f)
		}
	}
	s.RecentFolders = recent
	expanded := make(map[string][]string, len(s.ExpandedFolders))
	for root, folders := range s.ExpandedFolders {
		if root = filepath.Clean(root); root != "." && filepath.IsAbs(root) {
			if folders = sanitizeRelativeFolders(folders); len(folders) > 0 {
				expanded[root] = folders
			}
		}
	}
	s.ExpandedFolders = expanded
	return s
}
func resolvedTheme(s AppSettings) string {
	if s.Theme == themeBackground && s.Background.ImageFile != "" && (s.Background.DetectedTheme == themeLight || s.Background.DetectedTheme == themeDark) {
		return s.Background.DetectedTheme
	}
	if s.Theme == themeLight || s.Theme == themeDark {
		return s.Theme
	}
	return themeSystem
}

var applyThemeSource = func(theme string) {
	src := mygo.ThemeSystem
	if theme == themeLight {
		src = mygo.ThemeLight
	} else if theme == themeDark {
		src = mygo.ThemeDark
	}
	mygo.Theme.SetSource(src)
}

func prependRecentFolder(folders []string, folder string) []string {
	next := []string{folder}
	for _, item := range folders {
		if item != folder && len(next) < maxRecentFolders {
			next = append(next, item)
		}
	}
	return next
}
func sanitizeRelativeFolders(folders []string) []string {
	seen, kept := make(map[string]bool, len(folders)), make([]string, 0, len(folders))
	for _, f := range folders {
		if f = strings.TrimSpace(f); validateRelativePath(f) == nil {
			if f = path.Clean(f); !seen[f] {
				seen[f], kept = true, append(kept, f)
			}
		}
	}
	slices.Sort(kept)
	return kept
}
