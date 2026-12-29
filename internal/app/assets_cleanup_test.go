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

func TestScanUnusedImagesFindsOrphansAndRespectsEncodedEscapedAndEntityLinks(t *testing.T) {
	root := t.TempDir()
	assetsDir := filepath.Join(root, assetsFolder)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := []string{
		"used.png",
		"space name.jpg",
		"photo@2x.png",
		"shot (1).png",
		"截图 1.png",
		"a&b.png",
		"srcset-a.png",
		"srcset-b.png",
		"unsaved-only.png",
		"orphan.webp",
	}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	md := strings.Join([]string{
		"![a](assets/used.png)",
		"![b](assets/space%20name.jpg)",
		"![retina](assets/photo%402x.png)",
		"![parens](assets/shot%20%281%29.png)",
		"![partial-cjk](assets/截图%201.png)",
		`<img src="assets/a&amp;b.png">`,
		`<img srcset="assets/srcset-a.png 1x,assets/srcset-b.png 2x">`,
	}, "\n")
	if err := os.WriteFile(filepath.Join(root, "post.md"), []byte(md), 0o600); err != nil {
		t.Fatal(err)
	}

	workspace := NewWorkspace()
	if _, err := workspace.open(root); err != nil {
		t.Fatal(err)
	}
	assets := NewAssets(workspace)

	report, err := assets.ScanUnusedImages(workspace.openGeneration(), map[string]string{
		"draft.md": "![](assets/unsaved-only.png)",
	})
	if err != nil {
		t.Fatalf("ScanUnusedImages() = %v", err)
	}
	if report.BlockedReason != "" {
		t.Fatalf("unexpected BlockedReason: %q", report.BlockedReason)
	}
	if report.TotalAssets != len(files) || report.ScannedMarkdown != 2 {
		t.Fatalf("report counts = %+v", report)
	}
	if len(report.Unused) != 1 || report.Unused[0].Path != "assets/orphan.webp" {
		t.Fatalf("Unused = %+v, want [assets/orphan.webp]", report.Unused)
	}
}

func TestScanUnusedImagesMatchesNFCAndNFDFilenamesAndPreservesDiskNames(t *testing.T) {
	root := t.TempDir()
	assetsDir := filepath.Join(root, assetsFolder)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	assetNames := []string{
		"cafe\u0301-raw-nfc.png",
		"cafe\u0301-pct-nfc.png",
		"\u304b\u3099-kana.png",
		"\u1100\u1161\u11a8-hangul.png",
		"caf\u00e9-raw-nfd.png",
		"caf\u00e9-pct-nfd.png",
		"\uac01-pct-jamo.png",
		"nfd-orphan-cafe\u0301.png",
	}
	for _, name := range assetNames {
		if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	var diskOrphanName string
	dirEntries, err := os.ReadDir(assetsDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range dirEntries {
		if strings.HasPrefix(entry.Name(), "nfd-orphan-") {
			diskOrphanName = entry.Name()
			break
		}
	}
	if diskOrphanName == "" {
		t.Fatal("failed to locate orphan file on disk")
	}

	md := strings.Join([]string{
		"![](assets/caf\u00e9-raw-nfc.png)",
		"![](assets/caf%C3%A9-pct-nfc.png)",
		"![](assets/\u304c-kana.png)",
		"![](assets/\uac01-hangul.png)",
		"![](assets/cafe\u0301-raw-nfd.png)",
		"![](assets/cafe%CC%81-pct-nfd.png)",
		"![](assets/%E1%84%80%E1%85%A1%E1%86%A8-pct-jamo.png)",
	}, "\n")
	if err := os.WriteFile(filepath.Join(root, "unicode.md"), []byte(md), 0o600); err != nil {
		t.Fatal(err)
	}

	workspace := NewWorkspace()
	if _, err := workspace.open(root); err != nil {
		t.Fatal(err)
	}
	report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), nil)
	if err != nil {
		t.Fatalf("ScanUnusedImages() = %v", err)
	}
	if report.BlockedReason != "" {
		t.Fatalf("unexpected BlockedReason: %q", report.BlockedReason)
	}
	if len(report.Unused) != 1 {
		t.Fatalf("Unused = %+v, want 1 orphan", report.Unused)
	}
	if report.Unused[0].Name != diskOrphanName || report.Unused[0].Path != "assets/"+diskOrphanName {
		t.Fatalf("Unused[0] = %+v, want exact disk name %q", report.Unused[0], diskOrphanName)
	}

	syntheticMatcher := newAssetReferenceMatcher([]UnusedImageEntry{
		{Path: "assets/cafe\u0301.png", Name: "cafe\u0301.png"},
		{Path: "assets/caf\u00e9-2.png", Name: "caf\u00e9-2.png"},
		{Path: "assets/\u1100\u1161\u11a8.png", Name: "\u1100\u1161\u11a8.png"},
	})
	hits := syntheticMatcher.findReferenced("![](assets/caf\u00e9.png) ![](assets/cafe%CC%81-2.png) ![](assets/\uac01.png)")
	seen := make(map[int]bool, len(hits))
	for _, idx := range hits {
		seen[idx] = true
	}
	if len(seen) != 3 {
		t.Fatalf("synthetic NFC/NFD matcher hits = %v, want all 3 indices", hits)
	}
}

