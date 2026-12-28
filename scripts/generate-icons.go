//go:build ignore

package main

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
)

func readPNG(path string) (*image.NRGBA, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	source, err := png.Decode(file)
	if err != nil {
		return nil, err
	}
	bounds := source.Bounds()
	if bounds.Dx() != bounds.Dy() {
		return nil, fmt.Errorf("%s must be square", path)
	}
	result := image.NewNRGBA(image.Rect(0, 0, bounds.Dx(), bounds.Dy()))
	draw.Draw(result, result.Bounds(), source, bounds.Min, draw.Src)
	return result, nil
}

func clamp01(value float64) float64 {
	if value < 0 {
		return 0
	}
	if value > 1 {
		return 1
	}
	return value
}

func clamp255(value float64) uint8 {
	if value <= 0 {
		return 0
	}
	if value >= 255 {
		return 255
	}
	return uint8(math.Round(value))
}

func smoothstep(edge0, edge1, x float64) float64 {
	t := clamp01((x - edge0) / (edge1 - edge0))
	return t * t * (3 - 2*t)
}

func sinc(x float64) float64 {
	if math.Abs(x) < 1e-8 {
		return 1
	}
	px := math.Pi * x
	return math.Sin(px) / px
}

func lanczos3(x float64) float64 {
	ax := math.Abs(x)
	if ax >= 3 {
		return 0
	}
	return sinc(ax) * sinc(ax/3)
}

func cropAndResizeLanczos3(source *image.NRGBA, centerX, centerY, span float64, size int) *image.NRGBA {
	sourceWidth, sourceHeight := source.Bounds().Dx(), source.Bounds().Dy()
	x0 := centerX - span/2
	y0 := centerY - span/2
	scale := span / float64(size)
	filterScale := math.Max(1, scale)
	support := 3 * filterScale

	yStart := max(0, int(math.Floor(y0-support)))
	yEnd := min(sourceHeight-1, int(math.Ceil(y0+span+support)))
	rowCount := yEnd - yStart + 1
	intermediate := make([][4]float64, rowCount*size)

	for x := range size {
		ucx := x0 + (float64(x)+0.5)*scale - 0.5
		left := int(math.Floor(ucx - support))
		right := int(math.Ceil(ucx + support))
		weights := make([]float64, right-left+1)
		weightSum := 0.0
		for sx := left; sx <= right; sx++ {
			w := lanczos3((float64(sx) - ucx) / filterScale)
			weights[sx-left] = w
			weightSum += w
		}
		if weightSum == 0 {
			weightSum = 1
		}
		for sy := yStart; sy <= yEnd; sy++ {
			var pr, pg, pb, pa float64
			for sx := left; sx <= right; sx++ {
				w := weights[sx-left] / weightSum
				clampedX := min(sourceWidth-1, max(0, sx))
				pixel := source.NRGBAAt(clampedX, sy)
				alpha := float64(pixel.A) / 255
				pr += float64(pixel.R) * alpha * w
				pg += float64(pixel.G) * alpha * w
				pb += float64(pixel.B) * alpha * w
				pa += alpha * w
			}
			intermediate[(sy-yStart)*size+x] = [4]float64{pr, pg, pb, pa}
		}
	}

	result := image.NewNRGBA(image.Rect(0, 0, size, size))
	for y := range size {
		ucy := y0 + (float64(y)+0.5)*scale - 0.5
		top := int(math.Floor(ucy - support))
		bottom := int(math.Ceil(ucy + support))
		weights := make([]float64, bottom-top+1)
		weightSum := 0.0
		for sy := top; sy <= bottom; sy++ {
			w := lanczos3((float64(sy) - ucy) / filterScale)
			weights[sy-top] = w
			weightSum += w
		}
		if weightSum == 0 {
			weightSum = 1
		}
		for x := range size {
			var pr, pg, pb, pa float64
			for sy := top; sy <= bottom; sy++ {
				w := weights[sy-top] / weightSum
				clampedY := min(yEnd, max(yStart, sy))
				sample := intermediate[(clampedY-yStart)*size+x]
				pr += sample[0] * w
				pg += sample[1] * w
				pb += sample[2] * w
				pa += sample[3] * w
			}
			alpha := clamp01(pa)
			if alpha <= 1e-5 {
				continue
			}
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(pr / alpha),
				G: clamp255(pg / alpha),
				B: clamp255(pb / alpha),
				A: clamp255(alpha * 255),
			})
		}
	}
	return result
}

