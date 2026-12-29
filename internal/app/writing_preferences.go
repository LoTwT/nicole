package app

import (
	"encoding/json"
	"errors"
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

func defaultWritingPreferences() WritingPreferences {
	return WritingPreferences{CJKTypography: true, FontSize: 18, LineHeight: 1.7, ContentWidth: 65, Keybindings: map[string]string{}}
}

func boundedWritingNumber(value, fallback, low, high float64) float64 {
	if value == 0 || math.IsNaN(value) || math.IsInf(value, 0) {
		return fallback
	}
	return math.Min(high, math.Max(low, value))
}

var writingCommandID = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,79}$`)
var unsafeWritingCSS = regexp.MustCompile(`(?i)@|url\s*\(|(?:-webkit-)?image-set\s*\(|\bimage\s*\(|expression\s*\(|javascript:|\\|<|>`)

func stripCSSComments(source string) string {
	var out strings.Builder
	out.Grow(len(source))
	var quote byte
	for i := 0; i < len(source); i++ {
		ch := source[i]
		if quote != 0 {
			if ch == '\\' && i+1 < len(source) {
				out.WriteByte(ch)
				out.WriteByte(source[i+1])
				i++
				continue
			}
			if ch == quote {
				quote = 0
			}
			if ch == '\r' || ch == '\f' {
				out.WriteByte('\n')
			} else {
				out.WriteByte(ch)
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			out.WriteByte(ch)
			continue
		}
		if ch == '/' && i+1 < len(source) && source[i+1] == '*' {
			end := strings.Index(source[i+2:], "*/")
			if end < 0 {
				break
			}
			i += 2 + end + 1
			continue
		}
		if ch == '\r' || ch == '\f' {
			out.WriteByte('\n')
		} else {
			out.WriteByte(ch)
		}
	}
	return out.String()
}

func isUnsafeWritingCSS(css string) bool {
	return unsafeWritingCSS.MatchString(css) || unsafeWritingCSS.MatchString(stripCSSComments(css))
}

func normalizeWritingPreferences(value WritingPreferences) WritingPreferences {
	value.FontSize = boundedWritingNumber(value.FontSize, 18, 12, 36)
	value.LineHeight = boundedWritingNumber(value.LineHeight, 1.7, 1.2, 2.4)
	value.ContentWidth = boundedWritingNumber(value.ContentWidth, 65, 40, 100)
	clean := map[string]string{}
	keys := make([]string, 0, len(value.Keybindings))
	for id := range value.Keybindings {
		keys = append(keys, id)
	}
	slices.Sort(keys)
	for _, id := range keys {
		if len(clean) >= 200 {
			break
		}
		key := value.Keybindings[id]
		if writingCommandID.MatchString(id) && len(key) <= 80 {
			clean[id] = strings.TrimSpace(key)
		}
	}
	value.Keybindings = clean
	if len(value.CustomCSS) > 20000 || isUnsafeWritingCSS(value.CustomCSS) {
		value.CustomCSS = ""
	}
	return value
}

func decodeWritingPreferences(raw json.RawMessage) WritingPreferences {
	value := defaultWritingPreferences()
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return value
	}
	value.FocusMode = decodeJSON(fields["focusMode"], false)
	value.TypewriterMode = decodeJSON(fields["typewriterMode"], false)
	value.CJKTypography = decodeJSON(fields["cjkTypography"], true)
	for key, target := range map[string]*float64{"fontSize": &value.FontSize, "lineHeight": &value.LineHeight, "contentWidth": &value.ContentWidth} {
		var number float64
		if json.Unmarshal(fields[key], &number) == nil && number != 0 {
			*target = number
		}
	}
	value.CustomCSS = decodeJSON(fields["customCss"], "")
	var keys map[string]json.RawMessage
	if json.Unmarshal(fields["keybindings"], &keys) == nil {
		for id, rawKey := range keys {
			var key string
			if json.Unmarshal(rawKey, &key) == nil {
				value.Keybindings[id] = key
			}
		}
	}
	return normalizeWritingPreferences(value)
}

func (s *Settings) SetWritingPreferences(value WritingPreferences) error {
	if len(value.CustomCSS) > 20000 {
		return errors.New("自定义 CSS 不能超过 20 KB")
	}
	if isUnsafeWritingCSS(value.CustomCSS) {
		return errors.New("自定义 CSS 不支持外部资源、转义或 at-rule")
	}
	return s.store.update(func(settings *AppSettings) { settings.WritingPreferences = normalizeWritingPreferences(value) })
}