func TestScanUnusedImagesUnionsSavedDiskAndUnsavedOverrides(t *testing.T) {
	root := t.TempDir()
	assetsDir := filepath.Join(root, assetsFolder)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"saved-only.png", "draft-only.png", "single-coexist.png", "orphan.png"} {
		if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "note.md"), []byte("![](assets/saved-only.png)\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	workspace := NewWorkspace()
	if _, err := workspace.open(root); err != nil {
		t.Fatal(err)
	}
	report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), map[string]string{
		"note.md":          "![](assets/draft-only.png)\n",
		"single:1:note.md": "![](assets/single-coexist.png)\n",
	})
	if err != nil {
		t.Fatalf("ScanUnusedImages() = %v", err)
	}
	if report.BlockedReason != "" {
		t.Fatalf("unexpected BlockedReason: %q", report.BlockedReason)
	}
	if report.ScannedMarkdown != 1 {
		t.Fatalf("ScannedMarkdown = %d, want 1", report.ScannedMarkdown)
	}
	if len(report.Unused) != 1 || report.Unused[0].Path != "assets/orphan.png" {
		t.Fatalf("Unused = %+v, want [assets/orphan.png]", report.Unused)
	}
}

func TestScanUnusedImagesProtectsSnippetReferencesAndFailsClosedOnBadSnippets(t *testing.T) {
	t.Run("valid_snippets_protect_referenced_images", func(t *testing.T) {
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		snippetsPath := filepath.Join(root, ".nicole", "snippets")
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"from-snippet.png", "from-upper.png", "orphan.png"} {
			if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(filepath.Join(root, "post.md"), []byte("# Post\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(snippetsPath, "daily.md"), []byte("![](assets/from-snippet.png)\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(snippetsPath, "WEEKLY.MD"), []byte("![](assets/from-upper.png)\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(snippetsPath, "notes.txt"), []byte{0xff, 0xfe}, 0o600); err != nil {
			t.Fatal(err)
		}

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), nil)
		if err != nil {
			t.Fatalf("ScanUnusedImages() = %v", err)
		}
		if report.BlockedReason != "" {
			t.Fatalf("unexpected BlockedReason: %q", report.BlockedReason)
		}
		if report.ScannedMarkdown != 3 {
			t.Fatalf("ScannedMarkdown = %d, want 3", report.ScannedMarkdown)
		}
		if len(report.Unused) != 1 || report.Unused[0].Path != "assets/orphan.png" {
			t.Fatalf("Unused = %+v, want [assets/orphan.png]", report.Unused)
		}
	})

	assertSnippetFailClosed := func(t *testing.T, setup func(root string)) {
		t.Helper()
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(assetsDir, "orphan.png"), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
		setup(root)

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), nil)
		if err != nil {
			t.Fatalf("ScanUnusedImages() = %v", err)
		}
		if report.BlockedReason == "" {
			t.Fatal("expected non-empty BlockedReason for unsafe snippet state")
		}
		if len(report.Unused) != 0 {
			t.Fatalf("Unused = %+v, want empty on fail-closed", report.Unused)
		}
	}

	t.Run("dot_nicole_is_regular_file", func(t *testing.T) {
		assertSnippetFailClosed(t, func(root string) {
			if err := os.WriteFile(filepath.Join(root, ".nicole"), []byte("file"), 0o600); err != nil {
				t.Fatal(err)
			}
		})
	})

	t.Run("dot_nicole_is_symlink", func(t *testing.T) {
		outside := t.TempDir()
		assertSnippetFailClosed(t, func(root string) {
			if err := os.Symlink(outside, filepath.Join(root, ".nicole")); err != nil {
				t.Skipf("symlink unavailable: %v", err)
			}
		})
	})

	t.Run("snippets_dir_is_symlink", func(t *testing.T) {
		outside := t.TempDir()
		assertSnippetFailClosed(t, func(root string) {
			if err := os.MkdirAll(filepath.Join(root, ".nicole"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, filepath.Join(root, ".nicole", "snippets")); err != nil {
				t.Skipf("symlink unavailable: %v", err)
			}
		})
	})

	t.Run("snippet_md_is_symlink", func(t *testing.T) {
		assertSnippetFailClosed(t, func(root string) {
			snippetsPath := filepath.Join(root, ".nicole", "snippets")
			if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(root, "real.md")
			if err := os.WriteFile(target, []byte("![](assets/orphan.png)"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, filepath.Join(snippetsPath, "link.md")); err != nil {
				t.Skipf("symlink unavailable: %v", err)
			}
		})
	})

	t.Run("snippet_md_is_directory", func(t *testing.T) {
		assertSnippetFailClosed(t, func(root string) {
			if err := os.MkdirAll(filepath.Join(root, ".nicole", "snippets", "dir.md"), 0o755); err != nil {
				t.Fatal(err)
			}
		})
	})

	t.Run("snippet_md_invalid_utf8", func(t *testing.T) {
		assertSnippetFailClosed(t, func(root string) {
			snippetsPath := filepath.Join(root, ".nicole", "snippets")
			if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(snippetsPath, "bad.md"), []byte{0xff, 0xfe, 0xfd}, 0o600); err != nil {
				t.Fatal(err)
			}
		})
	})

	t.Run("snippet_md_oversized_2mib", func(t *testing.T) {
		assertSnippetFailClosed(t, func(root string) {
			snippetsPath := filepath.Join(root, ".nicole", "snippets")
			if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
				t.Fatal(err)
			}
			oversized := strings.Repeat("a", maxUnusedScanFileBytes+1)
			if err := os.WriteFile(filepath.Join(snippetsPath, "huge.md"), []byte(oversized), 0o600); err != nil {
				t.Fatal(err)
			}
		})
	})

	t.Run("snippet_md_unreadable", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("chmod 0000 permission test skipped on Windows or root")
		}
		assertSnippetFailClosed(t, func(root string) {
			snippetsPath := filepath.Join(root, ".nicole", "snippets")
			if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
				t.Fatal(err)
			}
			locked := filepath.Join(snippetsPath, "locked.md")
			if err := os.WriteFile(locked, []byte("![](assets/orphan.png)"), 0o000); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(locked, 0o600) })
		})
	})
}

