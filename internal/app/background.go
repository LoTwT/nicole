package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	maxBackgroundDimension, defaultBackgroundOpacity, minBackgroundOpacity, maxBackgroundOpacity = 2560, 0.18, 0.05, 1.0
	backgroundFitCover, backgroundFitContain, backgroundFitRepeat                                = "cover", "contain", "repeat"
	backgroundPosCenter, backgroundPosTop, backgroundPosTopRight, backgroundPosBottomLeft        = "center", "top", "top-right", "bottom-left"
)

var (
	errInvalidBackgroundFit, errInvalidBackgroundPosition  = errors.New("settings: background fit must be cover, contain or repeat"), errors.New("settings: invalid background position")
	errInvalidBackgroundOpacity, errInvalidBackgroundImage = errors.New("settings: background opacity must be a finite number"), errors.New("settings: unsupported or invalid background image")
	backgroundImageExtensions, validBackgroundFits         = stringSet(".png .jpg .jpeg .gif .webp"), stringSet("cover contain repeat")
	validBackgroundPositions                               = stringSet("center top bottom left right top-left top-right bottom-left bottom-right")
)

type BackgroundSettings struct {
	ImageFile     string  `json:"imageFile"`
	DetectedTheme string  `json:"detectedTheme"`
	Opacity       float64 `json:"opacity"`
	Fit           string  `json:"fit"`
	Position      string  `json:"position"`
}
type BackgroundPickResult struct {
	Canceled   bool               `json:"canceled"`
	Background BackgroundSettings `json:"background"`
}

