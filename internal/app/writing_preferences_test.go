package app

import (
	"encoding/json"
	"testing"
)

func TestWritingPreferencesDecodePersistAndBounds(t *testing.T) {
	env := newTestSettingsEnv(t)
	env.writeRaw(`{"theme":"dark","uiFont":"Test Font","writingPreferences":{"focusMode":true,"typewriterMode":"bad","fontSize":24,"lineHeight":"bad","contentWidth":80,"keybindings":{"format.bold":"Mod-Alt-b","format.italic":4}}}`)

	v := env.mustGet()
	requireTrue(t, v.WritingPreferences.FocusMode && !v.WritingPreferences.TypewriterMode && v.WritingPreferences.CJKTypography &&
		v.WritingPreferences.FontSize == 24 && v.WritingPreferences.LineHeight == 1.7 && v.Theme == "dark" && v.UIFont == "Test Font", "got %#v", v)

	v.WritingPreferences.TypewriterMode = true
	requireNoErr(t, env.svc.SetWritingPreferences(v.WritingPreferences))
	var saved AppSettings
	requireNoErr(t, json.Unmarshal(mustReadFile(t, env.file), &saved))
	requireTrue(t, saved.WritingPreferences.TypewriterMode && saved.UIFont == "Test Font", "saved = %#v", saved)

	env2 := newTestSettingsEnv(t)
	pref := defaultWritingPreferences()
	pref.CustomCSS = "@import 'https://example.test/style.css';"
	requireErr(t, env2.svc.SetWritingPreferences(pref))

	pref.CustomCSS = ".cm-content { color: red; }"
	pref.FontSize = 100
	pref.ContentWidth = 10
	requireNoErr(t, env2.svc.SetWritingPreferences(pref))
	got := env2.mustGet().WritingPreferences
	requireTrue(t, got.FontSize == 36 && got.ContentWidth == 40, "bounds = %#v", got)
}
