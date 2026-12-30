package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDetectBackgroundThemeLuminance(t *testing.T) {
	for _, tc := range []struct {
		name  string
		color color.NRGBA
		want  string
	}{
		{"white", color.NRGBA{R: 250, G: 250, B: 252, A: 255}, themeLight},
		{"pastel sky", color.NRGBA{R: 186, G: 214, B: 245, A: 255}, themeLight},
		{"black", color.NRGBA{R: 12, G: 12, B: 16, A: 255}, themeDark},
		{"deep navy", color.NRGBA{R: 24, G: 36, B: 68, A: 255}, themeDark},
		{"transparent over mid-gray", color.NRGBA{R: 0, G: 0, B: 0, A: 0}, themeLight},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireEqual(t, detectBackgroundTheme(solidNRGBAImage(32, 32, tc.color)), tc.want)
		})
	}
}

func TestPickAndClearBackgroundImageLifecycle(t *testing.T) {
	env := newTestSettingsEnv(t)
	applied := captureThemeSource(t)

	sourceDir := t.TempDir()
	lightPath := filepath.Join(sourceDir, "light.png")
	darkPath := filepath.Join(sourceDir, "dark.png")
	writeSolidPNG(t, lightPath, 64, 64, color.NRGBA{R: 245, G: 245, B: 245, A: 255})
	writeSolidPNG(t, darkPath, 64, 64, color.NRGBA{R: 18, G: 20, B: 28, A: 255})

	requireNoErr(t, env.svc.SetTheme(themeBackground))
	requireDeepEqual(t, *applied, []string{themeSystem})

	env.svc.pickBackground = func(context.Context) ([]string, error) { return []string{lightPath}, nil }
	pickedLight := must2(env.svc.PickBackgroundImage(context.Background()))(t)
	requireTrue(t, !pickedLight.Canceled && validBackgroundFileName(pickedLight.Background.ImageFile), "picked = %+v", pickedLight)
	requireEqual(t, pickedLight.Background.DetectedTheme, themeLight)
	requireDeepEqual(t, *applied, []string{themeSystem, themeLight})
	firstFile := filepath.Join(env.dir, pickedLight.Background.ImageFile)
	requireExists(t, firstFile)

	env.svc.pickBackground = func(context.Context) ([]string, error) { return []string{darkPath}, nil }
	pickedDark := must2(env.svc.PickBackgroundImage(context.Background()))(t)
	requireEqual(t, pickedDark.Background.DetectedTheme, themeDark)
	requireTrue(t, pickedDark.Background.ImageFile != pickedLight.Background.ImageFile, "reused filename %q", pickedDark.Background.ImageFile)
	requireNotExist(t, firstFile)
	requireDeepEqual(t, *applied, []string{themeSystem, themeLight, themeDark})

	cleared := must2(env.svc.ClearBackgroundImage())(t)
	requireTrue(t, cleared.ImageFile == "" && cleared.DetectedTheme == "", "cleared = %+v", cleared)
	requireNotExist(t, filepath.Join(env.dir, pickedDark.Background.ImageFile))
	requireDeepEqual(t, *applied, []string{themeSystem, themeLight, themeDark, themeSystem})

	env.svc.pickBackground = func(context.Context) ([]string, error) { return nil, nil }
	canceled := must2(env.svc.PickBackgroundImage(context.Background()))(t)
	requireTrue(t, canceled.Canceled && canceled.Background.ImageFile == "", "canceled = %+v", canceled)
}

