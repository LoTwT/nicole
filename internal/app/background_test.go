package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

func writeSolidPNG(t *testing.T, path string, width, height int, c color.NRGBA) {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestDetectBackgroundThemeLuminance(t *testing.T) {
	cases := []struct {
		name  string
		color color.NRGBA
		want  string
	}{
		{"white", color.NRGBA{R: 250, G: 250, B: 252, A: 255}, themeLight},
		{"pastel sky", color.NRGBA{R: 186, G: 214, B: 245, A: 255}, themeLight},
		{"black", color.NRGBA{R: 12, G: 12, B: 16, A: 255}, themeDark},
		{"deep navy", color.NRGBA{R: 24, G: 36, B: 68, A: 255}, themeDark},
		{"transparent over mid-gray", color.NRGBA{R: 0, G: 0, B: 0, A: 0}, themeLight},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			img := image.NewNRGBA(image.Rect(0, 0, 32, 32))
			for y := 0; y < 32; y++ {
				for x := 0; x < 32; x++ {
					img.SetNRGBA(x, y, tc.color)
				}
			}
			if got := detectBackgroundTheme(img); got != tc.want {
				t.Errorf("detectBackgroundTheme(%s) = %q, want %q", tc.name, got, tc.want)
			}
		})
	}
}

func TestPickAndClearBackgroundImageLifecycle(t *testing.T) {
	store, dir := newTestSettings(t)
	settings := NewSettings(store)
	applied := captureThemeSource(t)

	sourceDir := t.TempDir()
	lightPath := filepath.Join(sourceDir, "light.png")
	darkPath := filepath.Join(sourceDir, "dark.png")
	writeSolidPNG(t, lightPath, 64, 64, color.NRGBA{R: 245, G: 245, B: 245, A: 255})
	writeSolidPNG(t, darkPath, 64, 64, color.NRGBA{R: 18, G: 20, B: 28, A: 255})

	if err := settings.SetTheme(themeBackground); err != nil {
		t.Fatal(err)
	}
	if want := []string{themeSystem}; !reflect.DeepEqual(*applied, want) {
		t.Fatalf("theme without image applied %q, want %q", *applied, want)
	}

	settings.pickBackground = func(context.Context) ([]string, error) {
		return []string{lightPath}, nil
	}
	pickedLight, err := settings.PickBackgroundImage(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if pickedLight.Canceled {
		t.Fatal("PickBackgroundImage returned Canceled = true")
	}
	if !validBackgroundFileName(pickedLight.Background.ImageFile) {
		t.Fatalf("unexpected ImageFile %q", pickedLight.Background.ImageFile)
	}
	if pickedLight.Background.DetectedTheme != themeLight {
		t.Errorf("DetectedTheme = %q, want %q", pickedLight.Background.DetectedTheme, themeLight)
	}
	if want := []string{themeSystem, themeLight}; !reflect.DeepEqual(*applied, want) {
		t.Errorf("applied themes = %q, want %q", *applied, want)
	}
	firstFile := filepath.Join(dir, pickedLight.Background.ImageFile)
	if _, err := os.Stat(firstFile); err != nil {
		t.Fatalf("stored background file missing: %v", err)
	}

	settings.pickBackground = func(context.Context) ([]string, error) {
		return []string{darkPath}, nil
	}
	pickedDark, err := settings.PickBackgroundImage(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if pickedDark.Background.DetectedTheme != themeDark {
		t.Errorf("DetectedTheme = %q, want %q", pickedDark.Background.DetectedTheme, themeDark)
	}
	if pickedDark.Background.ImageFile == pickedLight.Background.ImageFile {
		t.Errorf("replacement reused old filename %q", pickedDark.Background.ImageFile)
	}
	if _, err := os.Stat(firstFile); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("old background file was not removed: %v", err)
	}
	if want := []string{themeSystem, themeLight, themeDark}; !reflect.DeepEqual(*applied, want) {
		t.Errorf("applied themes = %q, want %q", *applied, want)
	}

	cleared, err := settings.ClearBackgroundImage()
	if err != nil {
		t.Fatal(err)
	}
	if cleared.ImageFile != "" || cleared.DetectedTheme != "" {
		t.Errorf("cleared background = %+v, want empty ImageFile and DetectedTheme", cleared)
	}
	if _, err := os.Stat(filepath.Join(dir, pickedDark.Background.ImageFile)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("cleared background file still exists: %v", err)
	}
	if want := []string{themeSystem, themeLight, themeDark, themeSystem}; !reflect.DeepEqual(*applied, want) {
		t.Errorf("applied themes after clear = %q, want %q", *applied, want)
	}
}

func TestPickBackgroundImageCanceled(t *testing.T) {
	store, _ := newTestSettings(t)
	settings := NewSettings(store)
	settings.pickBackground = func(context.Context) ([]string, error) {
		return nil, nil
	}
	result, err := settings.PickBackgroundImage(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !result.Canceled {
		t.Error("Canceled = false, want true")
	}
	if result.Background.ImageFile != "" {
		t.Errorf("ImageFile = %q, want empty", result.Background.ImageFile)
	}
}

func TestPrepareBackgroundImageDownscalesOversized(t *testing.T) {
	sourcePath := filepath.Join(t.TempDir(), "large.png")
	writeSolidPNG(t, sourcePath, 3000, 1500, color.NRGBA{R: 20, G: 24, B: 30, A: 255})

	data, ext, detected, err := prepareBackgroundImage(sourcePath)
	if err != nil {
		t.Fatal(err)
	}
	if ext != ".jpg" {
		t.Errorf("ext = %q, want .jpg for opaque downscaled image", ext)
	}
	if detected != themeDark {
		t.Errorf("detected = %q, want %q", detected, themeDark)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != maxBackgroundDimension || cfg.Height != maxBackgroundDimension/2 {
		t.Errorf("downscaled dimensions = %dx%d, want %dx%d", cfg.Width, cfg.Height, maxBackgroundDimension, maxBackgroundDimension/2)
	}
}

func TestPrepareBackgroundImageRejectsInvalidSources(t *testing.T) {
	dir := t.TempDir()
	svgPath := filepath.Join(dir, "vector.svg")
	if err := os.WriteFile(svgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), 0o644); err != nil {
		t.Fatal(err)
	}
	fakePNG := filepath.Join(dir, "fake.png")
	if err := os.WriteFile(fakePNG, []byte("not a png"), 0o644); err != nil {
		t.Fatal(err)
	}
	emptyPNG := filepath.Join(dir, "empty.png")
	if err := os.WriteFile(emptyPNG, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	realPNG := filepath.Join(dir, "real.png")
	writeSolidPNG(t, realPNG, 16, 16, color.NRGBA{R: 240, G: 240, B: 240, A: 255})
	symlinkPNG := filepath.Join(dir, "link.png")
	if err := os.Symlink(realPNG, symlinkPNG); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	for _, candidate := range []string{"relative.png", svgPath, fakePNG, emptyPNG, symlinkPNG} {
		if _, _, _, err := prepareBackgroundImage(candidate); !errors.Is(err, errInvalidBackgroundImage) {
			t.Errorf("prepareBackgroundImage(%q) = %v, want %v", candidate, err, errInvalidBackgroundImage)
		}
	}
}

func TestSetBackgroundValidationAndFaultTolerance(t *testing.T) {
	store, dir := newTestSettings(t)
	settings := NewSettings(store)

	if err := settings.SetBackground(0.35, backgroundFitContain, backgroundPosTopRight); err != nil {
		t.Fatal(err)
	}
	loaded, err := store.get()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Background.Opacity != 0.35 || loaded.Background.Fit != backgroundFitContain || loaded.Background.Position != backgroundPosTopRight {
		t.Errorf("Background = %+v, want opacity=0.35 fit=contain position=top-right", loaded.Background)
	}

	if err := settings.SetBackground(2.5, backgroundFitRepeat, backgroundPosBottomLeft); err != nil {
		t.Fatal(err)
	}
	loaded, err = store.get()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Background.Opacity != maxBackgroundOpacity {
		t.Errorf("clamped Opacity = %v, want %v", loaded.Background.Opacity, maxBackgroundOpacity)
	}

	if err := settings.SetBackground(math.NaN(), backgroundFitCover, backgroundPosCenter); !errors.Is(err, errInvalidBackgroundOpacity) {
		t.Errorf("SetBackground(NaN) = %v, want %v", err, errInvalidBackgroundOpacity)
	}
	if err := settings.SetBackground(0.2, "stretch", backgroundPosCenter); !errors.Is(err, errInvalidBackgroundFit) {
		t.Errorf("SetBackground(stretch) = %v, want %v", err, errInvalidBackgroundFit)
	}
	if err := settings.SetBackground(0.2, backgroundFitCover, "diagonal"); !errors.Is(err, errInvalidBackgroundPosition) {
		t.Errorf("SetBackground(diagonal) = %v, want %v", err, errInvalidBackgroundPosition)
	}

	filePath := filepath.Join(dir, settingsFileName)
	corruptBackground := map[string]any{
		"theme": themeDark,
		"background": map[string]any{
			"imageFile":     "../escape.png",
			"detectedTheme": "light",
			"opacity":       "bad",
			"fit":           123,
			"position":      true,
		},
	}
	content := writeSettingsJSON(t, filePath, corruptBackground)
	loaded, err = store.get()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Theme != themeDark {
		t.Errorf("Theme = %q, want %q", loaded.Theme, themeDark)
	}
	if loaded.Background != defaultBackgroundSettings() {
		t.Errorf("Background = %+v, want defaults %+v", loaded.Background, defaultBackgroundSettings())
	}
	assertSettingsFileUnchanged(t, filePath, content, "corrupt background fields")
}

func TestImageProtocolServesActiveBackgroundAndBlocksInvalid(t *testing.T) {
	store, dir := newTestSettings(t)
	settings := NewSettings(store)
	sourceDir := t.TempDir()
	pngPath := filepath.Join(sourceDir, "bg.png")
	writeSolidPNG(t, pngPath, 32, 32, color.NRGBA{R: 120, G: 130, B: 140, A: 255})
	settings.pickBackground = func(context.Context) ([]string, error) {
		return []string{pngPath}, nil
	}
	picked, err := settings.PickBackgroundImage(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	activeName := picked.Background.ImageFile
	handler := newImageHandler(&workspaceState{}, store)

	doReq := func(method, target string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	okRes := doReq(http.MethodGet, "nicole-image://localhost/app/background/"+activeName)
	if okRes.Code != http.StatusOK {
		t.Fatalf("GET active background = %d, want 200", okRes.Code)
	}
	if got := okRes.Header().Get("Content-Type"); got != "image/png" {
		t.Errorf("Content-Type = %q, want image/png", got)
	}
	if got := okRes.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}

	staleName := "background-0123456789abcdef.png"
	if staleName == activeName {
		staleName = "background-fedcba9876543210.png"
	}
	mustWriteFile(t, filepath.Join(dir, staleName), []byte("stale"))

	for _, target := range []string{
		"nicole-image://localhost/app/background/" + staleName,
		"nicole-image://localhost/app/background/../settings.json",
		"nicole-image://localhost/app/background/settings.json",
		"nicole-image://elsewhere/app/background/" + activeName,
	} {
		if res := doReq(http.MethodGet, target); res.Code != http.StatusNotFound {
			t.Errorf("GET %q = %d, want 404", target, res.Code)
		}
	}

	if res := doReq(http.MethodPost, "nicole-image://localhost/app/background/"+activeName); res.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST background = %d, want 405", res.Code)
	}

	if err := os.Remove(filepath.Join(dir, activeName)); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "outside.png")
	writeSolidPNG(t, outside, 16, 16, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
	if err := os.Symlink(outside, filepath.Join(dir, activeName)); err == nil {
		if res := doReq(http.MethodGet, "nicole-image://localhost/app/background/"+activeName); res.Code != http.StatusNotFound {
			t.Errorf("GET symlinked background = %d, want 404", res.Code)
		}
	}

	var stored map[string]any
	raw, err := os.ReadFile(filepath.Join(dir, settingsFileName))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	if _, ok := stored["background"]; !ok {
		t.Error("settings.json missing background field")
	}
}

func injectJPEGExifOrientation(t *testing.T, jpegData []byte, orientation uint16) []byte {
	t.Helper()
	if len(jpegData) < 2 || jpegData[0] != 0xff || jpegData[1] != 0xd8 {
		t.Fatal("not a JPEG")
	}
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	_ = binary.Write(&tiff, binary.BigEndian, uint16(42))
	_ = binary.Write(&tiff, binary.BigEndian, uint32(8))
	_ = binary.Write(&tiff, binary.BigEndian, uint16(1))
	_ = binary.Write(&tiff, binary.BigEndian, uint16(0x0112))
	_ = binary.Write(&tiff, binary.BigEndian, uint16(3))
	_ = binary.Write(&tiff, binary.BigEndian, uint32(1))
	_ = binary.Write(&tiff, binary.BigEndian, orientation)
	_ = binary.Write(&tiff, binary.BigEndian, uint16(0))
	_ = binary.Write(&tiff, binary.BigEndian, uint32(0))

	payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var seg bytes.Buffer
	seg.Write([]byte{0xff, 0xe1})
	_ = binary.Write(&seg, binary.BigEndian, uint16(len(payload)+2))
	seg.Write(payload)

	var out bytes.Buffer
	out.Write(jpegData[:2])
	out.Write(seg.Bytes())
	out.Write(jpegData[2:])
	return out.Bytes()
}

func TestPrepareBackgroundImageDownscalesTranslucentAndExif(t *testing.T) {
	dir := t.TempDir()

	translucentPath := filepath.Join(dir, "corner-alpha.png")
	img := image.NewNRGBA(image.Rect(0, 0, 2800, 1400))
	for y := 0; y < 1400; y++ {
		for x := 0; x < 2800; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 220, G: 220, B: 230, A: 255})
		}
	}
	img.SetNRGBA(2799, 1399, color.NRGBA{R: 220, G: 220, B: 230, A: 0})
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(translucentPath, pngBuf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	data, ext, detected, err := prepareBackgroundImage(translucentPath)
	if err != nil {
		t.Fatal(err)
	}
	if ext != ".png" {
		t.Errorf("translucent downscaled ext = %q, want .png", ext)
	}
	if detected != themeLight {
		t.Errorf("detected = %q, want %q", detected, themeLight)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != maxBackgroundDimension || cfg.Height != maxBackgroundDimension/2 {
		t.Errorf("translucent dimensions = %dx%d, want %dx%d", cfg.Width, cfg.Height, maxBackgroundDimension, maxBackgroundDimension/2)
	}

	exifPath := filepath.Join(dir, "portrait.jpg")
	src := image.NewNRGBA(image.Rect(0, 0, 3000, 1500))
	for y := 0; y < 1500; y++ {
		for x := 0; x < 3000; x++ {
			src.SetNRGBA(x, y, color.NRGBA{R: 30, G: 40, B: 60, A: 255})
		}
	}
	var jpgBuf bytes.Buffer
	if err := jpeg.Encode(&jpgBuf, src, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exifPath, injectJPEGExifOrientation(t, jpgBuf.Bytes(), 6), 0o644); err != nil {
		t.Fatal(err)
	}
	exifData, exifExt, _, err := prepareBackgroundImage(exifPath)
	if err != nil {
		t.Fatal(err)
	}
	if exifExt != ".jpg" {
		t.Errorf("exif ext = %q, want .jpg", exifExt)
	}
	exifCfg, _, err := image.DecodeConfig(bytes.NewReader(exifData))
	if err != nil {
		t.Fatal(err)
	}
	if exifCfg.Width != maxBackgroundDimension/2 || exifCfg.Height != maxBackgroundDimension {
		t.Errorf("orientation 6 dimensions = %dx%d, want %dx%d", exifCfg.Width, exifCfg.Height, maxBackgroundDimension/2, maxBackgroundDimension)
	}
}

func TestPrepareBackgroundImageRejectsHugeDimensions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "huge.png")
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], 10000)
	binary.BigEndian.PutUint32(ihdr[4:8], 6000)
	ihdr[8] = 8
	ihdr[9] = 2

	var buf bytes.Buffer
	buf.Write([]byte("\x89PNG\r\n\x1a\n"))
	_ = binary.Write(&buf, binary.BigEndian, uint32(len(ihdr)))
	buf.WriteString("IHDR")
	buf.Write(ihdr[:])
	buf.Write([]byte{0, 0, 0, 0})
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}

	if _, _, _, err := prepareBackgroundImage(path); !errors.Is(err, errInvalidBackgroundImage) {
		t.Errorf("huge PNG error = %v, want %v", err, errInvalidBackgroundImage)
	}
}

