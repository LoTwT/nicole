package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func scanUnusedFixture(t *testing.T, assetNames []string, files map[string]string, overrides map[string]string) (UnusedImagesReport, string) {
	t.Helper()
	ws, root, gen := newTestWorkspace(t, files)
	if len(assetNames) > 0 {
		writeTestAssets(t, root, assetNames...)
	}
	return must2(NewAssets(ws).ScanUnusedImages(gen, overrides))(t), root
}

func TestScanUnusedImagesLinkFormsUnicodeAndOverrides(t *testing.T) {
	t.Run("encodedEscapedEntityAndSrcsetLinks", func(t *testing.T) {
		files := []string{
			"used.png", "space name.jpg", "photo@2x.png", "shot (1).png",
			"截图 1.png", "a&b.png", "srcset-a.png", "srcset-b.png",
			"unsaved-only.png", "orphan.webp",
		}
		md := strings.Join([]string{
			"![a](assets/used.png)", "![b](assets/space%20name.jpg)",
			"![retina](assets/photo%402x.png)", "![parens](assets/shot%20%281%29.png)",
			"![partial-cjk](assets/截图%201.png)", `<img src="assets/a&amp;b.png">`,
			`<img srcset="assets/srcset-a.png 1x,assets/srcset-b.png 2x">`,
		}, "\n")
		rep, _ := scanUnusedFixture(t, files, map[string]string{"post.md": md}, map[string]string{"draft.md": "![](assets/unsaved-only.png)"})
		requireTrue(t, rep.BlockedReason == "" && rep.TotalAssets == len(files) && rep.ScannedMarkdown == 2, "rep = %+v", rep)
		requireTrue(t, len(rep.Unused) == 1 && rep.Unused[0].Path == "assets/orphan.webp", "Unused = %+v", rep.Unused)
	})

	t.Run("literalPercentHexAcrossEscapesAndHTML", func(t *testing.T) {
		files := []string{
			"foo%20raw.png", "foo%20pct25.png", "foo%20backslash.png",
			"foo%20dec-entity.png", "foo%20hex-entity.png", "foo%20named-entity.png",
			"foo%20mixed space.png", "foo%20(1).png", "foo bar-html.png", "foo%20orphan.png",
		}
		md := strings.Join([]string{
			"![](assets/foo%20raw.png)", "![](assets/foo%2520pct25.png)",
			`![](assets/foo\%20backslash.png)`, "![](assets/foo&#37;20dec-entity.png)",
			"![](assets/foo&#x25;20hex-entity.png)", "![](assets/foo&percnt;20named-entity.png)",
			`![](assets/foo\%20mixed%20space.png)`, `![](assets/foo%20\(1\).png)`,
			`<img src="assets/foo&percnt;20bar-html.png">`,
		}, "\n")
		rep, _ := scanUnusedFixture(t, files, map[string]string{"percent.md": md}, nil)
		requireTrue(t, rep.BlockedReason == "" && len(rep.Unused) == 1 && rep.Unused[0].Path == "assets/foo%20orphan.png", "rep = %+v", rep)
	})

	t.Run("nfcAndNfdFilenamesPreserveDiskNames", func(t *testing.T) {
		assetNames := []string{
			"cafe\u0301-raw-nfc.png", "cafe\u0301-pct-nfc.png", "\u304b\u3099-kana.png",
			"\u1100\u1161\u11a8-hangul.png", "caf\u00e9-raw-nfd.png", "caf\u00e9-pct-nfd.png",
			"\uac01-pct-jamo.png", "nfd-orphan-cafe\u0301.png",
		}
		md := strings.Join([]string{
			"![](assets/caf\u00e9-raw-nfc.png)", "![](assets/caf%C3%A9-pct-nfc.png)",
			"![](assets/\u304c-kana.png)", "![](assets/\uac01-hangul.png)",
			"![](assets/cafe\u0301-raw-nfd.png)", "![](assets/cafe%CC%81-pct-nfd.png)",
			"![](assets/%E1%84%80%E1%85%A1%E1%86%A8-pct-jamo.png)",
		}, "\n")
		rep, root := scanUnusedFixture(t, assetNames, map[string]string{"unicode.md": md}, nil)
		var diskOrphanName string
		for _, entry := range mustReadDir(t, filepath.Join(root, assetsFolder)) {
			if strings.HasPrefix(entry.Name(), "nfd-orphan-") {
				diskOrphanName = entry.Name()
				break
			}
		}
		requireTrue(t, diskOrphanName != "" && rep.BlockedReason == "" && len(rep.Unused) == 1, "rep = %+v", rep)
		requireTrue(t, rep.Unused[0].Name == diskOrphanName && rep.Unused[0].Path == "assets/"+diskOrphanName, "Unused[0] = %+v", rep.Unused[0])

		matcher := newAssetReferenceMatcher([]UnusedImageEntry{
			{Path: "assets/cafe\u0301.png", Name: "cafe\u0301.png"},
			{Path: "assets/caf\u00e9-2.png", Name: "caf\u00e9-2.png"},
			{Path: "assets/\u1100\u1161\u11a8.png", Name: "\u1100\u1161\u11a8.png"},
		})
		hits := matcher.findReferenced("![](assets/caf\u00e9.png) ![](assets/cafe%CC%81-2.png) ![](assets/\uac01.png)")
		seen := map[int]bool{}
		for _, idx := range hits {
			seen[idx] = true
		}
		requireEqual(t, len(seen), 3)
	})

	t.Run("unionsSavedDiskAndUnsavedOverrides", func(t *testing.T) {
		rep, _ := scanUnusedFixture(
			t,
			[]string{"saved-only.png", "draft-only.png", "single-coexist.png", "orphan.png"},
			map[string]string{"note.md": "![](assets/saved-only.png)\n"},
			map[string]string{"note.md": "![](assets/draft-only.png)\n", "single:1:note.md": "![](assets/single-coexist.png)\n"},
		)
		requireTrue(t, rep.BlockedReason == "" && rep.ScannedMarkdown == 1 && len(rep.Unused) == 1 && rep.Unused[0].Path == "assets/orphan.png", "rep = %+v", rep)
	})
}

