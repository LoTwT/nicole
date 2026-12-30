package app

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

func exportForTest(t *testing.T, format string) (*DocumentExports, ExportDestination, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "中文."+format)
	e := NewDocumentExports()
	e.pick = func(_ context.Context, _, _ string) (string, error) { return p, nil }
	return e, must2(e.Pick(context.Background(), format, "中文.md"))(t), p
}

func TestExportHTMLAndSymlinkSafety(t *testing.T) {
	e, dest, p := exportForTest(t, "html")
	const html = "<!doctype html><p>中文正文</p>"
	requireEqual(t, must2(e.SaveHTML(context.Background(), dest.Token, html))(t), p)
	requireFileText(t, p, html)
	_, err := e.SaveHTML(context.Background(), dest.Token, "replacement")
	requireErr(t, err)

	e2, dest2, p2 := exportForTest(t, "html")
	other := filepath.Join(filepath.Dir(p2), "source.md")
	mustWriteText(t, other, "source")
	mustSymlink(t, other, p2)
	_, err = e2.SaveHTML(context.Background(), dest2.Token, "<p>snapshot</p>")
	requireErr(t, err)
	requireFileText(t, other, "source")
}

func TestExportPickCancellationSourceExtAndCallerWindow(t *testing.T) {
	e := NewDocumentExports()
	e.pick = func(_ context.Context, _, name string) (string, error) {
		requireEqual(t, name, "中文.html")
		return "", nil
	}
	res := must2(e.Pick(context.Background(), "html", "中文.md"))(t)
	requireTrue(t, res.Canceled && res.Token == "", "cancel = %+v", res)

	e.pick = func(_ context.Context, _, _ string) (string, error) {
		return filepath.Join(t.TempDir(), "source.md"), nil
	}
	_, err := e.Pick(context.Background(), "html", "中文")
	requireErr(t, err)
	requireEqual(t, len(e.grants), 0)

	origCaller, origSave := exportCallerWindow, exportSaveDialog
	t.Cleanup(func() { exportCallerWindow, exportSaveDialog = origCaller, origSave })

	type callerCtxKey struct{}
	ctx := context.WithValue(context.Background(), callerCtxKey{}, "export-caller")
	expectedWin := &mygo.Window{}
	targetPath := filepath.Join(t.TempDir(), "测试.pdf")
	var sawCtx bool
	var gotParent *mygo.Window
	var gotDefault string
	exportCallerWindow = func(got context.Context) *mygo.Window { sawCtx = got == ctx; return expectedWin }
	exportSaveDialog = func(opts mygo.SaveDialogOptions) (string, error) {
		gotParent, gotDefault = opts.Parent, opts.DefaultPath
		return targetPath, nil
	}
	dest := must2(NewDocumentExports().Pick(ctx, "pdf", "测试.md"))(t)
	requireTrue(t, dest.Token != "" && sawCtx && gotParent == expectedWin && gotDefault == "测试.pdf", "dialog = %+v %q", dest, gotDefault)

	printOpts := exportPrintWindowOptions()
	requireTrue(t, printOpts.Hidden && printOpts.SkipTaskbar && printOpts.Page.Untrusted &&
		printOpts.Page.Session != nil && printOpts.Page.Session.IsEphemeral(), "printOpts = %+v", printOpts)
}

func TestExportPDFErrorsCancellationAndMagicBytes(t *testing.T) {
	e, dest, p := exportForTest(t, "pdf")
	mustWriteText(t, p, "existing PDF")
	e.printPDF = func(context.Context, string) ([]byte, error) { return nil, errors.New("font failed") }
	_, err := e.SavePDF(context.Background(), dest.Token, "<p>中文</p>")
	requireErr(t, err)
	requireFileText(t, p, "existing PDF")

	e2, dest2, p2 := exportForTest(t, "pdf")
	mustWriteText(t, p2, "old")
	started := make(chan struct{})
	e2.printPDF = func(ctx context.Context, _ string) ([]byte, error) {
		close(started)
		<-ctx.Done()
		return []byte("%PDF-late result"), nil
	}
	done := make(chan error, 1)
	go func() { _, err := e2.SavePDF(context.Background(), dest2.Token, "<p>snapshot</p>"); done <- err }()
	<-started
	e2.Cancel(dest2.Token)
	requireErrIs(t, <-done, context.Canceled)
	requireFileText(t, p2, "old")

	e3, dest3, p3 := exportForTest(t, "pdf")
	e3.printPDF = func(context.Context, string) ([]byte, error) { return []byte("<html>not a PDF</html>"), nil }
	_, err = e3.SavePDF(context.Background(), dest3.Token, "<p>snapshot</p>")
	requireErr(t, err)
	requireNotExist(t, p3)
}

func TestExportClipboardValidateHTMLAndGrantCap(t *testing.T) {
	e := NewDocumentExports()
	e.clipboard = func(data transfer.Data) error {
		requireEqual(t, len(data.Items()), 1)
		html, _ := data.Read(transfer.HTML)
		plain, _ := data.Read(transfer.Text)
		requireTrue(t, string(html) == "<p><strong>中文</strong></p>" && string(plain) == "中文", "clip = %q %q", html, plain)
		return errors.New("clipboard denied")
	}
	requireErrContains(t, e.CopyRichText("<p><strong>中文</strong></p>", "中文"), "clipboard denied")

	requireErr(t, validateExportHTML(""))
	requireErr(t, validateExportHTML(string([]byte{'<', 'p', '>', 0xff, '<', '/', 'p', '>'})))
	requireNoErr(t, validateExportHTML(strings.Repeat("a", maxExportBytes)))
	requireErr(t, validateExportHTML(strings.Repeat("a", maxExportBytes+1)))

	dir := t.TempDir()
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	capped := NewDocumentExports()
	capped.now = func() time.Time { return now }
	idx := 0
	capped.pick = func(_ context.Context, format, _ string) (string, error) {
		idx++
		return filepath.Join(dir, fmt.Sprintf("out-%d.%s", idx, format)), nil
	}

	tokens := make([]string, 8)
	for i := range 8 {
		tokens[i] = must2(capped.Pick(context.Background(), "html", "笔记.md"))(t).Token
	}
	_, err := capped.Pick(context.Background(), "html", "笔记.md")
	requireErr(t, err)

	now = now.Add(exportGrantLifetime + time.Second)
	_, err = capped.SaveHTML(context.Background(), tokens[0], "<p>expired</p>")
	requireErr(t, err)

	canceledExpired := 0
	capped.grants[tokens[1]].cancel = func() { canceledExpired++ }
	fresh := must2(capped.Pick(context.Background(), "html", "笔记.md"))(t)
	requireTrue(t, canceledExpired == 1 && len(capped.grants) == 1 && capped.grants[fresh.Token] != nil, "grants = %v", capped.grants)
}
