package app

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	backgroundFilePrefix = "background-"
	backgroundHexLength  = 16

	maxBackgroundImageBytes  = 32 * 1024 * 1024
	maxBackgroundDimension   = 2560
	maxBackgroundDecodeEdge  = 16384
	maxBackgroundDecodeArea  = 50_000_000
	backgroundSampleGridSize = 64
	backgroundLightThreshold = 0.179

	defaultBackgroundOpacity = 0.18
	minBackgroundOpacity     = 0.05
	maxBackgroundOpacity     = 1.0

	backgroundFitCover   = "cover"
	backgroundFitContain = "contain"
	backgroundFitRepeat  = "repeat"

	backgroundPosCenter      = "center"
	backgroundPosTop         = "top"
	backgroundPosBottom      = "bottom"
	backgroundPosLeft        = "left"
	backgroundPosRight       = "right"
	backgroundPosTopLeft     = "top-left"
	backgroundPosTopRight    = "top-right"
	backgroundPosBottomLeft  = "bottom-left"
	backgroundPosBottomRight = "bottom-right"
)

var (
	errInvalidBackgroundFit      = errors.New("settings: background fit must be cover, contain or repeat")
	errInvalidBackgroundPosition = errors.New("settings: invalid background position")
	errInvalidBackgroundOpacity  = errors.New("settings: background opacity must be a finite number")
	errInvalidBackgroundImage    = errors.New("settings: unsupported or invalid background image")

	backgroundImageExtensions = map[string]bool{
		".png":  true,
		".jpg":  true,
		".jpeg": true,
		".gif":  true,
		".webp": true,
	}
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
	return BackgroundSettings{
		Opacity:  defaultBackgroundOpacity,
		Fit:      backgroundFitCover,
		Position: backgroundPosCenter,
	}
}