func cleanTileInterior(source *image.NRGBA, centerX, centerY, halfExtent float64, background color.NRGBA, isDark bool) *image.NRGBA {
	width, height := source.Bounds().Dx(), source.Bounds().Dy()
	result := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			dx := math.Abs(float64(x)-centerX) / halfExtent
			dy := math.Abs(float64(y)-centerY) / halfExtent
			distance := math.Pow(dx, 4.6) + math.Pow(dy, 4.6)
			pixel := source.NRGBAAt(x, y)
			blend := smoothstep(0.76, 0.90, distance)
			red := float64(pixel.R)*(1-blend) + float64(background.R)*blend
			green := float64(pixel.G)*(1-blend) + float64(background.G)*blend
			blue := float64(pixel.B)*(1-blend) + float64(background.B)*blend
			if isDark && distance > 0.72 && red > 32 && blue > 74 {
				bevelMix := smoothstep(0.72, 0.85, distance)
				red = red*(1-bevelMix) + float64(background.R)*bevelMix
				green = green*(1-bevelMix) + float64(background.G)*bevelMix
				blue = blue*(1-bevelMix) + float64(background.B)*bevelMix
			}
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(red),
				G: clamp255(green),
				B: clamp255(blue),
				A: 255,
			})
		}
	}
	return result
}

func smoothTileTailHook(source *image.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	result := image.NewNRGBA(bounds)
	draw.Draw(result, bounds, source, bounds.Min, draw.Src)
	for y := 994; y <= 1040; y++ {
		yEnvelope := smoothstep(996, 1004, float64(y)) * (1 - smoothstep(1030, 1039, float64(y)))
		for x := 326; x <= 390; x++ {
			xEnvelope := smoothstep(328, 338, float64(x)) * (1 - smoothstep(376, 388, float64(x)))
			yCut := 1007.8 + math.Max(0, float64(382-x))*0.07
			xMask := 1 - smoothstep(356, 382, float64(x))
			yMask := smoothstep(yCut-1.0, yCut+2.8, float64(y))
			leftTipFade := 1 - smoothstep(349, 360, float64(x))
			erase := clamp01(math.Max(xMask*yMask, leftTipFade)) * xEnvelope * yEnvelope
			if erase <= 0.001 {
				continue
			}
			leftPixel := source.NRGBAAt(322, y)
			bottomPixel := source.NRGBAAt(x, 1041)
			topLeftPixel := source.NRGBAAt(322, 993)
			tx := clamp01(float64(x-322) / float64(392-322))
			ty := clamp01(float64(y-993) / float64(1041-993))
			wLeft := (1 - tx) * 0.55
			wBottom := ty * 0.55
			wTopLeft := (1 - ty) * (1 - tx) * 0.35
			weightSum := wLeft + wBottom + wTopLeft
			bgR := (float64(leftPixel.R)*wLeft + float64(bottomPixel.R)*wBottom + float64(topLeftPixel.R)*wTopLeft) / weightSum
			bgG := (float64(leftPixel.G)*wLeft + float64(bottomPixel.G)*wBottom + float64(topLeftPixel.G)*wTopLeft) / weightSum
			bgB := (float64(leftPixel.B)*wLeft + float64(bottomPixel.B)*wBottom + float64(topLeftPixel.B)*wTopLeft) / weightSum
			pixel := source.NRGBAAt(x, y)
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(float64(pixel.R)*(1-erase) + bgR*erase),
				G: clamp255(float64(pixel.G)*(1-erase) + bgG*erase),
				B: clamp255(float64(pixel.B)*(1-erase) + bgB*erase),
				A: pixel.A,
			})
		}
	}
	return result
}