func TestScanUnusedImagesSnippetsAndLimitsFailClosed(t *testing.T) {
	t.Run("validSnippetsProtectReferencedImages", func(t *testing.T) {
		rep, _ := scanUnusedFixture(t, []string{"from-snippet.png", "from-upper.png", "orphan.png"}, map[string]string{
			"post.md":                    "# Post\n",
			".nicole/snippets/daily.md":  "![](assets/from-snippet.png)\n",
			".nicole/snippets/WEEKLY.MD": "![](assets/from-upper.png)\n",
			".nicole/snippets/notes.txt": string([]byte{0xff, 0xfe}),
		}, nil)
		requireTrue(t, rep.BlockedReason == "" && rep.ScannedMarkdown == 3 && len(rep.Unused) == 1 && rep.Unused[0].Path == "assets/orphan.png", "rep = %+v", rep)
	})

	for _, tc := range []struct {
		name  string
		setup func(t *testing.T, root string)
	}{
		{"dotNicoleIsFile", func(t *testing.T, root string) { mustWriteText(t, filepath.Join(root, ".nicole"), "file") }},
		{"dotNicoleIsSymlink", func(t *testing.T, root string) { mustSymlink(t, t.TempDir(), filepath.Join(root, ".nicole")) }},
		{"snippetsDirIsSymlink", func(t *testing.T, root string) {
			mustSymlink(t, t.TempDir(), filepath.Join(root, ".nicole", "snippets"))
		}},
		{"snippetMDIsSymlink", func(t *testing.T, root string) {
			target := filepath.Join(root, "real.md")
			mustWriteText(t, target, "![](assets/orphan.png)")
			mustSymlink(t, target, filepath.Join(root, ".nicole", "snippets", "link.md"))
		}},
		{"snippetMDIsDirectory", func(t *testing.T, root string) {
			mustMkdirAll(t, filepath.Join(root, ".nicole", "snippets", "dir.md"))
		}},
		{"snippetMDInvalidUTF8", func(t *testing.T, root string) {
			mustWriteFile(t, filepath.Join(root, ".nicole", "snippets", "bad.md"), []byte{0xff, 0xfe, 0xfd})
		}},
		{"snippetMDOversized", func(t *testing.T, root string) {
			mustWriteText(t, filepath.Join(root, ".nicole", "snippets", "huge.md"), strings.Repeat("a", maxUnusedScanFileBytes+1))
		}},
		{"snippetMDUnreadable", func(t *testing.T, root string) {
			if runtime.GOOS == "windows" || os.Geteuid() == 0 {
				t.Skip("chmod 0000 skipped")
			}
			locked := filepath.Join(root, ".nicole", "snippets", "locked.md")
			mustWriteText(t, locked, "![](assets/orphan.png)")
			mustChmod(t, locked, 0o000)
			t.Cleanup(func() { _ = os.Chmod(locked, 0o600) })
		}},
		{"invalidUTF8DiskMarkdown", func(t *testing.T, root string) {
			mustWriteFile(t, filepath.Join(root, "broken.md"), []byte{0xff, 0xfe, 0xfd})
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ws, root, gen := newTestWorkspace(t, nil)
			writeTestAssets(t, root, "orphan.png")
			tc.setup(t, root)
			rep := must2(NewAssets(ws).ScanUnusedImages(gen, nil))(t)
			requireTrue(t, rep.BlockedReason != "" && len(rep.Unused) == 0, "rep = %+v", rep)
		})
	}

	t.Run("oversizedOverrideAndTotalBytesAndFileCountLimits", func(t *testing.T) {
		overRep, _ := scanUnusedFixture(t, []string{"orphan.png"}, nil, map[string]string{
			"draft.md": strings.Repeat("x", maxUnusedScanFileBytes+1),
		})
		requireTrue(t, overRep.BlockedReason != "" && len(overRep.Unused) == 0, "overRep = %+v", overRep)

		chunk := strings.Repeat("a", maxUnusedScanFileBytes)
		diskFiles := make(map[string]string, 10)
		for i := range 10 {
			diskFiles[fmt.Sprintf("disk-%02d.md", i)] = chunk
		}
		overrides := make(map[string]string, 7)
		for i := range 7 {
			overrides[fmt.Sprintf("disk-%02d.md", i)] = chunk
		}
		totalRep, _ := scanUnusedFixture(t, []string{"orphan.png"}, diskFiles, overrides)
		requireTrue(t, totalRep.BlockedReason != "" && len(totalRep.Unused) == 0, "totalRep = %+v", totalRep)

		countFiles := map[string]string{}
		for i := range 5 {
			countFiles[fmt.Sprintf("doc-%d.md", i)] = "ok"
			countFiles[fmt.Sprintf(".nicole/snippets/tpl-%d.md", i)] = "ok"
		}
		ws, root, gen := newTestWorkspace(t, countFiles)
		writeTestAssets(t, root, "orphan.png")
		assets := NewAssets(ws)

		exactOverrides := make(map[string]string, maxUnusedScanFiles-10)
		for i := range maxUnusedScanFiles - 10 {
			exactOverrides[fmt.Sprintf("extra-%04d.md", i)] = "ok"
		}
		okRep := must2(assets.ScanUnusedImages(gen, exactOverrides))(t)
		requireTrue(t, okRep.BlockedReason == "" && okRep.ScannedMarkdown == maxUnusedScanFiles, "okRep = %+v", okRep)

		exactOverrides["extra-overflow.md"] = "![](assets/orphan.png)"
		blockedRep := must2(assets.ScanUnusedImages(gen, exactOverrides))(t)
		requireTrue(t, blockedRep.BlockedReason != "" && len(blockedRep.Unused) == 0, "blockedRep = %+v", blockedRep)
	})
}

func TestTrashUnusedImagesRejectsNonAssetsAndReportsPartialFailures(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{"note.md": "hello"})
	writeTestAssets(t, root, "ok.png", "fail.png")
	assets := NewAssets(ws)

	origTrash := trashWorkspaceItem
	trashWorkspaceItem = func(abs string) error {
		if filepath.Base(abs) == "fail.png" {
			return errors.New("permission denied")
		}
		return os.Remove(abs)
	}
	t.Cleanup(func() { trashWorkspaceItem = origTrash })

	_, err := assets.TrashUnusedImages([]string{"note.md"}, gen)
	requireErr(t, err)
	_, err = assets.TrashUnusedImages([]string{"assets/ok.png"}, gen-1)
	requireErr(t, err)

	res := must2(assets.TrashUnusedImages([]string{"assets/ok.png", "assets/fail.png"}, gen))(t)
	requireDeepEqual(t, res.Trashed, []string{"assets/ok.png"})
	requireTrue(t, len(res.Failed) == 1 && res.Failed[0].Path == "assets/fail.png", "Failed = %+v", res.Failed)
}
