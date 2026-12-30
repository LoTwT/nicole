package app

import (
	"encoding/json"
	"errors"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
)

type WritingPreferences struct {
	FocusMode      bool              `json:"focusMode"`
	TypewriterMode bool              `json:"typewriterMode"`
	CJKTypography  bool              `json:"cjkTypography"`
	FontSize       float64           `json:"fontSize"`
	LineHeight     float64           `json:"lineHeight"`
	ContentWidth   float64           `json:"contentWidth"`
	Keybindings    map[string]string `json:"keybindings"`
	CustomCSS      string            `json:"customCss"`
}

var (
	writingCommandID = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,79}$`)
	unsafeWritingCSS = regexp.MustCompile(`(?i)@|url\s*\(|(?:-webkit-)?image-set\s*\(|\bimage\s*\(|expression\s*\(|javascript:|\\|<|>`)
)

func defaultWritingPreferences() WritingPreferences {
	return WritingPreferences{CJKTypography: true, FontSize: 18, LineHeight: 1.7, ContentWidth: 65, Keybindings: map[string]string{}}
}
func stripCSSCommentsWith(source, replacement string) string {
	var out strings.Builder
	var quote byte
	for i := 0; i < len(source); i++ {
		ch := source[i]
		if quote != 0 && ch == quote {
			quote = 0
		} else if quote == 0 && (ch == '"' || ch == '\'') {
			quote = ch
		} else if quote == 0 && strings.HasPrefix(source[i:], "/*") {
			out.WriteString(replacement)
			end := strings.Index(source[i+2:], "*/")
			if end < 0 {
				break
			}
			i += 3 + end
			continue
		}
		if ch == '\r' || ch == '\f' {
			ch = '\n'
		}
		out.WriteByte(ch)
	}
	return out.String()
}
func isUnsafeWritingCSS(css string) bool {
	return strings.ContainsAny(css, `<>\\`) || unsafeWritingCSS.MatchString(stripCSSCommentsWith(css, " ")) || unsafeWritingCSS.MatchString(stripCSSCommentsWith(css, ""))
}
func normalizeWritingPreferences(v WritingPreferences) WritingPreferences {
	bound := func(x, fallback, low, high float64) float64 {
		if x == 0 || math.IsNaN(x) || math.IsInf(x, 0) {
			return fallback
		}
		return min(high, max(low, x))
	}
	v.FontSize, v.LineHeight, v.ContentWidth = bound(v.FontSize, 18, 12, 36), bound(v.LineHeight, 1.7, 1.2, 2.4), bound(v.ContentWidth, 65, 40, 100)
	clean := map[string]string{}
	for _, id := range slices.Sorted(maps.Keys(v.Keybindings)) {
		if key := v.Keybindings[id]; len(clean) < 200 && writingCommandID.MatchString(id) && len(key) <= 80 {
			clean[id] = strings.TrimSpace(key)
		}
	}
	v.Keybindings = clean
	if len(v.CustomCSS) > 20000 || isUnsafeWritingCSS(v.CustomCSS) {
		v.CustomCSS = ""
	}
	return v
}
func decodeWritingPreferences(raw json.RawMessage) WritingPreferences {
	v := defaultWritingPreferences()
	if f := decodeFields(raw); len(f) > 0 {
		v.FocusMode, v.TypewriterMode, v.CJKTypography = decodeJSON(f["focusMode"], false), decodeJSON(f["typewriterMode"], false), decodeJSON(f["cjkTypography"], true)
		v.FontSize, v.LineHeight, v.ContentWidth, v.CustomCSS = decodeJSON(f["fontSize"], v.FontSize), decodeJSON(f["lineHeight"], v.LineHeight), decodeJSON(f["contentWidth"], v.ContentWidth), decodeJSON(f["customCss"], "")
		for id, rawKey := range decodeFields(f["keybindings"]) {
			var key string
			if json.Unmarshal(rawKey, &key) == nil {
				v.Keybindings[id] = key
			}
		}
	}
	return normalizeWritingPreferences(v)
}
func (s *Settings) SetWritingPreferences(v WritingPreferences) error {
	if len(v.CustomCSS) > 20000 {
		return errors.New("自定义 CSS 不能超过 20 KB")
	}
	if isUnsafeWritingCSS(v.CustomCSS) {
		return errors.New("自定义 CSS 不支持外部资源、转义或 at-rule")
	}
	return s.set(func(a *AppSettings) { a.WritingPreferences = normalizeWritingPreferences(v) })
}
