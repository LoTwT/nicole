package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

const (
	settingsFileName = "settings.json"

	defaultSidebarWidth = 252
	minSidebarWidth     = 200
	maxSidebarWidth     = 400
	maxRecentFolders    = 10

	themeSystem     = "system"
	themeLight      = "light"
	themeDark       = "dark"
	themeBackground = "background"

	codeThemeDefault    = "default"
	codeThemeVitesse    = "vitesse"
	codeThemeGitHub     = "github"
	codeThemeOne        = "one"
	codeThemeCatppuccin = "catppuccin"
	codeThemeRosePine   = "rose-pine"
	codeThemeTokyoNight = "tokyo-night"
	codeThemeMonochrome = "monochrome"

	editorModeLive      = "live"
	editorModeImmersive = "immersive"
	editorModeSource    = "source"
)

var (
	errInvalidTheme      = errors.New("settings: theme must be system, light, dark or background")
	errInvalidCodeTheme  = errors.New("settings: invalid code theme")
	errInvalidEditorMode = errors.New("settings: editor mode must be live, immersive or source")
)

type SlashEnabledSettings struct {
	Live      bool `json:"live"`
	Immersive bool `json:"immersive"`
	Source    bool `json:"source"`
}

type AppSettings struct {
	WritingPreferences WritingPreferences `json:"writingPreferences,omitempty"`

	Theme string `json:"theme"`

	CodeTheme string `json:"codeTheme"`

	Background BackgroundSettings `json:"background"`

	EditorMode string `json:"editorMode"`

	OutlineVisible bool `json:"outlineVisible"`

	FormatToolbarVisible bool `json:"formatToolbarVisible"`

	ShowAllFiles bool `json:"showAllFiles"`

	HideMarkdownExtension bool `json:"hideMarkdownExtension"`

	UIFont      string `json:"uiFont"`
	ReadingFont string `json:"readingFont"`
	CodeFont    string `json:"codeFont"`

	SlashEnabled SlashEnabledSettings `json:"slashEnabled"`

	SidebarWidth int `json:"sidebarWidth"`

	RecentFolders []string `json:"recentFolders"`

	ExpandedFolders map[string][]string `json:"expandedFolders"`

	WorkspaceClosed bool `json:"workspaceClosed,omitempty"`
}

type Settings struct {
	store          *settingsStore
	pickBackground func(context.Context) ([]string, error)
}

func NewSettings(store *settingsStore) *Settings {
	return &Settings{
		store:          store,
		pickBackground: defaultPickBackgroundImage,
	}
}

func (s *Settings) Get() (AppSettings, error) {
	return s.store.get()
}

func (s *Settings) MigrateLegacyTheme(legacy string) (AppSettings, error) {
	return s.store.migrateLegacyTheme(legacy)
}

func (s *Settings) SetTheme(theme string) error {
	return s.store.setTheme(theme)
}

func (s *Settings) SetCodeTheme(theme string) error {
	return s.store.setCodeTheme(theme)
}

func (s *Settings) SetEditorMode(mode string) error {
	return s.store.setEditorMode(mode)
}

func (s *Settings) SetOutlineVisible(visible bool) error {
	return s.store.update(func(settings *AppSettings) {
		settings.OutlineVisible = visible
	})
}

func (s *Settings) SetFormatToolbarVisible(visible bool) error {
	return s.store.update(func(settings *AppSettings) {
		settings.FormatToolbarVisible = visible
	})
}

func (s *Settings) SetFonts(uiFont string, readingFont string, codeFont string) error {
	return s.store.update(func(settings *AppSettings) {
		settings.UIFont = strings.TrimSpace(uiFont)
		settings.ReadingFont = strings.TrimSpace(readingFont)
		settings.CodeFont = strings.TrimSpace(codeFont)
	})
}

func (s *Settings) SetShowAllFiles(visible bool) error {
	return s.store.update(func(settings *AppSettings) {
		settings.ShowAllFiles = visible
	})
}

func (s *Settings) SetHideMarkdownExtension(hidden bool) error {
	return s.store.update(func(settings *AppSettings) {
		settings.HideMarkdownExtension = hidden
	})
}

func (s *Settings) SetSlashEnabled(mode string, enabled bool) error {
	mode = strings.TrimSpace(strings.ToLower(mode))
	switch mode {
	case editorModeLive:
		return s.store.update(func(settings *AppSettings) {
			settings.SlashEnabled.Live = enabled
		})
	case editorModeImmersive:
		return s.store.update(func(settings *AppSettings) {
			settings.SlashEnabled.Immersive = enabled
		})
	case editorModeSource:
		return s.store.update(func(settings *AppSettings) {
			settings.SlashEnabled.Source = enabled
		})
	default:
		return errInvalidEditorMode
	}
}

