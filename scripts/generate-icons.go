//go:build ignore

package main

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
func writeIfChanged(path string, content []byte) {
	check(os.MkdirAll(filepath.Dir(path), 0o755))
	if cur, err := os.ReadFile(path); err != nil || !bytes.Equal(cur, content) {
		check(os.WriteFile(path, content, 0o644))
	}
}
func newImage(w, h int) *image.NRGBA { return image.NewNRGBA(image.Rect(0, 0, w, h)) }
func rgb(r, g, b uint8) color.NRGBA  { return color.NRGBA{R: r, G: g, B: b, A: 255} }
func clampInt(v, lo, hi int) int     { return min(hi, max(lo, v)) }
func clamp01(v float64) float64      { return min(1, max(0, v)) }
func clamp255(v float64) uint8       { return uint8(math.Round(min(255, max(0, v)))) }
func lerp(a, b, t float64) float64   { return a*(1-t) + b*t }
func luma(r, g, b float64) float64   { return 0.2126*r + 0.7152*g + 0.0722*b }
func rgba(r, g, b float64, a uint8) color.NRGBA {
	return color.NRGBA{R: clamp255(r), G: clamp255(g), B: clamp255(b), A: a}
}
func lerpRGB(r0, g0, b0, r1, g1, b1, t float64) (float64, float64, float64) {
	return lerp(r0, r1, t), lerp(g0, g1, t), lerp(b0, b1, t)
}
func smoothstep(e0, e1, x float64) float64 {
	t := clamp01((x - e0) / (e1 - e0))
	return t * t * (3 - 2*t)
}
func cornerWedge(x, y, x0, x1, xl0, xl1, yBase, xRef, slope, dy0, dy1 float64) float64 {
	yCut := yBase + math.Max(0, xRef-x)*slope
	return clamp01(math.Max((1-smoothstep(x0, x1, x))*smoothstep(yCut-dy0, yCut+dy1, y), 1-smoothstep(xl0, xl1, x)))
}
func mapPixels(w, h int, fn func(x, y int) (color.NRGBA, bool)) *image.NRGBA {
	dst := newImage(w, h)
	for y := range h {
		for x := range w {
			if c, ok := fn(x, y); ok {
				dst.SetNRGBA(x, y, c)
			}
		}
	}
	return dst
}
func readPNG(path string) *image.NRGBA {
	raw, err := os.ReadFile(path)
	check(err)
	src, err := png.Decode(bytes.NewReader(raw))
	check(err)
	b := src.Bounds()
	if b.Dx() != b.Dy() {
		log.Fatalf("%s must be square", path)
	}
	return mapPixels(b.Dx(), b.Dy(), func(x, y int) (color.NRGBA, bool) {
		return color.NRGBAModel.Convert(src.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA), true
	})
}
func cropAndResizeLanczos3(source *image.NRGBA, centerX, centerY, span float64, size int) *image.NRGBA {
	sw, sh := source.Bounds().Dx(), source.Bounds().Dy()
	x0, y0, scale := centerX-span/2, centerY-span/2, span/float64(size)
	filterScale := math.Max(1, scale)
	support := 3 * filterScale
	weightsAt := func(uc float64) (int, int, []float64) {
		lo, hi := int(math.Floor(uc-support)), int(math.Ceil(uc+support))
		ws, sum := make([]float64, hi-lo+1), 0.0
		for s := lo; s <= hi; s++ {
			if ax := math.Abs((float64(s) - uc) / filterScale); ax < 1e-8 {
				ws[s-lo], sum = 1, sum+1
			} else if ax < 3 {
				w := (math.Sin(math.Pi*ax) / (math.Pi * ax)) * (math.Sin(math.Pi*ax/3) / (math.Pi * ax / 3))
				ws[s-lo], sum = w, sum+w
			}
		}
		for i := range ws {
			ws[i] /= sum
		}
		return lo, hi, ws
	}
	yStart, yEnd := max(0, int(math.Floor(y0-support))), min(sh-1, int(math.Ceil(y0+span+support)))
	inter := make([][4]float64, (yEnd-yStart+1)*size)
	for x := range size {
		left, right, weights := weightsAt(x0 + (float64(x)+0.5)*scale - 0.5)
		for sy := yStart; sy <= yEnd; sy++ {
			var pr, pg, pb, pa float64
			for sx := left; sx <= right; sx++ {
				w, p := weights[sx-left], source.NRGBAAt(clampInt(sx, 0, sw-1), sy)
				a := float64(p.A) / 255
				pr, pg, pb, pa = pr+float64(p.R)*a*w, pg+float64(p.G)*a*w, pb+float64(p.B)*a*w, pa+a*w
			}
			inter[(sy-yStart)*size+x] = [4]float64{pr, pg, pb, pa}
		}
	}
	return mapPixels(size, size, func(x, y int) (color.NRGBA, bool) {
		top, bottom, weights := weightsAt(y0 + (float64(y)+0.5)*scale - 0.5)
		var pr, pg, pb, pa float64
		for sy := top; sy <= bottom; sy++ {
			w, s := weights[sy-top], inter[(clampInt(sy, yStart, yEnd)-yStart)*size+x]
			pr, pg, pb, pa = pr+s[0]*w, pg+s[1]*w, pb+s[2]*w, pa+s[3]*w
		}
		if alpha := clamp01(pa); alpha > 1e-5 {
			return rgba(pr/alpha, pg/alpha, pb/alpha, clamp255(alpha*255)), true
		}
		return color.NRGBA{}, false
	})
}
func cleanAndSmoothTile(source *image.NRGBA, centerX, centerY, halfExtent float64, bg color.NRGBA, isDark bool) *image.NRGBA {
	bgR, bgG, bgB := float64(bg.R), float64(bg.G), float64(bg.B)
	cleaned := mapPixels(source.Bounds().Dx(), source.Bounds().Dy(), func(x, y int) (color.NRGBA, bool) {
		dist := math.Pow(math.Abs(float64(x)-centerX)/halfExtent, 4.6) + math.Pow(math.Abs(float64(y)-centerY)/halfExtent, 4.6)
		p := source.NRGBAAt(x, y)
		r, g, b := lerpRGB(float64(p.R), float64(p.G), float64(p.B), bgR, bgG, bgB, smoothstep(0.76, 0.90, dist))
		if isDark && dist > 0.72 && r > 32 && b > 74 {
			r, g, b = lerpRGB(r, g, b, bgR, bgG, bgB, smoothstep(0.72, 0.85, dist))
		}
		return rgba(r, g, b, 255), true
	})
	for y := 994; y <= 1040; y++ {
		yEnv := smoothstep(996, 1004, float64(y)) * (1 - smoothstep(1030, 1039, float64(y)))
		for x := 326; x <= 390; x++ {
			xEnv := smoothstep(328, 338, float64(x)) * (1 - smoothstep(376, 388, float64(x)))
			if erase := cornerWedge(float64(x), float64(y), 356, 382, 349, 360, 1007.8, 382, 0.07, 1.0, 2.8) * xEnv * yEnv; erase > 0.001 {
				lp, bp, tlp, p := cleaned.NRGBAAt(322, y), cleaned.NRGBAAt(x, 1041), cleaned.NRGBAAt(322, 993), cleaned.NRGBAAt(x, y)
				tx, ty := clamp01(float64(x-322)/70), clamp01(float64(y-993)/48)
				wL, wB, wTL := (1-tx)*0.55, ty*0.55, (1-ty)*(1-tx)*0.35
				wSum := wL + wB + wTL
				r, g, b := lerpRGB(float64(p.R), float64(p.G), float64(p.B), (float64(lp.R)*wL+float64(bp.R)*wB+float64(tlp.R)*wTL)/wSum, (float64(lp.G)*wL+float64(bp.G)*wB+float64(tlp.G)*wTL)/wSum, (float64(lp.B)*wL+float64(bp.B)*wB+float64(tlp.B)*wTL)/wSum, erase)
				cleaned.SetNRGBA(x, y, rgba(r, g, b, p.A))
			}
		}
	}
	return cleaned
}
func softenEllipticalArc(source *image.NRGBA, centerX, centerY, radiusX, radiusY, blendMax float64) *image.NRGBA {
	w, h := source.Bounds().Dx(), source.Bounds().Dy()
	dst := newImage(w, h)
	copy(dst.Pix, source.Pix)
	for y := max(0, int(math.Floor(centerY-radiusY))); y <= min(h-1, int(math.Ceil(centerY+radiusY))); y++ {
		for x := max(0, int(math.Floor(centerX-radiusX))); x <= min(w-1, int(math.Ceil(centerX+radiusX))); x++ {
			p := source.NRGBAAt(x, y)
			dx, dy := (float64(x)-centerX)/radiusX, (float64(y)-centerY)/radiusY
			if dist2 := dx*dx + dy*dy; p.A != 0 && dist2 < 1 {
				var sr, sg, sb, sw float64
				for ky := -7; ky <= 7; ky++ {
					py := clampInt(y+ky, 0, h-1)
					for kx := -7; kx <= 7; kx++ {
						if s := source.NRGBAAt(clampInt(x+kx, 0, w-1), py); float64(s.A)/255 > 0.001 {
							wt := math.Exp(-float64(kx*kx+ky*ky)/(2*3.5*3.5)) * (float64(s.A) / 255)
							sr, sg, sb, sw = sr+float64(s.R)*wt, sg+float64(s.G)*wt, sb+float64(s.B)*wt, sw+wt
						}
					}
				}
				r, g, b := lerpRGB(float64(p.R), float64(p.G), float64(p.B), sr/sw, sg/sw, sb/sw, (1-smoothstep(0.25, 1, dist2))*blendMax)
				dst.SetNRGBA(x, y, rgba(r, g, b, p.A))
			}
		}
	}
	return dst
}
func tonePixels(source *image.NRGBA, fn func(r, g, b float64) (float64, float64, float64, bool)) *image.NRGBA {
	return mapPixels(source.Bounds().Dx(), source.Bounds().Dy(), func(x, y int) (color.NRGBA, bool) {
		p := source.NRGBAAt(x, y)
		if p.A == 0 {
			return color.NRGBA{}, false
		}
		if r, g, b, ok := fn(float64(p.R)/255, float64(p.G)/255, float64(p.B)/255); ok {
			return rgba(clamp01(r)*255, clamp01(g)*255, clamp01(b)*255, p.A), true
		}
		return p, true
	})
}
func recolorBackground(source *image.NRGBA, top, bot color.NRGBA, isDark bool) *image.NRGBA {
	w, h := source.Bounds().Dx(), source.Bounds().Dy()
	dst := newImage(w, h)
	baseR, baseG, baseB := 216.0, 217.0, 228.0
	if isDark {
		baseR, baseG, baseB = 26.0, 17.0, 69.0
	}
	for y := range h {
		ty := clamp01((float64(y) - 65) / 1120)
		tR, tG, tB := float64(top.R)*(1-ty)+float64(bot.R)*ty, float64(top.G)*(1-ty)+float64(bot.G)*ty, float64(top.B)*(1-ty)+float64(bot.B)*ty
		for x := range w {
			p := source.NRGBAAt(x, y)
			warmth := float64(p.R) - float64(p.B)
			bgW := 1 - math.Max(smoothstep(4, 34, warmth), smoothstep(238, 248, float64(p.R)))
			if isDark {
				bgW = 1 - smoothstep(45, 155, (float64(p.R)-baseR)+0.7*(float64(p.G)-baseG))
			}
			r, g, b := float64(p.R)+(tR-baseR)*bgW, float64(p.G)+(tG-baseG)*bgW, float64(p.B)+(tB-baseB)*bgW
			if !isDark {
				if halo := smoothstep(-6, 8, warmth) * (1 - smoothstep(18, 34, warmth)) * (1 - smoothstep(235, 246, float64(p.R))); halo > 0.001 {
					pull := halo * 0.45
					r, g, b = r*(1-pull)+tR*pull, g*(1-pull)+tG*pull, b*(1-pull)+tB*pull
				}
			}
			dst.SetNRGBA(x, y, rgba(r, g, b, 255))
		}
	}
	return dst
}
func renderSquircleIcon(interior *image.NRGBA, sourceCenterX, sourceCenterY, sourceSpan float64, size int, bodyRatio float64) *image.NRGBA {
	resampled := cropAndResizeLanczos3(interior, sourceCenterX, sourceCenterY, sourceSpan/bodyRatio, size)
	center, half := float64(size)/2, float64(size)*bodyRatio/2
	return mapPixels(size, size, func(x, y int) (color.NRGBA, bool) {
		covered := 0
		for sy := range 8 {
			dy5 := math.Pow(math.Abs(float64(y)+(float64(sy)+0.5)/8-center)/half, 5)
			for sx := range 8 {
				if dy5 <= 1 && math.Pow(math.Abs(float64(x)+(float64(sx)+0.5)/8-center)/half, 5)+dy5 <= 1 {
					covered++
				}
			}
		}
		p := resampled.NRGBAAt(x, y)
		return color.NRGBA{R: p.R, G: p.G, B: p.B, A: clamp255(float64(covered) / 64 * 255)}, covered > 0
	})
}
func renderDevBadgeLayer(size int, bodyRatio, safeCornerInset float64) *image.NRGBA {
	dst, scale := newImage(size, size), float64(size)*bodyRatio/1024
	inset := (1-bodyRatio)/2*float64(size) + safeCornerInset*scale
	x1, y1 := float64(size)-inset, float64(size)-inset
	x0, y0 := x1-260*scale, y1-98*scale
	pillR, cy, gx := (y1-y0)/2, (y0+y1)/2, (x0+x1)/2
	strokes := [][4]float64{{-82, -24, -82, 24}, {-82, -24, -64, -24}, {-82, 24, -64, 24}, {-16, -24, -16, 24}, {-16, -24, 18, -24}, {-16, 0, 12, 0}, {-16, 24, 18, 24}, {40, -24, 62, 24}, {84, -24, 62, 24}}
	pad, aa := int(math.Ceil(14*scale)), math.Max(0.65, 0.75*scale)
	for y := max(0, int(math.Floor(y0))-pad); y <= min(size-1, int(math.Ceil(y1))+pad); y++ {
		for x := max(0, int(math.Floor(x0))-pad); x <= min(size-1, int(math.Ceil(x1))+pad); x++ {
			px, py := float64(x)+0.5, float64(y)+0.5
			dist := math.Hypot(px-math.Max(x0+pillR, math.Min(x1-pillR, px)), py-cy) - pillR
			if dist > 8*scale {
				continue
			}
			cov, shadow := 1-smoothstep(-aa, aa, dist), smoothstep(8*scale, 0, dist)*0.28
			if cov > 0 {
				pr, pg, pb := lerpRGB(250, 184, 88, 234, 150, 64, clamp01((py-y0)/(y1-y0)))
				if border := smoothstep(-4.5*scale, -3.0*scale, dist) * cov; border > 0 {
					pr, pg, pb = lerpRGB(pr, pg, pb, 24, 16, 64, border)
				}
				ux, uy, d := (px-gx)/scale, (py-cy)/scale, 1e9
				for _, s := range strokes {
					pax, pay, bax, bay := ux-s[0], uy-s[1], s[2]-s[0], s[3]-s[1]
					h := clamp01((pax*bax + pay*bay) / (bax*bax + bay*bay))
					d = math.Min(d, math.Hypot(pax-bax*h, pay-bay*h))
				}
				if ux >= -64 {
					d = math.Min(d, math.Abs(math.Hypot(ux+64, uy)-24))
				}
				if lCov := 1 - smoothstep(-aa, aa, (d-5.2)*scale); lCov > 0 {
					pr, pg, pb = lerpRGB(pr, pg, pb, 22, 14, 58, lCov)
				}
				outA := cov + shadow*(1-cov)
				dst.SetNRGBA(x, y, rgba((pr*cov)/outA, (pg*cov)/outA, (pb*cov)/outA, clamp255(outA*255)))
			} else if shadow > 0.004 {
				dst.SetNRGBA(x, y, color.NRGBA{A: clamp255(shadow * 255)})
			}
		}
	}
	return dst
}
func writePNG(path string, source image.Image) {
	var encoded bytes.Buffer
	check(png.Encode(&encoded, source))
	writeIfChanged(path, encoded.Bytes())
}
func pruneDir(dir string, allowed ...string) {
	entries, err := os.ReadDir(dir)
	check(err)
	for _, e := range entries {
		if !slices.Contains(allowed, e.Name()) {
			check(os.RemoveAll(filepath.Join(dir, e.Name())))
		}
	}
}
func main() {
	dark, light, mark := readPNG("assets/icons/icon-dark.png"), readPNG("assets/icons/icon-light.png"), readPNG("assets/icons/brand-mark.png")
	if dark.Bounds() != light.Bounds() || dark.Bounds().Dx() < 1024 || mark.Bounds().Dx() < 256 || mark.NRGBAAt(0, 0).A != 0 {
		log.Fatal("invalid icon or brand-mark source dimensions or transparency")
	}
	d1Top, d1Bot, d1DarkTop, d1DarkBot, l1Top, l1Bot := rgb(39, 28, 92), rgb(17, 11, 46), rgb(28, 20, 68), rgb(11, 7, 32), rgb(240, 242, 250), rgb(212, 216, 234)
	darkTuned := recolorBackground(softenEllipticalArc(cleanAndSmoothTile(dark, 625, 620, 560, rgb(26, 17, 69), true), 808, 438, 24, 68, 0.50), d1Top, d1Bot, true)
	lightArc := softenEllipticalArc(cleanAndSmoothTile(light, 626, 616.5, 560, rgb(216, 217, 228), false), 808, 438, 24, 68, 0.50)
	lightTuned := recolorBackground(tonePixels(lightArc, func(r, g, b float64) (float64, float64, float64, bool) {
		if warmMask := smoothstep(-6, 22, (r-b)*255); warmMask > 0.001 {
			lum := luma(r, g, b)
			k := 0.56 * warmMask * smoothstep(0.38, 0.62, lum) * (1 - 0.82*smoothstep(0.76, 0.90, lum))
			return r * (1 - 0.02*k), g * (1 - 0.14*k), b * (1 - 0.38*k), true
		}
		return 0, 0, 0, false
	}), l1Top, l1Bot, false)
	markCleaned := softenEllipticalArc(mapPixels(mark.Bounds().Dx(), mark.Bounds().Dy(), func(x, y int) (color.NRGBA, bool) {
		p := mark.NRGBAAt(x, y)
		if p.A <= 24 {
			return color.NRGBA{}, false
		}
		alpha := clamp01((float64(p.A)-24)/(251-24)) * smoothstep(24, 38, float64(p.A))
		r, g, b := float64(p.R), float64(p.G), float64(p.B)
		veil := smoothstep(258, 278, float64(x)) * (1 - smoothstep(336, 364, float64(x))) * smoothstep(588, 610, float64(y)) * (1 - smoothstep(690, 712, float64(y)))
		if veil > 0.001 {
			alpha *= (1 - veil) + veil*((1-smoothstep(606, 658, float64(y)))*0.72)
			if chroma := r - b; chroma < 130 {
				k := veil * clamp01((130-chroma)/130) * 0.80
				r, g, b = math.Min(255, r*0.98+14*k), math.Min(255, g*(1-0.14*k)), b*(1-0.52*k)
			}
		}
		if alpha < 0.004 {
			return color.NRGBA{}, false
		}
		if alpha > 0.992 && veil < 0.05 {
			alpha = 1
		}
		a := clamp255(alpha * 255)
		if x >= 255 && x <= 312 && y >= 1120 && y <= 1156 {
			if erase := cornerWedge(float64(x), float64(y), 284, 308, 270, 284, 1127.2, 305, 0.10, 1.2, 3.0); erase > 0.001 {
				a = clamp255(float64(a) * (1 - erase))
			}
		}
		return rgba(r, g, b, a), true
	}), 826, 456, 30, 76, 0.45)
	mw, mh := markCleaned.Bounds().Dx(), markCleaned.Bounds().Dy()
	mx0, my0, mx1, my1 := mw, mh, -1, -1
	for y := range mh {
		for x := range mw {
			if markCleaned.NRGBAAt(x, y).A >= 16 {
				mx0, mx1, my0, my1 = min(mx0, x), max(mx1, x), min(my0, y), max(my1, y)
			}
		}
	}
	mSpan := math.Max(float64(mx1-mx0+1), float64(my1-my0+1))
	reframe := func(sz int) *image.NRGBA {
		return cropAndResizeLanczos3(markCleaned, float64(mx0+mx1)/2+mSpan*0.035, float64(my0+my1)/2, mSpan/(1-2*0.085), sz)
	}
	markFinal := tonePixels(reframe(256), func(r, g, b float64) (float64, float64, float64, bool) {
		lum := luma(r, g, b)
		k := 0.56 * smoothstep(0.54, 0.84, lum) * (1 - 0.65*smoothstep(0.90, 0.99, lum))
		return r * (1 - 0.03*k), g * (1 - 0.16*k), b * (1 - 0.42*k), true
	})
	lgSeelie := tonePixels(reframe(1024), func(r, g, b float64) (float64, float64, float64, bool) {
		lum := luma(r, g, b)
		mid, core := smoothstep(0.25, 0.55, lum)*(1-0.85*smoothstep(0.84, 0.96, lum)), smoothstep(0.86, 0.97, lum)
		return clamp01(r+0.07*mid) + 0.04*core, clamp01(g+0.01*mid) + 0.04*core, clamp01(b*(1-0.26*mid)) + 0.05*core, true
	})
	glow := func(r, g, b uint8, fn func(x, y float64) float64) *image.NRGBA {
		return mapPixels(1024, 1024, func(x, y int) (color.NRGBA, bool) {
			a := fn(float64(x), float64(y))
			return color.NRGBA{R: r, G: g, B: b, A: clamp255(a * 255)}, a >= 0.004
		})
	}
	lgAura := glow(255, 182, 84, func(x, y float64) float64 {
		d1, d2 := math.Hypot((x-665)/245, (y-420)/235), math.Hypot((x-545)/295, (y-445)/255)
		return clamp01(math.Exp(-d1*d1*2.5)*0.34 + math.Exp(-d2*d2*3.0)*0.14)
	})
	var sumX, sumY, sumW float64
	for y := 260; y < 580; y++ {
		for x := 580; x < 900; x++ {
			if p := lgSeelie.NRGBAAt(x, y); p.A >= 220 && float64(p.R)+float64(p.G)+float64(p.B) > 715 {
				w := float64(p.R) + float64(p.G) + float64(p.B) - 715
				sumX, sumY, sumW = sumX+float64(x)*w, sumY+float64(y)*w, sumW+w
			}
		}
	}
	cx, cy := 512+((sumX/sumW)-512)*0.835, 512+((sumY/sumW)-512)*0.835
	lgCore := glow(255, 250, 224, func(x, y float64) float64 {
		d := math.Hypot((x-cx)/86, (y-cy)/86)
		return math.Exp(-d*d*2.7) * 0.62
	})
	srgb := func(c color.NRGBA) string {
		return fmt.Sprintf("srgb:%.5f,%.5f,%.5f,1.00000", float64(c.R)/255, float64(c.G)/255, float64(c.B)/255)
	}
	writeBundle := func(bundleDir string, devBadge *image.NRGBA) {
		assetsDir, flat := filepath.Join(bundleDir, "Assets"), "\"glass\": false,\n      \"specular\": false"
		var expected, groups []string
		addLayer := func(file, name, scale, tail string, img *image.NRGBA) {
			expected = append(expected, file)
			writePNG(filepath.Join(assetsDir, file), img)
			groups = append(groups, fmt.Sprintf("    {\n      \"layers\": [\n        {\n          \"image-name\": %q,\n          \"name\": %q,\n          \"position\": { \"scale\": %s, \"translation-in-points\": [0, 0] }\n        }\n      ],\n      %s\n    }", file, name, scale, tail))
		}
		addLayer("aura.png", "Warm Aura", "1.0", flat, lgAura)
		addLayer("seelie.png", "Seelie", "0.835", "\"shadow\": { \"kind\": \"neutral\", \"opacity\": 0.24 },\n      \"specular\": true", lgSeelie)
		addLayer("core-glow.png", "Core Radiance", "1.0", flat, lgCore)
		if devBadge != nil {
			addLayer("dev-badge.png", "Dev Badge", "1.0", flat, devBadge)
		}
		pruneDir(assetsDir, expected...)
		pruneDir(bundleDir, "Assets", "icon.json")
		writeIfChanged(filepath.Join(bundleDir, "icon.json"), []byte(fmt.Sprintf("{\n  \"fill-specializations\": [\n    {\n      \"value\": {\n        \"linear-gradient\": [%q, %q]\n      }\n    },\n    {\n      \"appearance\": \"dark\",\n      \"value\": {\n        \"linear-gradient\": [%q, %q]\n      }\n    }\n  ],\n  \"groups\": [\n%s\n  ],\n  \"supported-platforms\": { \"squares\": [\"macOS\"] }\n}\n", srgb(d1Top), srgb(d1Bot), srgb(d1DarkTop), srgb(d1DarkBot), strings.Join(groups, ",\n"))))
		fmt.Println(bundleDir)
	}
	writeBundle("assets/icons/AppIcon.icon", nil)
	writeBundle("assets/icons/AppIcon-dev.icon", renderDevBadgeLayer(1024, 1.0, 96))
	const crossRatio, favRatio = 928.0 / 1024.0, 246.0 / 256.0
	crossIcon, crossBadge := renderSquircleIcon(darkTuned, 625, 620, 1120, 1024, crossRatio), renderDevBadgeLayer(1024, crossRatio, 52)
	crossDev := mapPixels(1024, 1024, func(x, y int) (color.NRGBA, bool) {
		bp, op := crossIcon.NRGBAAt(x, y), crossBadge.NRGBAAt(x, y)
		if op.A > 0 && bp.A >= 240 {
			r, g, b := lerpRGB(float64(bp.R), float64(bp.G), float64(bp.B), float64(op.R), float64(op.G), float64(op.B), float64(op.A)/255)
			return rgba(r, g, b, bp.A), true
		}
		return bp, bp.A > 0
	})
	emitPNG := func(p string, img image.Image) { writePNG(p, img); fmt.Println(p) }
	emitPNG("resources/icon.png", crossIcon)
	emitPNG("resources/icon-dev.png", crossDev)
	emitPNG("src/assets/icon-dark.png", renderSquircleIcon(darkTuned, 625, 620, 1120, 256, favRatio))
	emitPNG("src/assets/icon-light.png", renderSquircleIcon(lightTuned, 626, 616.5, 1120, 256, favRatio))
	emitPNG("src/assets/brand-mark.png", markFinal)
}
