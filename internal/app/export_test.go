package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

func exportForTest(t *testing.T, format string) (*DocumentExports, ExportDestination, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "中文."+format)
	e := NewDocumentExports()
	e.pick = func(_ context.Context, _, _ string) (string, error) { return path, nil }
	destination, err := e.Pick(context.Background(), format, "中文.md")
	if err != nil {
		t.Fatal(err)
	}
	return e, destination, path
}

func TestExportHTMLChosenDestinationIsSingleUse(t *testing.T) {
	e, destination, path := exportForTest(t, "html")
	const html = "<!doctype html><p>中文正文</p>"
	saved, err := e.SaveHTML(context.Background(), destination.Token, html)
	if err != nil || saved != path {
		t.Fatalf("save: %q, %v", saved, err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != html {
		t.Fatalf("content: %q, %v", got, err)
	}
	if _, err := e.SaveHTML(context.Background(), destination.Token, "replacement"); err == nil {
		t.Fatal("destination was reusable")
	}
}

func TestExportPickCancellationAndSourceExtension(t *testing.T) {
	e := NewDocumentExports()
	e.pick = func(_ context.Context, _, name string) (string, error) {
		if name != "中文.html" {
			t.Errorf("default name: %q", name)
		}
		return "", nil
	}
	result, err := e.Pick(context.Background(), "html", "中文.md")
	if err != nil || !result.Canceled || result.Token != "" {
		t.Fatalf("cancel: %+v, %v", result, err)
	}
	e.pick = func(_ context.Context, _, _ string) (string, error) {
		return filepath.Join(t.TempDir(), "source.md"), nil
	}
	if _, err := e.Pick(context.Background(), "html", "中文"); err == nil {
		t.Fatal("accepted Markdown as export target")
	}
	if len(e.grants) != 0 {
		t.Fatal("canceled or invalid choice granted a path")
	}
}

func TestExportPDFErrorPreservesExistingFile(t *testing.T) {
	e, destination, path := exportForTest(t, "pdf")
	if err := os.WriteFile(path, []byte("existing PDF"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.printPDF = func(context.Context, string) ([]byte, error) { return nil, errors.New("font failed") }
	if _, err := e.SavePDF(context.Background(), destination.Token, "<p>中文</p>"); err == nil {
		t.Fatal("ignored renderer error")
	}
	got, _ := os.ReadFile(path)
	if string(got) != "existing PDF" {
		t.Fatalf("overwrote existing target: %q", got)
	}
}

func TestExportCancelInFlightPDFRejectsLateResult(t *testing.T) {
	e, destination, path := exportForTest(t, "pdf")
	if err := os.WriteFile(path, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	e.printPDF = func(ctx context.Context, _ string) ([]byte, error) {
		close(started)
		<-ctx.Done()
		return []byte("%PDF-late result"), nil
	}
	done := make(chan error, 1)
	go func() { _, err := e.SavePDF(context.Background(), destination.Token, "<p>snapshot</p>"); done <- err }()
	<-started
	e.Cancel(destination.Token)
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("late result: %v", err)
	}
	got, _ := os.ReadFile(path)
	if string(got) != "old" {
		t.Fatalf("wrote canceled PDF: %q", got)
	}
}

func TestExportPDFRequiresRealPDFBytes(t *testing.T) {
	e, destination, path := exportForTest(t, "pdf")
	e.printPDF = func(context.Context, string) ([]byte, error) { return []byte("<html>not a PDF</html>"), nil }
	if _, err := e.SavePDF(context.Background(), destination.Token, "<p>snapshot</p>"); err == nil {
		t.Fatal("saved non-PDF")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected target: %v", err)
	}
}

func TestExportRefusesTargetReplacedWithSymlink(t *testing.T) {
	e, destination, path := exportForTest(t, "html")
	other := filepath.Join(filepath.Dir(path), "source.md")
	if err := os.WriteFile(other, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, path); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if _, err := e.SaveHTML(context.Background(), destination.Token, "<p>snapshot</p>"); err == nil {
		t.Fatal("followed changed target")
	}
	got, _ := os.ReadFile(other)
	if string(got) != "source" {
		t.Fatal("changed source")
	}
}

func TestExportClipboardOffersHTMLAndPlainTextTogether(t *testing.T) {
	e := NewDocumentExports()
	e.clipboard = func(data transfer.Data) error {
		if len(data.Items()) != 1 {
			t.Fatal("representations split into separate items")
		}
		html, _ := data.Read(transfer.HTML)
		plain, _ := data.Read(transfer.Text)
		if string(html) != "<p><strong>中文</strong></p>" || string(plain) != "中文" {
			t.Fatalf("clipboard: %q, %q", html, plain)
		}
		return errors.New("clipboard denied")
	}
	if err := e.CopyRichText("<p><strong>中文</strong></p>", "中文"); err == nil || !strings.Contains(err.Error(), "clipboard denied") {
		t.Fatalf("copy error: %v", err)
	}
}

func TestValidateExportHTML(t *testing.T) {
	if err := validateExportHTML(""); err == nil {
		t.Error("accepted empty HTML")
	}
	if err := validateExportHTML(string([]byte{'<', 'p', '>', 0xff, '<', '/', 'p', '>'})); err == nil {
		t.Error("accepted invalid UTF-8 HTML")
	}
	if err := validateExportHTML(strings.Repeat("a", maxExportBytes)); err != nil {
		t.Errorf("rejected HTML at 48 MiB limit: %v", err)
	}
	if err := validateExportHTML(strings.Repeat("a", maxExportBytes+1)); err == nil {
		t.Error("accepted HTML over 48 MiB limit")
	}
}

func TestExportGrantLifetimeAndPendingCap(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	e := NewDocumentExports()
	e.now = func() time.Time { return now }

	index := 0
	e.pick = func(_ context.Context, format, _ string) (string, error) {
		index++
		return filepath.Join(dir, fmt.Sprintf("out-%d.%s", index, format)), nil
	}

	tokens := make([]string, 0, 8)
	for range 8 {
		dest, err := e.Pick(context.Background(), "html", "笔记.md")
		if err != nil {
			t.Fatalf("Pick within 8-grant cap failed: %v", err)
		}
		tokens = append(tokens, dest.Token)
	}
	if _, err := e.Pick(context.Background(), "html", "笔记.md"); err == nil {
		t.Fatal("accepted 9th pending export grant")
	}

	now = now.Add(exportGrantLifetime + time.Second)
	if _, err := e.SaveHTML(context.Background(), tokens[0], "<p>expired</p>"); err == nil {
		t.Fatal("accepted expired export grant")
	}

	canceledExpired := 0
	e.grants[tokens[1]].cancel = func() { canceledExpired++ }
	fresh, err := e.Pick(context.Background(), "html", "笔记.md")
	if err != nil {
		t.Fatalf("Pick after grant expiry failed to prune expired grants: %v", err)
	}
	if canceledExpired != 1 || len(e.grants) != 1 || e.grants[fresh.Token] == nil {
		t.Fatalf("grants after expiry prune: len=%d canceled=%d", len(e.grants), canceledExpired)
	}
}

func TestExportPickUsesCallerWindowAndUntrustedPrintPage(t *testing.T) {
	originalCallerWindow := exportCallerWindow
	originalSaveDialog := exportSaveDialog
	t.Cleanup(func() {
		exportCallerWindow = originalCallerWindow
		exportSaveDialog = originalSaveDialog
	})

	type callerCtxKey struct{}
	ctx := context.WithValue(context.Background(), callerCtxKey{}, "export-caller")
	expectedWindow := &mygo.Window{}
	targetPath := filepath.Join(t.TempDir(), "测试.pdf")

	var sawCallerCtx bool
	exportCallerWindow = func(got context.Context) *mygo.Window {
		sawCallerCtx = got == ctx
		return expectedWindow
	}
	var gotParent *mygo.Window
	var gotDefaultPath string
	exportSaveDialog = func(options mygo.SaveDialogOptions) (string, error) {
		gotParent = options.Parent
		gotDefaultPath = options.DefaultPath
		return targetPath, nil
	}

	e := NewDocumentExports()
	dest, err := e.Pick(ctx, "pdf", "测试.md")
	if err != nil || dest.Token == "" {
		t.Fatalf("Pick = %+v, %v", dest, err)
	}
	if !sawCallerCtx || gotParent != expectedWindow {
		t.Fatalf("dialog parent did not come from CallerWindow(ctx): sawCtx=%v gotParent=%p want=%p", sawCallerCtx, gotParent, expectedWindow)
	}
	if gotDefaultPath != "测试.pdf" {
		t.Errorf("DefaultPath = %q, want %q", gotDefaultPath, "测试.pdf")
	}

	printOptions := exportPrintWindowOptions()
	if !printOptions.Hidden || !printOptions.SkipTaskbar {
		t.Errorf("print window visibility = Hidden:%v SkipTaskbar:%v, want both true", printOptions.Hidden, printOptions.SkipTaskbar)
	}
	if !printOptions.Page.Untrusted {
		t.Error("PDF print window PageOptions.Untrusted is false, want true")
	}
	if printOptions.Page.Session == nil || !printOptions.Page.Session.IsEphemeral() {
		t.Error("PDF print window PageOptions.Session is not ephemeral")
	}
}