func (s *Settings) SetSidebarWidth(width int) error {
	return s.store.update(func(settings *AppSettings) {
		settings.SidebarWidth = width
	})
}

func (s *Settings) SetExpandedFolders(root string, folders []string) error {
	root = filepath.Clean(root)
	if root == "." || !filepath.IsAbs(root) {
		return fmt.Errorf("settings: workspace root must be absolute: %q", root)
	}
	return s.store.update(func(settings *AppSettings) {
		if folders = sanitizeRelativeFolders(folders); len(folders) == 0 {
			delete(settings.ExpandedFolders, root)
			return
		}
		settings.ExpandedFolders[root] = folders
	})
}

func (s *Settings) RemoveRecentFolder(folder string) error {
	folder = filepath.Clean(folder)
	return s.store.update(func(settings *AppSettings) {
		kept := settings.RecentFolders[:0]
		for _, item := range settings.RecentFolders {
			if item != folder {
				kept = append(kept, item)
			}
		}
		settings.RecentFolders = append([]string(nil), kept...)
	})
}

type settingsStore struct {
	mu       sync.Mutex
	filePath string
}

func newSettingsStore() (*settingsStore, error) {
	dir, err := userDataDir()
	if err != nil {
		return nil, err
	}
	return newSettingsStoreIn(filepath.Join(dir, settingsFileName)), nil
}

func startupSettingsStore() (*settingsStore, error) {
	filePath, err := startupUserDataPath(settingsFileName)
	if err != nil {
		return nil, err
	}
	return newSettingsStoreIn(filePath), nil
}

func newSettingsStoreIn(filePath string) *settingsStore {
	return &settingsStore{filePath: filePath}
}

type settingsFile struct {
	WritingPreferences    json.RawMessage     `json:"writingPreferences"`
	Theme                 *string             `json:"theme"`
	CodeTheme             json.RawMessage     `json:"codeTheme"`
	Background            json.RawMessage     `json:"background"`
	EditorMode            json.RawMessage     `json:"editorMode"`
	OutlineVisible        json.RawMessage     `json:"outlineVisible"`
	FormatToolbarVisible  json.RawMessage     `json:"formatToolbarVisible"`
	ShowAllFiles          json.RawMessage     `json:"showAllFiles"`
	HideMarkdownExtension json.RawMessage     `json:"hideMarkdownExtension"`
	UIFont                json.RawMessage     `json:"uiFont"`
	ReadingFont           json.RawMessage     `json:"readingFont"`
	CodeFont              json.RawMessage     `json:"codeFont"`
	SlashEnabled          json.RawMessage     `json:"slashEnabled"`
	SidebarWidth          int                 `json:"sidebarWidth"`
	RecentFolders         []string            `json:"recentFolders"`
	ExpandedFolders       map[string][]string `json:"expandedFolders"`
	WorkspaceClosed       bool                `json:"workspaceClosed"`
}

func defaultSettings() AppSettings {
	return AppSettings{
		WritingPreferences: defaultWritingPreferences(),
		Theme:              themeSystem,
		CodeTheme:          codeThemeDefault,
		Background:         defaultBackgroundSettings(),
		EditorMode:         editorModeLive,
		OutlineVisible:     false,
		ShowAllFiles:       true,
		SlashEnabled:       SlashEnabledSettings{Live: true, Immersive: true, Source: true},
		SidebarWidth:       defaultSidebarWidth,
		RecentFolders:      []string{},
		ExpandedFolders:    map[string][]string{},
	}
}

func (s *settingsStore) get() (AppSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, _, err := s.readLocked()
	return settings, err
}