func softenEllipticalArc(source *image.NRGBA, centerX, centerY, radiusX, radiusY, blendMax float64) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(bounds)
	draw.Draw(result, bounds, source, bounds.Min, draw.Src)
	const blurRadius = 7
	const sigma = 3.5
	xMin := max(0, int(math.Floor(centerX-radiusX)))
	xMax := min(width-1, int(math.Ceil(centerX+radiusX)))
	yMin := max(0, int(math.Floor(centerY-radiusY)))
	yMax := min(height-1, int(math.Ceil(centerY+radiusY)))
	for y := yMin; y <= yMax; y++ {
		for x := xMin; x <= xMax; x++ {
			pixel := source.NRGBAAt(x, y)
			if pixel.A == 0 {
				continue
			}
			dx := (float64(x) - centerX) / radiusX
			dy := (float64(y) - centerY) / radiusY
			dist2 := dx*dx + dy*dy
			if dist2 >= 1 {
				continue
			}
			mix := (1 - smoothstep(0.25, 1, dist2)) * blendMax
			var sr, sg, sb, sw float64
			for ky := -blurRadius; ky <= blurRadius; ky++ {
				py := min(height-1, max(0, y+ky))
				for kx := -blurRadius; kx <= blurRadius; kx++ {
					px := min(width-1, max(0, x+kx))
					sample := source.NRGBAAt(px, py)
					sampleAlpha := float64(sample.A) / 255
					if sampleAlpha <= 0.001 {
						continue
					}
					weight := math.Exp(-float64(kx*kx+ky*ky)/(2*sigma*sigma)) * sampleAlpha
					sr += float64(sample.R) * weight
					sg += float64(sample.G) * weight
					sb += float64(sample.B) * weight
					sw += weight
				}
			}
			if sw <= 1e-6 {
				continue
			}
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(float64(pixel.R)*(1-mix) + (sr/sw)*mix),
				G: clamp255(float64(pixel.G)*(1-mix) + (sg/sw)*mix),
				B: clamp255(float64(pixel.B)*(1-mix) + (sb/sw)*mix),
				A: pixel.A,
			})
		}
	}
	return result
}

func applyLightIconTone(source *image.NRGBA, strength float64) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			if pixel.A == 0 {
				continue
			}
			r, g, b := float64(pixel.R)/255, float64(pixel.G)/255, float64(pixel.B)/255
			warmth := (r - b) * 255
			warmMask := smoothstep(-6, 22, warmth)
			if warmMask <= 0.001 {
				result.SetNRGBA(x, y, pixel)
				continue
			}
			luma := 0.2126*r + 0.7152*g + 0.0722*b
			midBand := smoothstep(0.38, 0.62, luma) * (1 - 0.82*smoothstep(0.76, 0.90, luma))
			k := strength * warmMask * midBand
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(clamp01(r*(1-0.02*k)) * 255),
				G: clamp255(clamp01(g*(1-0.14*k)) * 255),
				B: clamp255(clamp01(b*(1-0.38*k)) * 255),
				A: pixel.A,
			})
		}
	}
	return result
}

func recolorDarkBackground(source *image.NRGBA, topColor, bottomColor color.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(bounds)
	const baseR, baseG, baseB = 26.0, 17.0, 69.0
	for y := range height {
		ty := clamp01((float64(y) - 65) / 1120)
		targetR := float64(topColor.R)*(1-ty) + float64(bottomColor.R)*ty
		targetG := float64(topColor.G)*(1-ty) + float64(bottomColor.G)*ty
		targetB := float64(topColor.B)*(1-ty) + float64(bottomColor.B)*ty
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			subject := smoothstep(45, 155, (float64(pixel.R)-baseR)+0.7*(float64(pixel.G)-baseG))
			bgWeight := 1 - subject
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(float64(pixel.R) + (targetR-baseR)*bgWeight),
				G: clamp255(float64(pixel.G) + (targetG-baseG)*bgWeight),
				B: clamp255(float64(pixel.B) + (targetB-baseB)*bgWeight),
				A: 255,
			})
		}
	}
	return result
}

func recolorLightBackground(source *image.NRGBA, topColor, bottomColor color.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(bounds)
	const baseR, baseG, baseB = 216.0, 217.0, 228.0
	for y := range height {
		ty := clamp01((float64(y) - 65) / 1120)
		targetR := float64(topColor.R)*(1-ty) + float64(bottomColor.R)*ty
		targetG := float64(topColor.G)*(1-ty) + float64(bottomColor.G)*ty
		targetB := float64(topColor.B)*(1-ty) + float64(bottomColor.B)*ty
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			warmth := float64(pixel.R) - float64(pixel.B)
			subject := math.Max(smoothstep(4, 34, warmth), smoothstep(238, 248, float64(pixel.R)))
			bgWeight := 1 - subject
			r := float64(pixel.R) + (targetR-baseR)*bgWeight
			g := float64(pixel.G) + (targetG-baseG)*bgWeight
			b := float64(pixel.B) + (targetB-baseB)*bgWeight
			haloBand := smoothstep(-6, 8, warmth) * (1 - smoothstep(18, 34, warmth)) * (1 - smoothstep(235, 246, float64(pixel.R)))
			if haloBand > 0.001 {
				pull := haloBand * 0.45
				r = r*(1-pull) + targetR*pull
				g = g*(1-pull) + targetG*pull
				b = b*(1-pull) + targetB*pull
			}
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(r),
				G: clamp255(g),
				B: clamp255(b),
				A: 255,
			})
		}
	}
	return result
}