func assertPreparedBackground(t *testing.T, sourcePath, wantExt, wantTheme string, wantW, wantH int) {
	t.Helper()
	data, ext, detected, err := prepareBackgroundImage(sourcePath)
	requireNoErr(t, err)
	requireEqual(t, ext, wantExt)
	if wantTheme != "" {
		requireEqual(t, detected, wantTheme)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	requireNoErr(t, err)
	requireTrue(t, cfg.Width == wantW && cfg.Height == wantH, "dimensions = %dx%d, want %dx%d", cfg.Width, cfg.Height, wantW, wantH)
}

func TestPrepareBackgroundImage(t *testing.T) {
	t.Run("downscalesOpaqueTranslucentAndExif", func(t *testing.T) {
		dir := t.TempDir()
		largePath := filepath.Join(dir, "large.png")
		writeSolidPNG(t, largePath, 3000, 1500, color.NRGBA{R: 20, G: 24, B: 30, A: 255})
		assertPreparedBackground(t, largePath, ".jpg", themeDark, maxBackgroundDimension, maxBackgroundDimension/2)

		translucentPath := filepath.Join(dir, "corner-alpha.png")
		img := solidNRGBAImage(2800, 1400, color.NRGBA{R: 220, G: 220, B: 230, A: 255})
		img.SetNRGBA(2799, 1399, color.NRGBA{R: 220, G: 220, B: 230, A: 0})
		var pngBuf bytes.Buffer
		requireNoErr(t, png.Encode(&pngBuf, img))
		mustWriteFile(t, translucentPath, pngBuf.Bytes())
		assertPreparedBackground(t, translucentPath, ".png", themeLight, maxBackgroundDimension, maxBackgroundDimension/2)

		exifPath := filepath.Join(dir, "portrait.jpg")
		var jpgBuf bytes.Buffer
		requireNoErr(t, jpeg.Encode(&jpgBuf, solidNRGBAImage(3000, 1500, color.NRGBA{R: 30, G: 40, B: 60, A: 255}), &jpeg.Options{Quality: 80}))
		mustWriteFile(t, exifPath, injectJPEGExifOrientation(t, jpgBuf.Bytes(), 6))
		assertPreparedBackground(t, exifPath, ".jpg", "", maxBackgroundDimension/2, maxBackgroundDimension)
	})

	t.Run("rejectsInvalidAndHugeSources", func(t *testing.T) {
		dir := t.TempDir()
		svgPath := filepath.Join(dir, "vector.svg")
		mustWriteText(t, svgPath, `<svg xmlns="http://www.w3.org/2000/svg"></svg>`)
		fakePNG := filepath.Join(dir, "fake.png")
		mustWriteText(t, fakePNG, "not a png")
		emptyPNG := filepath.Join(dir, "empty.png")
		mustWriteFile(t, emptyPNG, nil)
		realPNG := filepath.Join(dir, "real.png")
		writeSolidPNG(t, realPNG, 16, 16, color.NRGBA{R: 240, G: 240, B: 240, A: 255})
		symlinkPNG := filepath.Join(dir, "link.png")
		mustSymlink(t, realPNG, symlinkPNG)

		hugePath := filepath.Join(dir, "huge.png")
		var ihdr [13]byte
		binary.BigEndian.PutUint32(ihdr[0:4], 10000)
		binary.BigEndian.PutUint32(ihdr[4:8], 6000)
		ihdr[8], ihdr[9] = 8, 2
		var buf bytes.Buffer
		buf.Write([]byte("\x89PNG\r\n\x1a\n"))
		requireNoErr(t, binary.Write(&buf, binary.BigEndian, uint32(len(ihdr))))
		buf.WriteString("IHDR")
		buf.Write(ihdr[:])
		buf.Write([]byte{0, 0, 0, 0})
		mustWriteFile(t, hugePath, buf.Bytes())

		for _, candidate := range []string{"relative.png", svgPath, fakePNG, emptyPNG, symlinkPNG, hugePath} {
			_, _, _, err := prepareBackgroundImage(candidate)
			requireErrIs(t, err, errInvalidBackgroundImage)
		}
	})
}

func TestSetBackgroundValidationAndFaultTolerance(t *testing.T) {
	env := newTestSettingsEnv(t)
	requireNoErr(t, env.svc.SetBackground(0.35, backgroundFitContain, backgroundPosTopRight))
	bg := env.mustGet().Background
	requireTrue(t, bg.Opacity == 0.35 && bg.Fit == backgroundFitContain && bg.Position == backgroundPosTopRight, "bg = %+v", bg)

	requireNoErr(t, env.svc.SetBackground(2.5, backgroundFitRepeat, backgroundPosBottomLeft))
	requireEqual(t, env.mustGet().Background.Opacity, maxBackgroundOpacity)

	requireErrIs(t, env.svc.SetBackground(math.NaN(), backgroundFitCover, backgroundPosCenter), errInvalidBackgroundOpacity)
	requireErrIs(t, env.svc.SetBackground(0.2, "stretch", backgroundPosCenter), errInvalidBackgroundFit)
	requireErrIs(t, env.svc.SetBackground(0.2, backgroundFitCover, "diagonal"), errInvalidBackgroundPosition)

	content := env.writeJSON(map[string]any{
		"theme": themeDark,
		"background": map[string]any{
			"imageFile": "../escape.png", "detectedTheme": "light",
			"opacity": "bad", "fit": 123, "position": true,
		},
	})
	loaded := env.mustGet()
	requireEqual(t, loaded.Theme, themeDark)
	requireEqual(t, loaded.Background, defaultBackgroundSettings())
	env.assertUnchanged(content, "corrupt background fields")

	missingContent := env.writeJSON(map[string]any{
		"theme": themeBackground,
		"background": map[string]any{
			"imageFile": "background-0123456789abcdef.png", "detectedTheme": themeDark,
			"opacity": 0.3, "fit": backgroundFitContain, "position": backgroundPosTop,
		},
	})
	degraded := env.mustGet()
	requireTrue(t, degraded.Background.ImageFile == "" && degraded.Background.DetectedTheme == "", "bg = %+v", degraded.Background)
	requireTrue(t, degraded.Background.Opacity == 0.3 && degraded.Background.Fit == backgroundFitContain && degraded.Background.Position == backgroundPosTop, "bg = %+v", degraded.Background)
	env.assertUnchanged(missingContent, "missing background image file")
}

func TestImageProtocolServesActiveBackgroundAndBlocksInvalid(t *testing.T) {
	env := newTestSettingsEnv(t)
	pngPath := filepath.Join(t.TempDir(), "bg.png")
	writeSolidPNG(t, pngPath, 32, 32, color.NRGBA{R: 120, G: 130, B: 140, A: 255})
	env.svc.pickBackground = func(context.Context) ([]string, error) { return []string{pngPath}, nil }
	activeName := must2(env.svc.PickBackgroundImage(context.Background()))(t).Background.ImageFile
	handler := newImageHandler(&workspaceState{}, env.store)

	doReq := func(method, target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
		return rec
	}

	okRes := doReq(http.MethodGet, "nicole-image://localhost/app/background/"+activeName)
	requireEqual(t, okRes.Code, http.StatusOK)
	requireEqual(t, okRes.Header().Get("Content-Type"), "image/png")
	requireEqual(t, okRes.Header().Get("X-Content-Type-Options"), "nosniff")

	staleName := "background-0123456789abcdef.png"
	if staleName == activeName {
		staleName = "background-fedcba9876543210.png"
	}
	mustWriteText(t, filepath.Join(env.dir, staleName), "stale")

	for _, target := range []string{
		"nicole-image://localhost/app/background/" + staleName,
		"nicole-image://localhost/app/background/../settings.json",
		"nicole-image://localhost/app/background/settings.json",
		"nicole-image://elsewhere/app/background/" + activeName,
	} {
		requireEqual(t, doReq(http.MethodGet, target).Code, http.StatusNotFound)
	}
	requireEqual(t, doReq(http.MethodPost, "nicole-image://localhost/app/background/"+activeName).Code, http.StatusMethodNotAllowed)

	mustRemove(t, filepath.Join(env.dir, activeName))
	outside := filepath.Join(t.TempDir(), "outside.png")
	writeSolidPNG(t, outside, 16, 16, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
	if err := os.Symlink(outside, filepath.Join(env.dir, activeName)); err == nil {
		requireEqual(t, doReq(http.MethodGet, "nicole-image://localhost/app/background/"+activeName).Code, http.StatusNotFound)
	}

	_, ok := env.readJSONMap()["background"]
	requireTrue(t, ok, "settings.json missing background field")
}

func TestConcurrentBackgroundAndThemeMutations(t *testing.T) {
	env := newTestSettingsEnv(t)
	captureThemeSource(t)
	sourceDir := t.TempDir()
	lightPath := filepath.Join(sourceDir, "light.png")
	darkPath := filepath.Join(sourceDir, "dark.png")
	writeSolidPNG(t, lightPath, 32, 32, color.NRGBA{R: 245, G: 245, B: 245, A: 255})
	writeSolidPNG(t, darkPath, 32, 32, color.NRGBA{R: 20, G: 20, B: 28, A: 255})

	runConcurrent(18, func(n int) {
		switch n % 3 {
		case 0:
			_, _ = env.store.importBackgroundImage(lightPath)
		case 1:
			_, _ = env.store.importBackgroundImage(darkPath)
		case 2:
			if (n/3)%2 == 0 {
				_ = env.store.setTheme(themeBackground)
			} else {
				_, _ = env.store.clearBackgroundImage()
			}
		}
	})

	loaded := env.mustGet()
	if loaded.Background.ImageFile != "" {
		requireExists(t, filepath.Join(env.dir, loaded.Background.ImageFile))
	}
	var bgFiles []string
	for _, entry := range must2(os.ReadDir(env.dir))(t) {
		if validBackgroundFileName(entry.Name()) {
			bgFiles = append(bgFiles, entry.Name())
		}
	}
	if loaded.Background.ImageFile == "" {
		requireEqual(t, len(bgFiles), 0)
	} else {
		requireDeepEqual(t, bgFiles, []string{loaded.Background.ImageFile})
	}
}