func (s *settingsStore) setTheme(theme string) error {
	theme = strings.TrimSpace(strings.ToLower(theme))
	if !validTheme(theme) {
		return errInvalidTheme
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, _, err := s.readLocked()
	if err != nil {
		return err
	}
	settings.Theme = theme
	settings = normalizeSettings(settings)
	if err := writeJSONFileAtomic(s.filePath, settings); err != nil {
		return err
	}
	applyThemeSource(resolvedTheme(settings))
	return nil
}

func (s *settingsStore) setCodeTheme(theme string) error {
	theme = strings.TrimSpace(strings.ToLower(theme))
	if !validCodeTheme(theme) {
		return errInvalidCodeTheme
	}
	return s.update(func(settings *AppSettings) {
		settings.CodeTheme = theme
	})
}

func (s *settingsStore) setEditorMode(mode string) error {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if !validEditorMode(mode) {
		return errInvalidEditorMode
	}
	return s.update(func(settings *AppSettings) {
		settings.EditorMode = mode
	})
}

func (s *settingsStore) migrateLegacyTheme(legacy string) (AppSettings, error) {
	legacy = strings.TrimSpace(strings.ToLower(legacy))
	s.mu.Lock()
	defer s.mu.Unlock()

	settings, themePresent, err := s.readLocked()
	if err != nil {
		return settings, err
	}
	if themePresent || !validTheme(legacy) {
		return settings, nil
	}
	settings.Theme = legacy
	settings = normalizeSettings(settings)
	if err := writeJSONFileAtomic(s.filePath, settings); err != nil {
		return settings, err
	}
	applyThemeSource(resolvedTheme(settings))
	return settings, nil
}

func (s *settingsStore) recordRecentFolder(folder string) error {
	return s.update(func(settings *AppSettings) {
		settings.RecentFolders = prependRecentFolder(settings.RecentFolders, folder)
	})
}

func (s *settingsStore) markWorkspaceClosed() error {
	return s.update(func(settings *AppSettings) {
		settings.WorkspaceClosed = true
	})
}

func (s *settingsStore) clearWorkspaceClosed() error {
	return s.update(func(settings *AppSettings) {
		settings.WorkspaceClosed = false
	})
}

func (s *settingsStore) update(change func(*AppSettings)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	settings, _, err := s.readLocked()
	if err != nil {
		return err
	}
	change(&settings)
	settings = normalizeSettings(settings)
	return writeJSONFileAtomic(s.filePath, settings)
}

func (s *settingsStore) readLocked() (AppSettings, bool, error) {
	data, err := os.ReadFile(s.filePath)
	if errors.Is(err, fs.ErrNotExist) {
		return defaultSettings(), false, nil
	}
	if err != nil {
		return defaultSettings(), false, err
	}
	var file settingsFile
	if err := json.Unmarshal(data, &file); err != nil {
		if backupErr := backupCorruptFile(s.filePath); backupErr != nil {
			return defaultSettings(), false, fmt.Errorf("settings: cannot read %s: %w (backup failed: %v)", s.filePath, err, backupErr)
		}
		return defaultSettings(), false, nil
	}
	themePresent := file.Theme != nil
	settings := AppSettings{
		WritingPreferences:    decodeWritingPreferences(file.WritingPreferences),
		Theme:                 themeSystem,
		CodeTheme:             decodeString(file.CodeTheme),
		Background:            decodeBackgroundSettings(file.Background),
		EditorMode:            decodeEditorMode(file.EditorMode),
		OutlineVisible:        decodeBoolWithDefault(file.OutlineVisible, false),
		FormatToolbarVisible:  decodeBoolWithDefault(file.FormatToolbarVisible, false),
		ShowAllFiles:          decodeBoolWithDefault(file.ShowAllFiles, true),
		HideMarkdownExtension: decodeBoolWithDefault(file.HideMarkdownExtension, false),
		UIFont:                decodeString(file.UIFont),
		ReadingFont:           decodeString(file.ReadingFont),
		CodeFont:              decodeString(file.CodeFont),
		SlashEnabled:          decodeSlashEnabled(file.SlashEnabled),
		SidebarWidth:          file.SidebarWidth,
		RecentFolders:         file.RecentFolders,
		ExpandedFolders:       file.ExpandedFolders,
		WorkspaceClosed:       file.WorkspaceClosed,
	}
	if file.Theme != nil {
		settings.Theme = *file.Theme
	}
	settings = normalizeSettings(settings)
	if settings.Background.ImageFile != "" && !backgroundFilePresent(filepath.Dir(s.filePath), settings.Background.ImageFile) {
		settings.Background.ImageFile = ""
		settings.Background.DetectedTheme = ""
	}
	return settings, themePresent, nil
}

func decodeEditorMode(raw json.RawMessage) string {
	if len(raw) == 0 {
		return editorModeLive
	}
	var mode string
	if err := json.Unmarshal(raw, &mode); err != nil {
		return editorModeLive
	}
	return mode
}

func decodeBoolWithDefault(raw json.RawMessage, fallback bool) bool {
	if len(raw) == 0 || string(raw) == "null" {
		return fallback
	}
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func decodeString(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return ""
	}
	return value
}

func decodeSlashEnabled(raw json.RawMessage) SlashEnabledSettings {
	settings := SlashEnabledSettings{Live: true, Immersive: true, Source: true}
	if len(raw) == 0 {
		return settings
	}
	var file struct {
		Live      json.RawMessage `json:"live"`
		Immersive json.RawMessage `json:"immersive"`
		Source    json.RawMessage `json:"source"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return settings
	}
	settings.Live = decodeBoolWithDefault(file.Live, true)
	settings.Immersive = decodeBoolWithDefault(file.Immersive, true)
	settings.Source = decodeBoolWithDefault(file.Source, true)
	return settings
}

func normalizeSettings(settings AppSettings) AppSettings {
	settings.WritingPreferences = normalizeWritingPreferences(settings.WritingPreferences)
	settings.Theme = strings.TrimSpace(strings.ToLower(settings.Theme))
	if !validTheme(settings.Theme) {
		settings.Theme = themeSystem
	}
	settings.CodeTheme = strings.TrimSpace(strings.ToLower(settings.CodeTheme))
	if !validCodeTheme(settings.CodeTheme) {
		settings.CodeTheme = codeThemeDefault
	}
	settings.Background = normalizeBackgroundSettings(settings.Background)
	settings.EditorMode = strings.TrimSpace(strings.ToLower(settings.EditorMode))
	if !validEditorMode(settings.EditorMode) {
		settings.EditorMode = editorModeLive
	}
	settings.UIFont = strings.TrimSpace(settings.UIFont)
	settings.ReadingFont = strings.TrimSpace(settings.ReadingFont)
	settings.CodeFont = strings.TrimSpace(settings.CodeFont)
	if settings.SidebarWidth <= 0 {
		settings.SidebarWidth = defaultSidebarWidth
	}
	settings.SidebarWidth = min(max(settings.SidebarWidth, minSidebarWidth), maxSidebarWidth)

	recent := make([]string, 0, len(settings.RecentFolders))
	for _, folder := range settings.RecentFolders {
		folder = filepath.Clean(strings.TrimSpace(folder))
		if folder == "." || !filepath.IsAbs(folder) || slices.Contains(recent, folder) {
			continue
		}
		recent = append(recent, folder)
		if len(recent) == maxRecentFolders {
			break
		}
	}
	settings.RecentFolders = recent

	expanded := make(map[string][]string, len(settings.ExpandedFolders))
	for root, folders := range settings.ExpandedFolders {
		root = filepath.Clean(root)
		if root == "." || !filepath.IsAbs(root) {
			continue
		}
		if folders = sanitizeRelativeFolders(folders); len(folders) > 0 {
			expanded[root] = folders
		}
	}
	settings.ExpandedFolders = expanded
	return settings
}

func validTheme(theme string) bool {
	return theme == themeSystem || theme == themeLight || theme == themeDark || theme == themeBackground
}

func validCodeTheme(theme string) bool {
	switch theme {
	case codeThemeDefault,
		codeThemeVitesse,
		codeThemeGitHub,
		codeThemeOne,
		codeThemeCatppuccin,
		codeThemeRosePine,
		codeThemeTokyoNight,
		codeThemeMonochrome:
		return true
	default:
		return false
	}
}

func resolvedTheme(settings AppSettings) string {
	if settings.Theme == themeBackground {
		if settings.Background.ImageFile != "" && (settings.Background.DetectedTheme == themeLight || settings.Background.DetectedTheme == themeDark) {
			return settings.Background.DetectedTheme
		}
		return themeSystem
	}
	if settings.Theme == themeLight || settings.Theme == themeDark {
		return settings.Theme
	}
	return themeSystem
}

func validEditorMode(mode string) bool {
	return mode == editorModeLive || mode == editorModeImmersive || mode == editorModeSource
}

func themeSource(theme string) mygo.ThemeSource {
	switch theme {
	case themeLight:
		return mygo.ThemeLight
	case themeDark:
		return mygo.ThemeDark
	default:
		return mygo.ThemeSystem
	}
}

var applyThemeSource = func(theme string) {
	mygo.Theme.SetSource(themeSource(theme))
}

func applySavedTheme(store *settingsStore) {
	settings, err := store.get()
	if err != nil {
		return
	}
	applyThemeSource(resolvedTheme(settings))
}

func prependRecentFolder(folders []string, folder string) []string {
	next := []string{folder}
	for _, item := range folders {
		if item != folder {
			next = append(next, item)
		}
		if len(next) == maxRecentFolders {
			break
		}
	}
	return next
}

func sanitizeRelativeFolders(folders []string) []string {
	seen := make(map[string]bool, len(folders))
	kept := make([]string, 0, len(folders))
	for _, folder := range folders {
		folder = strings.TrimSpace(folder)
		if validateRelativePath(folder) != nil {
			continue
		}
		folder = path.Clean(folder)
		if seen[folder] {
			continue
		}
		seen[folder] = true
		kept = append(kept, folder)
	}
	sort.Strings(kept)
	return kept
}