func squircleContains(px, py, center, half float64) bool {
	dx := math.Abs(px-center) / half
	dy := math.Abs(py-center) / half
	if dx > 1 || dy > 1 {
		return false
	}
	return math.Pow(dx, 5)+math.Pow(dy, 5) <= 1
}

func renderSquircleIcon(interior *image.NRGBA, sourceCenterX, sourceCenterY, sourceSpan float64, size int, bodyRatio float64) *image.NRGBA {
	bodySize := float64(size) * bodyRatio
	fullSourceSpan := sourceSpan / bodyRatio
	resampled := cropAndResizeLanczos3(interior, sourceCenterX, sourceCenterY, fullSourceSpan, size)

	result := image.NewNRGBA(image.Rect(0, 0, size, size))
	center := float64(size) / 2
	half := bodySize / 2
	const supersample = 8

	for y := range size {
		for x := range size {
			covered := 0
			for sy := range supersample {
				py := float64(y) + (float64(sy)+0.5)/supersample
				for sx := range supersample {
					px := float64(x) + (float64(sx)+0.5)/supersample
					if squircleContains(px, py, center, half) {
						covered++
					}
				}
			}
			if covered == 0 {
				continue
			}
			coverage := float64(covered) / (supersample * supersample)
			pixel := resampled.NRGBAAt(x, y)
			result.SetNRGBA(x, y, color.NRGBA{
				R: pixel.R,
				G: pixel.G,
				B: pixel.B,
				A: clamp255(coverage * 255),
			})
		}
	}
	return result
}

func segmentDistance(px, py, ax, ay, bx, by float64) float64 {
	pax, pay := px-ax, py-ay
	bax, bay := bx-ax, by-ay
	h := clamp01((pax*bax + pay*bay) / (bax*bax + bay*bay))
	return math.Hypot(pax-bax*h, pay-bay*h)
}

func renderDevBadgeLayer(size int, bodyRatio, safeCornerInset float64) *image.NRGBA {
	result := image.NewNRGBA(image.Rect(0, 0, size, size))
	bodySize := float64(size) * bodyRatio
	scale := bodySize / 1024
	tileInset := (1 - bodyRatio) / 2 * float64(size)

	x1 := float64(size) - tileInset - safeCornerInset*scale
	y1 := float64(size) - tileInset - safeCornerInset*scale
	x0 := x1 - 260*scale
	y0 := y1 - 98*scale
	pillRadius := (y1 - y0) / 2
	cy := (y0 + y1) / 2
	glyphCenterX := (x0 + x1) / 2

	devLetterDistance := func(px, py float64) float64 {
		ux := (px - glyphCenterX) / scale
		uy := (py - cy) / scale
		top, bot, mid := -24.0, 24.0, 0.0
		d := 1e9
		d = math.Min(d, segmentDistance(ux, uy, -82, top, -82, bot))
		d = math.Min(d, segmentDistance(ux, uy, -82, top, -64, top))
		d = math.Min(d, segmentDistance(ux, uy, -82, bot, -64, bot))
		if ux >= -64 {
			d = math.Min(d, math.Abs(math.Hypot(ux+64, uy)-24))
		}
		d = math.Min(d, segmentDistance(ux, uy, -16, top, -16, bot))
		d = math.Min(d, segmentDistance(ux, uy, -16, top, 18, top))
		d = math.Min(d, segmentDistance(ux, uy, -16, mid, 12, mid))
		d = math.Min(d, segmentDistance(ux, uy, -16, bot, 18, bot))
		d = math.Min(d, segmentDistance(ux, uy, 40, top, 62, bot))
		d = math.Min(d, segmentDistance(ux, uy, 84, top, 62, bot))
		return (d - 5.2) * scale
	}

	pad := int(math.Ceil(14 * scale))
	yMin := max(0, int(math.Floor(y0))-pad)
	yMax := min(size-1, int(math.Ceil(y1))+pad)
	xMin := max(0, int(math.Floor(x0))-pad)
	xMax := min(size-1, int(math.Ceil(x1))+pad)

	for y := yMin; y <= yMax; y++ {
		for x := xMin; x <= xMax; x++ {
			px := float64(x) + 0.5
			py := float64(y) + 0.5
			cx := math.Max(x0+pillRadius, math.Min(x1-pillRadius, px))
			dist := math.Hypot(px-cx, py-cy) - pillRadius
			if dist > 8*scale {
				continue
			}
			aa := math.Max(0.65, 0.75*scale)
			cov := 1 - smoothstep(-aa, aa, dist)
			border := smoothstep(-4.5*scale, -3.0*scale, dist) * (1 - smoothstep(-aa, aa, dist))
			shadow := smoothstep(8*scale, 0, dist) * 0.28
			if cov > 0 {
				tY := clamp01((py - y0) / (y1 - y0))
				pr := 250*(1-tY) + 234*tY
				pg := 184*(1-tY) + 150*tY
				pb := 88*(1-tY) + 64*tY
				if border > 0 {
					pr = pr*(1-border) + 24*border
					pg = pg*(1-border) + 16*border
					pb = pb*(1-border) + 64*border
				}
				lCov := 1 - smoothstep(-aa, aa, devLetterDistance(px, py))
				if lCov > 0 {
					pr = pr*(1-lCov) + 22*lCov
					pg = pg*(1-lCov) + 14*lCov
					pb = pb*(1-lCov) + 58*lCov
				}
				outAlpha := cov + shadow*(1-cov)
				result.SetNRGBA(x, y, color.NRGBA{
					R: clamp255((pr * cov) / outAlpha),
					G: clamp255((pg * cov) / outAlpha),
					B: clamp255((pb * cov) / outAlpha),
					A: clamp255(outAlpha * 255),
				})
			} else if shadow > 0.004 {
				result.SetNRGBA(x, y, color.NRGBA{A: clamp255(shadow * 255)})
			}
		}
	}
	return result
}