func TestScanUnusedImagesPreservesLiteralPercentHexAcrossEscapesAndHTMLAttributes(t *testing.T) {
	root := t.TempDir()
	assetsDir := filepath.Join(root, assetsFolder)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := []string{
		"foo%20raw.png",
		"foo%20pct25.png",
		"foo%20backslash.png",
		"foo%20dec-entity.png",
		"foo%20hex-entity.png",
		"foo%20named-entity.png",
		"foo%20mixed space.png",
		"foo%20(1).png",
		"foo bar-html.png",
		"foo%20orphan.png",
	}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	md := strings.Join([]string{
		"![](assets/foo%20raw.png)",
		"![](assets/foo%2520pct25.png)",
		`![](assets/foo\%20backslash.png)`,
		"![](assets/foo&#37;20dec-entity.png)",
		"![](assets/foo&#x25;20hex-entity.png)",
		"![](assets/foo&percnt;20named-entity.png)",
		`![](assets/foo\%20mixed%20space.png)`,
		`![](assets/foo%20\(1\).png)`,
		`<img src="assets/foo&percnt;20bar-html.png">`,
	}, "\n")
	if err := os.WriteFile(filepath.Join(root, "percent.md"), []byte(md), 0o600); err != nil {
		t.Fatal(err)
	}

	workspace := NewWorkspace()
	if _, err := workspace.open(root); err != nil {
		t.Fatal(err)
	}
	report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), nil)
	if err != nil {
		t.Fatalf("ScanUnusedImages() = %v", err)
	}
	if report.BlockedReason != "" {
		t.Fatalf("unexpected BlockedReason: %q", report.BlockedReason)
	}
	if len(report.Unused) != 1 || report.Unused[0].Path != "assets/foo%20orphan.png" {
		t.Fatalf("Unused = %+v, want [assets/foo%%20orphan.png]", report.Unused)
	}
}