func defaultBackgroundSettings() BackgroundSettings {
	return BackgroundSettings{Opacity: defaultBackgroundOpacity, Fit: backgroundFitCover, Position: backgroundPosCenter}
}
func clampBackgroundOpacity(v float64) float64 {
	return math.Round(min(max(v, minBackgroundOpacity), maxBackgroundOpacity)*100) / 100
}
func decodeBackgroundSettings(raw json.RawMessage) BackgroundSettings {
	f := decodeFields(raw)
	if len(f) == 0 {
		return defaultBackgroundSettings()
	}
	return normalizeBackgroundSettings(BackgroundSettings{
		ImageFile: decodeJSON(f["imageFile"], ""), DetectedTheme: decodeJSON(f["detectedTheme"], ""),
		Opacity: decodeJSON(f["opacity"], defaultBackgroundOpacity),
		Fit:     decodeJSON(f["fit"], backgroundFitCover), Position: decodeJSON(f["position"], backgroundPosCenter),
	})
}
func normalizeBackgroundSettings(s BackgroundSettings) BackgroundSettings {
	if s.ImageFile = strings.TrimSpace(s.ImageFile); !validBackgroundFileName(s.ImageFile) {
		s.ImageFile = ""
	}
	if s.DetectedTheme = strings.TrimSpace(strings.ToLower(s.DetectedTheme)); s.ImageFile == "" || (s.DetectedTheme != themeLight && s.DetectedTheme != themeDark) {
		s.DetectedTheme = ""
	}
	if math.IsNaN(s.Opacity) || math.IsInf(s.Opacity, 0) || s.Opacity <= 0 {
		s.Opacity = defaultBackgroundOpacity
	}
	s.Opacity = clampBackgroundOpacity(s.Opacity)
	if s.Fit = strings.TrimSpace(strings.ToLower(s.Fit)); !validBackgroundFits[s.Fit] {
		s.Fit = backgroundFitCover
	}
	if s.Position = strings.TrimSpace(strings.ToLower(s.Position)); !validBackgroundPositions[s.Position] {
		s.Position = backgroundPosCenter
	}
	return s
}
func validBackgroundFileName(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	if !strings.HasPrefix(name, "background-") || strings.ContainsAny(name, `/\`) || !backgroundImageExtensions[ext] {
		return false
	}
	token := strings.TrimSuffix(strings.TrimPrefix(name, "background-"), ext)
	_, err := hex.DecodeString(token)
	return len(token) == 16 && token == strings.ToLower(token) && err == nil
}
func backgroundFilePresent(dir, name string) bool {
	info, err := os.Lstat(filepath.Join(dir, name))
	return validBackgroundFileName(name) && err == nil && isRegularFileInfo(info)
}
func (s *Settings) PickBackgroundImage(ctx context.Context) (BackgroundPickResult, error) {
	paths, err := s.pickBackground(ctx)
	if err != nil {
		return BackgroundPickResult{}, err
	}
	if len(paths) == 0 || strings.TrimSpace(paths[0]) == "" {
		current, _ := s.store.get()
		return BackgroundPickResult{Canceled: true, Background: current.Background}, nil
	}
	bg, err := s.store.importBackgroundImage(paths[0])
	return BackgroundPickResult{Background: bg}, err
}
func (s *Settings) ClearBackgroundImage() (BackgroundSettings, error) {
	return s.store.clearBackgroundImage()
}
func (s *Settings) SetBackground(opacity float64, fit, position string) error {
	if math.IsNaN(opacity) || math.IsInf(opacity, 0) {
		return errInvalidBackgroundOpacity
	}
	if fit = strings.TrimSpace(strings.ToLower(fit)); !validBackgroundFits[fit] {
		return errInvalidBackgroundFit
	}
	if position = strings.TrimSpace(strings.ToLower(position)); !validBackgroundPositions[position] {
		return errInvalidBackgroundPosition
	}
	return s.set(func(a *AppSettings) {
		a.Background.Opacity, a.Background.Fit, a.Background.Position = clampBackgroundOpacity(opacity), fit, position
	})
}
func removeOldBackgroundFiles(dir, keep string) {
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if name := entry.Name(); name != keep && validBackgroundFileName(name) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}
func (s *settingsStore) importBackgroundImage(sourcePath string) (BackgroundSettings, error) {
	data, ext, detectedTheme, err := prepareBackgroundImage(sourcePath)
	if err != nil {
		return BackgroundSettings{}, err
	}
	token, err := randomHex(8)
	if err != nil {
		return BackgroundSettings{}, err
	}
	fileName := "background-" + token + ext
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := filepath.Dir(s.filePath)
	targetPath := filepath.Join(dir, fileName)
	if err := cmpError(os.MkdirAll(dir, 0o755), writeFileAtomicAbs(targetPath, data)); err != nil {
		return BackgroundSettings{}, err
	}
	settings, _, err := s.readLocked()
	if err == nil {
		settings.Background.ImageFile, settings.Background.DetectedTheme = fileName, detectedTheme
		settings = normalizeSettings(settings)
		err = writeJSONFileAtomic(s.filePath, settings)
	}
	if err != nil {
		_ = os.Remove(targetPath)
		return BackgroundSettings{}, err
	}
	removeOldBackgroundFiles(dir, fileName)
	if settings.Theme == themeBackground {
		applyThemeSource(resolvedTheme(settings))
	}
	return settings.Background, nil
}
func (s *settingsStore) clearBackgroundImage() (BackgroundSettings, error) {
	saved, err := s.updateWithHook(func(a *AppSettings) {
		a.Background.ImageFile, a.Background.DetectedTheme = "", ""
	}, func(a AppSettings) {
		removeOldBackgroundFiles(filepath.Dir(s.filePath), "")
		if a.Theme == themeBackground {
			applyThemeSource(resolvedTheme(a))
		}
	})
	return saved.Background, err
}
func prepareBackgroundImage(sourcePath string) ([]byte, string, string, error) {
	sourcePath = filepath.Clean(strings.TrimSpace(sourcePath))
	if sourcePath == "." || !filepath.IsAbs(sourcePath) || !backgroundImageExtensions[strings.ToLower(filepath.Ext(sourcePath))] {
		return nil, "", "", fmt.Errorf("%w: invalid path or extension", errInvalidBackgroundImage)
	}
	data, err := readVerifiedLocalFile(sourcePath, 32<<20, false, errInvalidBackgroundImage)
	if err != nil || !strings.HasPrefix(http.DetectContentType(data), "image/") {
		return nil, "", "", cmpError(err, fmt.Errorf("%w: unrecognized image content", errInvalidBackgroundImage))
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	ext := "." + strings.ToLower(format)
	if ext == ".jpeg" {
		ext = ".jpg"
	}
	if err != nil || !backgroundImageExtensions[ext] || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 16384 || cfg.Height > 16384 || int64(cfg.Width)*int64(cfg.Height) > 50_000_000 {
		return nil, "", "", fmt.Errorf("%w: %v", errInvalidBackgroundImage, cmpError(err, errors.New("invalid format or dimensions")))
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, "", "", fmt.Errorf("%w: %v", errInvalidBackgroundImage, err)
	}
	detectedTheme := detectBackgroundTheme(img)
	if cfg.Width <= maxBackgroundDimension && cfg.Height <= maxBackgroundDimension {
		return data, ext, detectedTheme, nil
	}
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	tw, th := maxBackgroundDimension, max(1, int(math.Round(float64(h)*float64(maxBackgroundDimension)/float64(w))))
	if h > w {
		tw, th = max(1, int(math.Round(float64(w)*float64(maxBackgroundDimension)/float64(h)))), maxBackgroundDimension
	}
	scaled := image.NewRGBA(image.Rect(0, 0, tw, th))
	draw.ApproxBiLinear.Scale(scaled, scaled.Bounds(), img, bounds, draw.Src, nil)
	if ext == ".jpg" && len(data) >= 4 && data[0] == 0xff && data[1] == 0xd8 {
		for pos := 2; pos+4 <= len(data) && data[pos] == 0xff; {
			for pos < len(data) && data[pos] == 0xff {
				pos++
			}
			if pos >= len(data) || data[pos] == 0xd9 || data[pos] == 0xda {
				break
			}
			marker := data[pos]
			if pos++; marker == 0x01 || (marker >= 0xd0 && marker <= 0xd8) {
				continue
			}
			if pos+2 > len(data) {
				break
			}
			segLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
			if segLen < 2 || pos+segLen > len(data) {
				break
			}
			if marker == 0xe1 && segLen >= 16 && bytes.HasPrefix(data[pos+2:pos+segLen], []byte("Exif\x00\x00")) {
				tiff := data[pos+8 : pos+segLen]
				if order := map[string]binary.ByteOrder{"II": binary.LittleEndian, "MM": binary.BigEndian}[string(tiff[:2])]; order != nil && order.Uint16(tiff[2:4]) == 42 {
					if ifd := int(order.Uint32(tiff[4:8])); ifd >= 8 && ifd+2 <= len(tiff) {
						for i, n, off := 0, int(order.Uint16(tiff[ifd:ifd+2])), ifd+2; i < n && off+12 <= len(tiff); i, off = i+1, off+12 {
							if order.Uint16(tiff[off:off+2]) == 0x0112 && order.Uint16(tiff[off+2:off+4]) == 3 && order.Uint32(tiff[off+4:off+8]) == 1 {
								scaled = applyExifOrientation(scaled, int(order.Uint16(tiff[off+8:off+10])))
								break
							}
						}
					}
				}
				break
			}
			pos += segLen
		}
	}
	var out bytes.Buffer
	for i := 3; ext != ".jpg" && i < len(scaled.Pix); i += 4 {
		if scaled.Pix[i] < 255 {
			err = png.Encode(&out, scaled)
			return out.Bytes(), ".png", detectedTheme, err
		}
	}
	err = jpeg.Encode(&out, scaled, &jpeg.Options{Quality: 88})
	return out.Bytes(), ".jpg", detectedTheme, err
}
func applyExifOrientation(src *image.RGBA, orientation int) *image.RGBA {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	dw, dh := w, h
	if orientation >= 5 {
		dw, dh = h, w
	}
	dst, sub := image.NewRGBA(image.Rect(0, 0, dw, dh)), (orientation-1)&3
	for y := range h {
		for x := range w {
			dx, dy := x, y
			if orientation >= 5 {
				dx, dy = y, x
			}
			if sub == 1 || sub == 2 {
				dx = dw - 1 - dx
			}
			if sub >= 2 {
				dy = dh - 1 - dy
			}
			copy(dst.Pix[dst.PixOffset(dx, dy):][:4], src.Pix[src.PixOffset(x, y):][:4])
		}
	}
	return dst
}
func detectBackgroundTheme(img image.Image) string {
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if w <= 0 || h <= 0 {
		return themeLight
	}
	lin := func(c float64) float64 {
		if c = min(max(c, 0), 1); c <= 0.04045 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	cols, rows, sum := min(w, 64), min(h, 64), 0.0
	for row := range rows {
		y := bounds.Min.Y + (row*2+1)*h/(rows*2)
		for col := range cols {
			r, g, b, a := img.At(bounds.Min.X+(col*2+1)*w/(cols*2), y).RGBA()
			bg := 0.5 * (1.0 - float64(a)/65535.0)
			sum += 0.2126*lin(float64(r)/65535.0+bg) + 0.7152*lin(float64(g)/65535.0+bg) + 0.0722*lin(float64(b)/65535.0+bg)
		}
	}
	if sum/float64(cols*rows) >= 0.179 {
		return themeLight
	}
	return themeDark
}