func compositeOverOpaqueTile(base, overlay *image.NRGBA) *image.NRGBA {
	bounds := base.Bounds()
	result := image.NewNRGBA(bounds)
	draw.Draw(result, bounds, base, bounds.Min, draw.Src)
	for y := range bounds.Dy() {
		for x := range bounds.Dx() {
			basePixel := base.NRGBAAt(x, y)
			overlayPixel := overlay.NRGBAAt(x, y)
			if overlayPixel.A == 0 || basePixel.A < 240 {
				continue
			}
			oa := float64(overlayPixel.A) / 255
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(float64(basePixel.R)*(1-oa) + float64(overlayPixel.R)*oa),
				G: clamp255(float64(basePixel.G)*(1-oa) + float64(overlayPixel.G)*oa),
				B: clamp255(float64(basePixel.B)*(1-oa) + float64(overlayPixel.B)*oa),
				A: basePixel.A,
			})
		}
	}
	return result
}

func cleanBrandMark(source *image.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			if pixel.A <= 24 {
				continue
			}
			alphaNorm := clamp01((float64(pixel.A) - 24) / (251 - 24))
			alpha := alphaNorm * smoothstep(24, 38, float64(pixel.A))
			r, g, b := float64(pixel.R), float64(pixel.G), float64(pixel.B)

			veilWeight := smoothstep(258, 278, float64(x)) *
				(1 - smoothstep(336, 364, float64(x))) *
				smoothstep(588, 610, float64(y)) *
				(1 - smoothstep(690, 712, float64(y)))
			if veilWeight > 0.001 {
				fade := 1 - smoothstep(606, 658, float64(y))
				alpha *= (1 - veilWeight) + veilWeight*(fade*0.72)
				chroma := r - b
				if chroma < 130 {
					k := veilWeight * clamp01((130-chroma)/130) * 0.80
					r = math.Min(255, r*0.98+14*k)
					g = math.Min(255, g*(1-0.14*k))
					b = b * (1 - 0.52*k)
				}
			}

			if alpha < 0.004 {
				continue
			}
			if alpha > 0.992 && veilWeight < 0.05 {
				alpha = 1
			}
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(r),
				G: clamp255(g),
				B: clamp255(b),
				A: clamp255(alpha * 255),
			})
		}
	}
	return result
}

func smoothBrandMarkTailHook(source *image.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	result := image.NewNRGBA(bounds)
	draw.Draw(result, bounds, source, bounds.Min, draw.Src)
	for y := 1120; y <= 1156; y++ {
		for x := 255; x <= 312; x++ {
			yCut := 1127.2 + math.Max(0, float64(305-x))*0.10
			xMask := 1 - smoothstep(284, 308, float64(x))
			yMask := smoothstep(yCut-1.2, yCut+3.0, float64(y))
			leftFade := 1 - smoothstep(270, 284, float64(x))
			erase := clamp01(math.Max(xMask*yMask, leftFade))
			if erase <= 0.001 {
				continue
			}
			pixel := result.NRGBAAt(x, y)
			pixel.A = clamp255(float64(pixel.A) * (1 - erase))
			result.SetNRGBA(x, y, pixel)
		}
	}
	return result
}