func TestScanUnusedImagesFailsClosedOnInvalidUTF8AndLimits(t *testing.T) {
	t.Run("invalid_utf8_disk_markdown", func(t *testing.T) {
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(assetsDir, "orphan.png"), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "broken.md"), []byte{0xff, 0xfe, 0xfd}, 0o600); err != nil {
			t.Fatal(err)
		}

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), nil)
		if err != nil {
			t.Fatalf("ScanUnusedImages() = %v", err)
		}
		if report.BlockedReason == "" || len(report.Unused) != 0 {
			t.Fatalf("report = %+v, want non-empty BlockedReason and empty Unused", report)
		}
	})

	t.Run("oversized_2mib_override", func(t *testing.T) {
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(assetsDir, "orphan.png"), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		oversized := strings.Repeat("x", maxUnusedScanFileBytes+1)
		report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), map[string]string{
			"draft.md": oversized,
		})
		if err != nil {
			t.Fatalf("ScanUnusedImages() = %v", err)
		}
		if report.BlockedReason == "" || len(report.Unused) != 0 {
			t.Fatalf("report = %+v, want BlockedReason on >2MiB override", report)
		}
	})

	t.Run("total_bytes_exceed_32mib", func(t *testing.T) {
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(assetsDir, "orphan.png"), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
		chunk := strings.Repeat("a", maxUnusedScanFileBytes)
		for i := 0; i < 10; i++ {
			name := fmt.Sprintf("disk-%02d.md", i)
			if err := os.WriteFile(filepath.Join(root, name), []byte(chunk), 0o600); err != nil {
				t.Fatal(err)
			}
		}

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		overrides := make(map[string]string, 7)
		for i := 0; i < 7; i++ {
			overrides[fmt.Sprintf("disk-%02d.md", i)] = chunk
		}
		report, err := NewAssets(workspace).ScanUnusedImages(workspace.openGeneration(), overrides)
		if err != nil {
			t.Fatalf("ScanUnusedImages() = %v", err)
		}
		if report.BlockedReason == "" || len(report.Unused) != 0 {
			t.Fatalf("report = %+v, want BlockedReason when disk + overrides > 32MiB", report)
		}
	})

	t.Run("file_count_exceeds_2000", func(t *testing.T) {
		root := t.TempDir()
		assetsDir := filepath.Join(root, assetsFolder)
		snippetsPath := filepath.Join(root, ".nicole", "snippets")
		if err := os.MkdirAll(assetsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(snippetsPath, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(assetsDir, "orphan.png"), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 5; i++ {
			if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("doc-%d.md", i)), []byte("ok"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(snippetsPath, fmt.Sprintf("tpl-%d.md", i)), []byte("ok"), 0o600); err != nil {
				t.Fatal(err)
			}
		}

		workspace := NewWorkspace()
		if _, err := workspace.open(root); err != nil {
			t.Fatal(err)
		}
		assets := NewAssets(workspace)

		exactLimitOverrides := make(map[string]string, maxUnusedScanFiles-10)
		for i := 0; i < maxUnusedScanFiles-10; i++ {
			exactLimitOverrides[fmt.Sprintf("extra-%04d.md", i)] = "ok"
		}
		okReport, err := assets.ScanUnusedImages(workspace.openGeneration(), exactLimitOverrides)
		if err != nil {
			t.Fatalf("ScanUnusedImages(at 2000) = %v", err)
		}
		if okReport.BlockedReason != "" || okReport.ScannedMarkdown != maxUnusedScanFiles {
			t.Fatalf("at 2000 report = %+v, want unblocked with ScannedMarkdown=%d", okReport, maxUnusedScanFiles)
		}

		exactLimitOverrides["extra-overflow.md"] = "![](assets/orphan.png)"
		blockedReport, err := assets.ScanUnusedImages(workspace.openGeneration(), exactLimitOverrides)
		if err != nil {
			t.Fatalf("ScanUnusedImages(at 2001) = %v", err)
		}
		if blockedReport.BlockedReason == "" || len(blockedReport.Unused) != 0 {
			t.Fatalf("at 2001 report = %+v, want BlockedReason and empty Unused", blockedReport)
		}
	})
}