func decodeBackgroundSettings(raw json.RawMessage) BackgroundSettings {
	settings := defaultBackgroundSettings()
	if len(raw) == 0 || string(raw) == "null" {
		return settings
	}
	var file struct {
		ImageFile     json.RawMessage `json:"imageFile"`
		DetectedTheme json.RawMessage `json:"detectedTheme"`
		Opacity       json.RawMessage `json:"opacity"`
		Fit           json.RawMessage `json:"fit"`
		Position      json.RawMessage `json:"position"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return settings
	}
	settings.ImageFile = decodeString(file.ImageFile)
	settings.DetectedTheme = decodeString(file.DetectedTheme)
	settings.Opacity = decodeFloatWithDefault(file.Opacity, defaultBackgroundOpacity)
	if fit := decodeString(file.Fit); fit != "" {
		settings.Fit = fit
	}
	if position := decodeString(file.Position); position != "" {
		settings.Position = position
	}
	return normalizeBackgroundSettings(settings)
}

func decodeFloatWithDefault(raw json.RawMessage, fallback float64) float64 {
	if len(raw) == 0 || string(raw) == "null" {
		return fallback
	}
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func normalizeBackgroundSettings(settings BackgroundSettings) BackgroundSettings {
	settings.ImageFile = strings.TrimSpace(settings.ImageFile)
	if !validBackgroundFileName(settings.ImageFile) {
		settings.ImageFile = ""
	}
	settings.DetectedTheme = strings.TrimSpace(strings.ToLower(settings.DetectedTheme))
	if settings.ImageFile == "" || (settings.DetectedTheme != themeLight && settings.DetectedTheme != themeDark) {
		settings.DetectedTheme = ""
	}
	if math.IsNaN(settings.Opacity) || math.IsInf(settings.Opacity, 0) || settings.Opacity <= 0 {
		settings.Opacity = defaultBackgroundOpacity
	} else {
		settings.Opacity = clampBackgroundOpacity(settings.Opacity)
	}
	settings.Fit = strings.TrimSpace(strings.ToLower(settings.Fit))
	if !validBackgroundFit(settings.Fit) {
		settings.Fit = backgroundFitCover
	}
	settings.Position = strings.TrimSpace(strings.ToLower(settings.Position))
	if !validBackgroundPosition(settings.Position) {
		settings.Position = backgroundPosCenter
	}
	return settings
}

func clampBackgroundOpacity(value float64) float64 {
	clamped := min(max(value, minBackgroundOpacity), maxBackgroundOpacity)
	return math.Round(clamped*100) / 100
}

func validBackgroundFit(fit string) bool {
	return fit == backgroundFitCover || fit == backgroundFitContain || fit == backgroundFitRepeat
}

func validBackgroundPosition(position string) bool {
	switch position {
	case backgroundPosCenter,
		backgroundPosTop,
		backgroundPosBottom,
		backgroundPosLeft,
		backgroundPosRight,
		backgroundPosTopLeft,
		backgroundPosTopRight,
		backgroundPosBottomLeft,
		backgroundPosBottomRight:
		return true
	default:
		return false
	}
}

func validBackgroundFileName(name string) bool {
	if !strings.HasPrefix(name, backgroundFilePrefix) {
		return false
	}
	if strings.ContainsAny(name, `/\`) {
		return false
	}
	ext := strings.ToLower(filepath.Ext(name))
	if !backgroundImageExtensions[ext] {
		return false
	}
	token := strings.TrimSuffix(strings.TrimPrefix(name, backgroundFilePrefix), ext)
	if len(token) != backgroundHexLength {
		return false
	}
	for _, r := range token {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			return false
		}
	}
	return true
}

func backgroundFilePresent(dir, name string) bool {
	if name == "" || !validBackgroundFileName(name) {
		return false
	}
	info, err := os.Lstat(filepath.Join(dir, name))
	if err != nil {
		return false
	}
	return info.Mode()&fs.ModeSymlink == 0 && info.Mode().IsRegular()
}

func newBackgroundFileName(ext string) (string, error) {
	var random [backgroundHexLength / 2]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return backgroundFilePrefix + hex.EncodeToString(random[:]) + ext, nil
}

func defaultPickBackgroundImage(ctx context.Context) ([]string, error) {
	return mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "选择背景图片",
		ButtonLabel: "选择",
		Filters: []mygo.FileFilter{
			{
				Name:       "图片",
				Extensions: []string{"png", "jpg", "jpeg", "webp", "gif"},
			},
		},
	})
}

func (s *Settings) PickBackgroundImage(ctx context.Context) (BackgroundPickResult, error) {
	paths, err := s.pickBackground(ctx)
	if err != nil {
		return BackgroundPickResult{}, err
	}
	if len(paths) == 0 || strings.TrimSpace(paths[0]) == "" {
		current, getErr := s.store.get()
		if getErr != nil {
			return BackgroundPickResult{Canceled: true}, nil
		}
		return BackgroundPickResult{
			Canceled:   true,
			Background: current.Background,
		}, nil
	}
	background, err := s.store.importBackgroundImage(paths[0])
	if err != nil {
		return BackgroundPickResult{}, err
	}
	return BackgroundPickResult{
		Canceled:   false,
		Background: background,
	}, nil
}

func (s *Settings) ClearBackgroundImage() (BackgroundSettings, error) {
	return s.store.clearBackgroundImage()
}

func (s *Settings) SetBackground(opacity float64, fit string, position string) error {
	return s.store.setBackground(opacity, fit, position)
}

func (s *settingsStore) setBackground(opacity float64, fit string, position string) error {
	if math.IsNaN(opacity) || math.IsInf(opacity, 0) {
		return errInvalidBackgroundOpacity
	}
	fit = strings.TrimSpace(strings.ToLower(fit))
	if !validBackgroundFit(fit) {
		return errInvalidBackgroundFit
	}
	position = strings.TrimSpace(strings.ToLower(position))
	if !validBackgroundPosition(position) {
		return errInvalidBackgroundPosition
	}
	return s.update(func(settings *AppSettings) {
		settings.Background.Opacity = clampBackgroundOpacity(opacity)
		settings.Background.Fit = fit
		settings.Background.Position = position
	})
}

func (s *settingsStore) importBackgroundImage(sourcePath string) (BackgroundSettings, error) {
	data, ext, detectedTheme, err := prepareBackgroundImage(sourcePath)
	if err != nil {
		return BackgroundSettings{}, err
	}
	fileName, err := newBackgroundFileName(ext)
	if err != nil {
		return BackgroundSettings{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return BackgroundSettings{}, err
	}
	targetPath := filepath.Join(dir, fileName)
	if err := writeFileAtomicAbs(targetPath, data); err != nil {
		return BackgroundSettings{}, err
	}

	settings, _, readErr := s.readLocked()
	var writeErr error
	if readErr == nil {
		settings.Background.ImageFile = fileName
		settings.Background.DetectedTheme = detectedTheme
		settings = normalizeSettings(settings)
		writeErr = writeJSONFileAtomic(s.filePath, settings)
	}
	if readErr != nil || writeErr != nil {
		_ = os.Remove(targetPath)
		if readErr != nil {
			return BackgroundSettings{}, readErr
		}
		return BackgroundSettings{}, writeErr
	}

	cleanupBackgroundFiles(dir, fileName)
	if settings.Theme == themeBackground {
		applyThemeSource(resolvedTheme(settings))
	}
	return settings.Background, nil
}

func (s *settingsStore) clearBackgroundImage() (BackgroundSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	settings, _, err := s.readLocked()
	if err != nil {
		return BackgroundSettings{}, err
	}
	settings.Background.ImageFile = ""
	settings.Background.DetectedTheme = ""
	settings = normalizeSettings(settings)
	if err := writeJSONFileAtomic(s.filePath, settings); err != nil {
		return BackgroundSettings{}, err
	}

	cleanupBackgroundFiles(filepath.Dir(s.filePath), "")
	if settings.Theme == themeBackground {
		applyThemeSource(resolvedTheme(settings))
	}
	return settings.Background, nil
}

func cleanupBackgroundFiles(dir, keep string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == keep || !validBackgroundFileName(name) {
			continue
		}
		_ = os.Remove(filepath.Join(dir, name))
	}
}

func prepareBackgroundImage(sourcePath string) ([]byte, string, string, error) {
	sourcePath = filepath.Clean(strings.TrimSpace(sourcePath))
	if sourcePath == "." || !filepath.IsAbs(sourcePath) {
		return nil, "", "", fmt.Errorf("%w: path must be absolute", errInvalidBackgroundImage)
	}
	ext := strings.ToLower(filepath.Ext(sourcePath))
	if !backgroundImageExtensions[ext] {
		return nil, "", "", fmt.Errorf("%w: unsupported extension %q", errInvalidBackgroundImage, ext)
	}
	lstatInfo, err := os.Lstat(sourcePath)
	if err != nil {
		return nil, "", "", err
	}
	if lstatInfo.Mode()&fs.ModeSymlink != 0 {
		return nil, "", "", fmt.Errorf("%w: symbolic links are not allowed", errInvalidBackgroundImage)
	}
	if !lstatInfo.Mode().IsRegular() {
		return nil, "", "", fmt.Errorf("%w: source is not a regular file", errInvalidBackgroundImage)
	}
	if lstatInfo.Size() == 0 || lstatInfo.Size() > maxBackgroundImageBytes {
		return nil, "", "", fmt.Errorf("%w: file size out of range", errInvalidBackgroundImage)
	}

	file, err := os.Open(sourcePath)
	if err != nil {
		return nil, "", "", err
	}
	defer file.Close()
	statInfo, err := file.Stat()
	if err != nil {
		return nil, "", "", err
	}
	if !os.SameFile(lstatInfo, statInfo) || !statInfo.Mode().IsRegular() {
		return nil, "", "", fmt.Errorf("%w: source changed during read", errInvalidBackgroundImage)
	}

	data, err := io.ReadAll(io.LimitReader(file, maxBackgroundImageBytes+1))
	if err != nil {
		return nil, "", "", err
	}
	if len(data) == 0 || len(data) > maxBackgroundImageBytes {
		return nil, "", "", fmt.Errorf("%w: file size out of range", errInvalidBackgroundImage)
	}
	if !strings.HasPrefix(http.DetectContentType(data), "image/") {
		return nil, "", "", fmt.Errorf("%w: unrecognized image content", errInvalidBackgroundImage)
	}

	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, "", "", fmt.Errorf("%w: %v", errInvalidBackgroundImage, err)
	}
	canonicalExt, allowed := canonicalBackgroundExt(format)
	if !allowed {
		return nil, "", "", fmt.Errorf("%w: unsupported format %q", errInvalidBackgroundImage, format)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		cfg.Width > maxBackgroundDecodeEdge || cfg.Height > maxBackgroundDecodeEdge ||
		int64(cfg.Width)*int64(cfg.Height) > maxBackgroundDecodeArea {
		return nil, "", "", fmt.Errorf("%w: dimensions %dx%d exceed limit", errInvalidBackgroundImage, cfg.Width, cfg.Height)
	}

	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, "", "", fmt.Errorf("%w: %v", errInvalidBackgroundImage, err)
	}
	detectedTheme := detectBackgroundTheme(img)

	if cfg.Width <= maxBackgroundDimension && cfg.Height <= maxBackgroundDimension {
		return data, canonicalExt, detectedTheme, nil
	}

	scaled := downscaleBackgroundImage(img, maxBackgroundDimension)
	if canonicalExt == ".jpg" {
		if orientation := readJPEGExifOrientation(data); orientation > 1 {
			scaled = applyExifOrientation(scaled, orientation)
		}
	}
	var out bytes.Buffer
	if imageHasTransparency(scaled) {
		if err := png.Encode(&out, scaled); err != nil {
			return nil, "", "", err
		}
		return out.Bytes(), ".png", detectedTheme, nil
	}
	if err := jpeg.Encode(&out, scaled, &jpeg.Options{Quality: 88}); err != nil {
		return nil, "", "", err
	}
	return out.Bytes(), ".jpg", detectedTheme, nil
}

func canonicalBackgroundExt(format string) (string, bool) {
	switch strings.ToLower(format) {
	case "png":
		return ".png", true
	case "jpeg":
		return ".jpg", true
	case "gif":
		return ".gif", true
	case "webp":
		return ".webp", true
	default:
		return "", false
	}
}

func downscaleBackgroundImage(src image.Image, maxEdge int) *image.NRGBA {
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	var targetW, targetH int
	if w >= h {
		targetW = maxEdge
		targetH = max(1, int(math.Round(float64(h)*float64(maxEdge)/float64(w))))
	} else {
		targetH = maxEdge
		targetW = max(1, int(math.Round(float64(w)*float64(maxEdge)/float64(h))))
	}
	dst := image.NewNRGBA(image.Rect(0, 0, targetW, targetH))
	draw.BiLinear.Scale(dst, dst.Bounds(), src, bounds, draw.Over, nil)
	return dst
}

func imageHasTransparency(img *image.NRGBA) bool {
	for i := 3; i < len(img.Pix); i += 4 {
		if img.Pix[i] < 255 {
			return true
		}
	}
	return false
}

func readJPEGExifOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xff || data[1] != 0xd8 {
		return 1
	}
	pos := 2
	for pos+4 <= len(data) {
		if data[pos] != 0xff {
			return 1
		}
		for pos < len(data) && data[pos] == 0xff {
			pos++
		}
		if pos >= len(data) {
			return 1
		}
		marker := data[pos]
		pos++
		if marker == 0xd9 || marker == 0xda {
			return 1
		}
		if marker == 0x01 || (marker >= 0xd0 && marker <= 0xd8) {
			continue
		}
		if pos+2 > len(data) {
			return 1
		}
		segLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(data) {
			return 1
		}
		if marker == 0xe1 && segLen >= 8 {
			segment := data[pos+2 : pos+segLen]
			if bytes.HasPrefix(segment, []byte("Exif\x00\x00")) {
				return parseTIFFOrientation(segment[6:])
			}
		}
		pos += segLen
	}
	return 1
}

func parseTIFFOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(tiff[0:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(tiff[2:4]) != 42 {
		return 1
	}
	ifdOffset := int(order.Uint32(tiff[4:8]))
	if ifdOffset < 8 || ifdOffset+2 > len(tiff) {
		return 1
	}
	entries := int(order.Uint16(tiff[ifdOffset : ifdOffset+2]))
	offset := ifdOffset + 2
	for i := 0; i < entries && offset+12 <= len(tiff); i++ {
		tag := order.Uint16(tiff[offset : offset+2])
		fieldType := order.Uint16(tiff[offset+2 : offset+4])
		count := order.Uint32(tiff[offset+4 : offset+8])
		if tag == 0x0112 && fieldType == 3 && count == 1 {
			val := int(order.Uint16(tiff[offset+8 : offset+10]))
			if val >= 1 && val <= 8 {
				return val
			}
			return 1
		}
		offset += 12
	}
	return 1
}

func applyExifOrientation(src *image.NRGBA, orientation int) *image.NRGBA {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	dstW, dstH := w, h
	if orientation >= 5 {
		dstW, dstH = h, w
	}
	dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch orientation {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			si := src.PixOffset(x, y)
			di := dst.PixOffset(dx, dy)
			copy(dst.Pix[di:di+4], src.Pix[si:si+4])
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

	cols := min(w, backgroundSampleGridSize)
	rows := min(h, backgroundSampleGridSize)
	var sum float64
	var count int
	for row := 0; row < rows; row++ {
		y := bounds.Min.Y + (row*2+1)*h/(rows*2)
		for col := 0; col < cols; col++ {
			x := bounds.Min.X + (col*2+1)*w/(cols*2)
			r, g, b, a := img.At(x, y).RGBA()
			alpha := float64(a) / 65535.0
			const backdrop = 0.5
			sr := float64(r)/65535.0 + backdrop*(1.0-alpha)
			sg := float64(g)/65535.0 + backdrop*(1.0-alpha)
			sb := float64(b)/65535.0 + backdrop*(1.0-alpha)
			sum += 0.2126*srgbToLinear(sr) + 0.7152*srgbToLinear(sg) + 0.0722*srgbToLinear(sb)
			count++
		}
	}
	if count == 0 {
		return themeLight
	}
	if sum/float64(count) >= backgroundLightThreshold {
		return themeLight
	}
	return themeDark
}

func srgbToLinear(channel float64) float64 {
	if channel <= 0 {
		return 0
	}
	if channel >= 1 {
		return 1
	}
	if channel <= 0.04045 {
		return channel / 12.92
	}
	return math.Pow((channel+0.055)/1.055, 2.4)
}