func reframeBrandMark(source *image.NRGBA, size int, padRatio float64) *image.NRGBA {
	width, height := source.Bounds().Dx(), source.Bounds().Dy()
	x0, y0, x1, y1 := width, height, -1, -1
	for y := range height {
		for x := range width {
			if source.NRGBAAt(x, y).A >= 16 {
				x0 = min(x0, x)
				x1 = max(x1, x)
				y0 = min(y0, y)
				y1 = max(y1, y)
			}
		}
	}
	span := math.Max(float64(x1-x0+1), float64(y1-y0+1))
	centerX := float64(x0+x1)/2 + span*0.035
	centerY := float64(y0+y1) / 2
	window := span / (1 - 2*padRatio)
	return cropAndResizeLanczos3(source, centerX, centerY, window, size)
}

func applyBrandMarkPaperTone(source *image.NRGBA, strength float64) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			if pixel.A == 0 {
				continue
			}
			r, g, b := float64(pixel.R)/255, float64(pixel.G)/255, float64(pixel.B)/255
			luma := 0.2126*r + 0.7152*g + 0.0722*b
			hiBand := smoothstep(0.54, 0.84, luma)
			coreProtect := 1 - 0.65*smoothstep(0.90, 0.99, luma)
			k := strength * hiBand * coreProtect
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(clamp01(r*(1-0.03*k)) * 255),
				G: clamp255(clamp01(g*(1-0.16*k)) * 255),
				B: clamp255(clamp01(b*(1-0.42*k)) * 255),
				A: pixel.A,
			})
		}
	}
	return result
}

func applyLiquidGlassForegroundTone(source *image.NRGBA) *image.NRGBA {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	result := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			pixel := source.NRGBAAt(x, y)
			if pixel.A == 0 {
				continue
			}
			r, g, b := float64(pixel.R)/255, float64(pixel.G)/255, float64(pixel.B)/255
			luma := 0.2126*r + 0.7152*g + 0.0722*b
			mid := smoothstep(0.25, 0.55, luma) * (1 - 0.85*smoothstep(0.84, 0.96, luma))
			r = clamp01(r + 0.07*mid)
			g = clamp01(g + 0.01*mid)
			b = clamp01(b * (1 - 0.26*mid))
			core := smoothstep(0.86, 0.97, luma)
			r = clamp01(r + 0.04*core)
			g = clamp01(g + 0.04*core)
			b = clamp01(b + 0.05*core)
			result.SetNRGBA(x, y, color.NRGBA{
				R: clamp255(r * 255),
				G: clamp255(g * 255),
				B: clamp255(b * 255),
				A: pixel.A,
			})
		}
	}
	return result
}

func makeWarmAura1024() *image.NRGBA {
	result := image.NewNRGBA(image.Rect(0, 0, 1024, 1024))
	for y := range 1024 {
		for x := range 1024 {
			dCore := math.Hypot((float64(x)-665)/245, (float64(y)-420)/235)
			dMantle := math.Hypot((float64(x)-545)/295, (float64(y)-445)/255)
			alpha := clamp01(math.Exp(-dCore*dCore*2.5)*0.34 + math.Exp(-dMantle*dMantle*3.0)*0.14)
			if alpha < 0.004 {
				continue
			}
			result.SetNRGBA(x, y, color.NRGBA{R: 255, G: 182, B: 84, A: clamp255(alpha * 255)})
		}
	}
	return result
}

func makeCoreRadiance1024(foreground *image.NRGBA, scale float64) *image.NRGBA {
	var sumX, sumY, sumW float64
	for y := 260; y < 580; y++ {
		for x := 580; x < 900; x++ {
			pixel := foreground.NRGBAAt(x, y)
			if pixel.A < 220 {
				continue
			}
			sum := float64(pixel.R) + float64(pixel.G) + float64(pixel.B)
			if sum > 715 {
				w := sum - 715
				sumX += float64(x) * w
				sumY += float64(y) * w
				sumW += w
			}
		}
	}
	if sumW == 0 {
		return image.NewNRGBA(image.Rect(0, 0, 1024, 1024))
	}
	centerX := 512 + ((sumX/sumW)-512)*scale
	centerY := 512 + ((sumY/sumW)-512)*scale
	result := image.NewNRGBA(image.Rect(0, 0, 1024, 1024))
	for y := range 1024 {
		for x := range 1024 {
			d := math.Hypot((float64(x)-centerX)/86, (float64(y)-centerY)/86)
			alpha := math.Exp(-d*d*2.7) * 0.62
			if alpha < 0.004 {
				continue
			}
			result.SetNRGBA(x, y, color.NRGBA{R: 255, G: 250, B: 224, A: clamp255(alpha * 255)})
		}
	}
	return result
}