func TestTrashUnusedImagesRejectsNonAssetsAndReportsPartialFailures(t *testing.T) {
	root := t.TempDir()
	assetsDir := filepath.Join(root, assetsFolder)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ok.png", "fail.png"} {
		if err := os.WriteFile(filepath.Join(assetsDir, name), testPNG(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "note.md"), []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}

	workspace := NewWorkspace()
	if _, err := workspace.open(root); err != nil {
		t.Fatal(err)
	}
	assets := NewAssets(workspace)

	origTrash := trashWorkspaceItem
	trashWorkspaceItem = func(abs string) error {
		if filepath.Base(abs) == "fail.png" {
			return errors.New("permission denied")
		}
		return os.Remove(abs)
	}
	t.Cleanup(func() { trashWorkspaceItem = origTrash })

	if _, err := assets.TrashUnusedImages([]string{"note.md"}, workspace.openGeneration()); err == nil {
		t.Fatal("TrashUnusedImages accepted a file outside assets/")
	}
	if _, err := assets.TrashUnusedImages([]string{"assets/ok.png"}, workspace.openGeneration()-1); err == nil {
		t.Fatal("TrashUnusedImages accepted stale generation")
	}

	res, err := assets.TrashUnusedImages([]string{"assets/ok.png", "assets/fail.png"}, workspace.openGeneration())
	if err != nil {
		t.Fatalf("TrashUnusedImages() = %v", err)
	}
	if len(res.Trashed) != 1 || res.Trashed[0] != "assets/ok.png" {
		t.Fatalf("Trashed = %v, want [assets/ok.png]", res.Trashed)
	}
	if len(res.Failed) != 1 || res.Failed[0].Path != "assets/fail.png" {
		t.Fatalf("Failed = %+v, want [assets/fail.png]", res.Failed)
	}
}
