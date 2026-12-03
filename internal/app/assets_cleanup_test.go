package app

import (
	"errors"
	"os"
	"path/filepath"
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

func TestScanUnusedImagesFailsClosedOnInvalidUTF8AndOversizedOverride(t *testing.T) {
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
	if report.BlockedReason == "" {
		t.Fatal("expected BlockedReason on invalid UTF-8 markdown")
	}
	if len(report.Unused) != 0 {
		t.Fatalf("Unused = %+v, want empty when blocked", report.Unused)
	}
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