func formatSRGB(c color.NRGBA) string {
	return fmt.Sprintf("srgb:%.5f,%.5f,%.5f,1.00000", float64(c.R)/255, float64(c.G)/255, float64(c.B)/255)
}

func encodePNGBytes(source image.Image) ([]byte, error) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, source); err != nil {
		return nil, err
	}
	return encoded.Bytes(), nil
}

func writeFileIfChanged(path string, content []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if current, err := os.ReadFile(path); err == nil && bytes.Equal(current, content) {
		return nil
	}
	return os.WriteFile(path, content, 0o644)
}

func writePNG(path string, source image.Image) error {
	encoded, err := encodePNGBytes(source)
	if err != nil {
		return err
	}
	return writeFileIfChanged(path, encoded)
}

func pruneUnexpectedFiles(dir string, allowed []string) error {
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !slices.Contains(allowed, entry.Name()) {
			if err := os.RemoveAll(filepath.Join(dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func writeIconComposerBundle(
	bundleDir string,
	defaultTop, defaultBottom, darkTop, darkBottom color.NRGBA,
	aura, seelie, coreGlow, devBadge *image.NRGBA,
) error {
	assetsDir := filepath.Join(bundleDir, "Assets")
	expectedAssets := []string{"aura.png", "seelie.png", "core-glow.png"}
	if err := writePNG(filepath.Join(assetsDir, "aura.png"), aura); err != nil {
		return err
	}
	if err := writePNG(filepath.Join(assetsDir, "seelie.png"), seelie); err != nil {
		return err
	}
	if err := writePNG(filepath.Join(assetsDir, "core-glow.png"), coreGlow); err != nil {
		return err
	}

	devGroup := ""
	if devBadge != nil {
		expectedAssets = append(expectedAssets, "dev-badge.png")
		if err := writePNG(filepath.Join(assetsDir, "dev-badge.png"), devBadge); err != nil {
			return err
		}
		devGroup = `,
    {
      "layers": [
        {
          "image-name": "dev-badge.png",
          "name": "Dev Badge",
          "position": { "scale": 1.0, "translation-in-points": [0, 0] }
        }
      ],
      "glass": false,
      "specular": false
    }`
	}

	if err := pruneUnexpectedFiles(assetsDir, expectedAssets); err != nil {
		return err
	}
	if err := pruneUnexpectedFiles(bundleDir, []string{"Assets", "icon.json"}); err != nil {
		return err
	}

	iconJSON := fmt.Sprintf(`{
  "fill-specializations": [
    {
      "value": {
        "linear-gradient": [%q, %q]
      }
    },
    {
      "appearance": "dark",
      "value": {
        "linear-gradient": [%q, %q]
      }
    }
  ],
  "groups": [
    {
      "layers": [
        {
          "image-name": "aura.png",
          "name": "Warm Aura",
          "position": { "scale": 1.0, "translation-in-points": [0, 0] }
        }
      ],
      "glass": false,
      "specular": false
    },
    {
      "layers": [
        {
          "image-name": "seelie.png",
          "name": "Seelie",
          "position": { "scale": 0.835, "translation-in-points": [0, 0] }
        }
      ],
      "shadow": { "kind": "neutral", "opacity": 0.24 },
      "specular": true
    },
    {
      "layers": [
        {
          "image-name": "core-glow.png",
          "name": "Core Radiance",
          "position": { "scale": 1.0, "translation-in-points": [0, 0] }
        }
      ],
      "glass": false,
      "specular": false
    }%s
  ],
  "supported-platforms": { "squares": ["macOS"] }
}
`, formatSRGB(defaultTop), formatSRGB(defaultBottom), formatSRGB(darkTop), formatSRGB(darkBottom), devGroup)

	return writeFileIfChanged(filepath.Join(bundleDir, "icon.json"), []byte(iconJSON))
}

func generate() error {
	dark, err := readPNG("assets/icons/icon-dark.png")
	if err != nil {
		return err
	}
	light, err := readPNG("assets/icons/icon-light.png")
	if err != nil {
		return err
	}
	if dark.Bounds() != light.Bounds() || dark.Bounds().Dx() < 1024 {
		return fmt.Errorf("icon sources must have matching dimensions of at least 1024 pixels")
	}
	mark, err := readPNG("assets/icons/brand-mark.png")
	if err != nil {
		return err
	}
	if mark.Bounds().Dx() < 256 || mark.NRGBAAt(0, 0).A != 0 {
		return fmt.Errorf("brand mark must be at least 256 pixels with a transparent background")
	}

	d1Top := color.NRGBA{R: 39, G: 28, B: 92, A: 255}
	d1Bottom := color.NRGBA{R: 17, G: 11, B: 46, A: 255}
	d1DarkTop := color.NRGBA{R: 28, G: 20, B: 68, A: 255}
	d1DarkBottom := color.NRGBA{R: 11, G: 7, B: 32, A: 255}
	l1Top := color.NRGBA{R: 240, G: 242, B: 250, A: 255}
	l1Bottom := color.NRGBA{R: 212, G: 216, B: 234, A: 255}

	darkClean := cleanTileInterior(dark, 625, 620, 560, color.NRGBA{R: 26, G: 17, B: 69, A: 255}, true)
	lightClean := cleanTileInterior(light, 626, 616.5, 560, color.NRGBA{R: 216, G: 217, B: 228, A: 255}, false)

	darkTuned := recolorDarkBackground(softenEllipticalArc(smoothTileTailHook(darkClean), 808, 438, 24, 68, 0.50), d1Top, d1Bottom)
	lightTuned := recolorLightBackground(applyLightIconTone(softenEllipticalArc(smoothTileTailHook(lightClean), 808, 438, 24, 68, 0.50), 0.56), l1Top, l1Bottom)

	markCleaned := softenEllipticalArc(smoothBrandMarkTailHook(cleanBrandMark(mark)), 826, 456, 30, 76, 0.45)
	markFinal := applyBrandMarkPaperTone(reframeBrandMark(markCleaned, 256, 0.085), 0.56)

	lgSeelie := applyLiquidGlassForegroundTone(reframeBrandMark(markCleaned, 1024, 0.085))
	lgAura := makeWarmAura1024()
	lgCoreRadiance := makeCoreRadiance1024(lgSeelie, 0.835)
	lgDevBadge := renderDevBadgeLayer(1024, 1.0, 96)

	if err := writeIconComposerBundle(
		"assets/icons/AppIcon.icon",
		d1Top, d1Bottom, d1DarkTop, d1DarkBottom,
		lgAura, lgSeelie, lgCoreRadiance, nil,
	); err != nil {
		return err
	}
	fmt.Println("assets/icons/AppIcon.icon")

	if err := writeIconComposerBundle(
		"assets/icons/AppIcon-dev.icon",
		d1Top, d1Bottom, d1DarkTop, d1DarkBottom,
		lgAura, lgSeelie, lgCoreRadiance, lgDevBadge,
	); err != nil {
		return err
	}
	fmt.Println("assets/icons/AppIcon-dev.icon")

	const crossBodyRatio = 928.0 / 1024.0
	const faviconBodyRatio = 246.0 / 256.0

	crossIcon := renderSquircleIcon(darkTuned, 625, 620, 1120, 1024, crossBodyRatio)
	crossDevIcon := compositeOverOpaqueTile(crossIcon, renderDevBadgeLayer(1024, crossBodyRatio, 52))
	faviconDark := renderSquircleIcon(darkTuned, 625, 620, 1120, 256, faviconBodyRatio)
	faviconLight := renderSquircleIcon(lightTuned, 626, 616.5, 1120, 256, faviconBodyRatio)

	for _, output := range []struct {
		path   string
		source *image.NRGBA
	}{
		{"resources/icon.png", crossIcon},
		{"resources/icon-dev.png", crossDevIcon},
		{"src/assets/icon-dark.png", faviconDark},
		{"src/assets/icon-light.png", faviconLight},
		{"src/assets/brand-mark.png", markFinal},
	} {
		if err := writePNG(output.path, output.source); err != nil {
			return err
		}
		fmt.Println(output.path)
	}
	return nil
}

func main() {
	if err := generate(); err != nil {
		log.Fatal(err)
	}
}