func TestSettingsMissingBackgroundFileDegradesInMemory(t *testing.T) {
	store, dir := newTestSettings(t)
	filePath := filepath.Join(dir, settingsFileName)
	content := writeSettingsJSON(t, filePath, map[string]any{
		"theme": themeBackground,
		"background": map[string]any{
			"imageFile":     "background-0123456789abcdef.png",
			"detectedTheme": themeDark,
			"opacity":       0.3,
			"fit":           backgroundFitContain,
			"position":      backgroundPosTop,
		},
	})

	loaded, err := store.get()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Background.ImageFile != "" || loaded.Background.DetectedTheme != "" {
		t.Errorf("missing background file should normalize to empty, got %+v", loaded.Background)
	}
	if loaded.Background.Opacity != 0.3 || loaded.Background.Fit != backgroundFitContain || loaded.Background.Position != backgroundPosTop {
		t.Errorf("display fields should be preserved: %+v", loaded.Background)
	}
	assertSettingsFileUnchanged(t, filePath, content, "missing background image file")
}

func TestConcurrentBackgroundAndThemeMutations(t *testing.T) {
	store, dir := newTestSettings(t)
	captureThemeSource(t)
	sourceDir := t.TempDir()
	lightPath := filepath.Join(sourceDir, "light.png")
	darkPath := filepath.Join(sourceDir, "dark.png")
	writeSolidPNG(t, lightPath, 32, 32, color.NRGBA{R: 245, G: 245, B: 245, A: 255})
	writeSolidPNG(t, darkPath, 32, 32, color.NRGBA{R: 20, G: 20, B: 28, A: 255})

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(3)
		go func() {
			defer wg.Done()
			_, _ = store.importBackgroundImage(lightPath)
		}()
		go func() {
			defer wg.Done()
			_, _ = store.importBackgroundImage(darkPath)
		}()
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				_ = store.setTheme(themeBackground)
			} else {
				_, _ = store.clearBackgroundImage()
			}
		}(i)
	}
	wg.Wait()

	loaded, err := store.get()
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Background.ImageFile != "" {
		if _, err := os.Stat(filepath.Join(dir, loaded.Background.ImageFile)); err != nil {
			t.Fatalf("active background file %q missing on disk after concurrent mutations: %v", loaded.Background.ImageFile, err)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var bgFiles []string
	for _, entry := range entries {
		if validBackgroundFileName(entry.Name()) {
			bgFiles = append(bgFiles, entry.Name())
		}
	}
	if loaded.Background.ImageFile == "" && len(bgFiles) != 0 {
		t.Errorf("orphan background files remain after clear: %v", bgFiles)
	}
	if loaded.Background.ImageFile != "" && (len(bgFiles) != 1 || bgFiles[0] != loaded.Background.ImageFile) {
		t.Errorf("background files = %v, want [%s]", bgFiles, loaded.Background.ImageFile)
	}
}
