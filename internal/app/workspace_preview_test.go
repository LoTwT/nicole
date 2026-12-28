package app

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func openPreviewTestWorkspace(t *testing.T) (*Workspace, string, int) {
	t.Helper()
	root := resolveTestPath(t, t.TempDir())
	workspace := NewWorkspace()
	workspace.lastPicked = root
	folder, err := workspace.OpenFolder(root)
	if err != nil {
		t.Fatal(err)
	}
	return workspace, root, folder.Generation
}

func TestClassifyWorkspacePreviewKindAndCredentialGuard(t *testing.T) {
	cases := []struct {
		path string
		want string
	}{
		{"notes/readme.md", previewKindNone},
		{"assets/cover.png", previewKindImage},
		{"assets/diagram.svg", previewKindImage},
		{"data/report.csv", previewKindTable},
		{"data/report.TSV", previewKindTable},
		{"src/main.ts", previewKindText},
		{"LICENSE", previewKindText},
		{"Makefile", previewKindText},
		{"Dockerfile", previewKindText},
		{".gitignore", previewKindText},
		{".editorconfig", previewKindText},
		{".prettierrc", previewKindText},
		{".prettierrc.json", previewKindText},
		{".env", previewKindNone},
		{".env.local", previewKindNone},
		{"prod.env", previewKindNone},
		{".envrc", previewKindNone},
		{".env.json", previewKindNone},
		{".npmrc", previewKindNone},
		{".yarnrc.yml", previewKindNone},
		{".pypirc", previewKindNone},
		{".netrc", previewKindNone},
		{"certs/server.pem", previewKindNone},
		{"certs/server.key", previewKindNone},
		{"id_rsa", previewKindNone},
		{"id_ed25519", previewKindNone},
		{"kubeconfig", previewKindNone},
		{"bunfig.toml", previewKindNone},
		{"pip.conf", previewKindNone},
		{"infra/terraform.tfstate", previewKindNone},
		{"infra/terraform.tfstate.backup", previewKindNone},
		{"infra/prod.tfvars", previewKindNone},
		{"infra/prod.tfvars.json", previewKindNone},
		{".unknown.json", previewKindNone},
		{".vscode/settings.json", previewKindNone},
		{"node_modules/pkg/index.js", previewKindNone},
		{"docs/manual.pdf", previewKindNone},
	}
	for _, tc := range cases {
		if got := classifyWorkspacePreviewKind(tc.path); got != tc.want {
			t.Errorf("classifyWorkspacePreviewKind(%q) = %q, want %q", tc.path, got, tc.want)
		}
	}
}

func TestInspectVisibleAndTreeFilePoliciesAndSymlinkOracle(t *testing.T) {
	workspace, root, gen := openPreviewTestWorkspace(t)
	mustWriteFile(t, filepath.Join(root, "docs", "spec.pdf"), []byte("%PDF-1.7"))
	mustWriteFile(t, filepath.Join(root, "src", "app.js"), []byte("console.log(1)\n"))
	mustWriteFile(t, filepath.Join(root, ".vscode", "tasks.json"), []byte("{}\n"))
	mustWriteFile(t, filepath.Join(root, "node_modules", "pkg", "cli.js"), []byte("x\n"))
	if err := os.MkdirAll(filepath.Join(root, "docs", "sub"), 0o755); err != nil {
		t.Fatal(err)
	}

	pdfInfo, err := workspace.InspectVisibleFile("docs/spec.pdf", gen)
	if err != nil {
		t.Fatal(err)
	}
	if pdfInfo.PreviewKind != previewKindNone || pdfInfo.OpenPolicy != openPolicyDirect || pdfInfo.Size != 8 {
		t.Errorf("InspectVisibleFile(pdf) = %+v", pdfInfo)
	}

	jsInfo, err := workspace.InspectVisibleFile("src/app.js", gen)
	if err != nil {
		t.Fatal(err)
	}
	if jsInfo.PreviewKind != previewKindText || jsInfo.OpenPolicy != openPolicyBlocked {
		t.Errorf("InspectVisibleFile(js) = %+v", jsInfo)
	}

	if _, err := workspace.InspectVisibleFile(".vscode/tasks.json", gen); !errors.Is(err, errIgnoredFolder) {
		t.Errorf("InspectVisibleFile(.vscode) = %v, want errIgnoredFolder", err)
	}
	if _, err := workspace.InspectVisibleFile("node_modules/pkg/cli.js", gen); !errors.Is(err, errIgnoredFolder) {
		t.Errorf("InspectVisibleFile(node_modules) = %v, want errIgnoredFolder", err)
	}
	if _, err := workspace.InspectVisibleFile("docs/sub", gen); !errors.Is(err, errNotRegular) {
		t.Errorf("InspectVisibleFile(dir) = %v, want errNotRegular", err)
	}
	if _, err := workspace.InspectVisibleFile("docs/missing.pdf", gen); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("InspectVisibleFile(missing) = %v, want fs.ErrNotExist", err)
	}

	hiddenInfo, err := workspace.InspectTreeFile(".vscode/tasks.json", gen)
	if err != nil {
		t.Fatal(err)
	}
	if hiddenInfo.PreviewKind != previewKindNone || hiddenInfo.OpenPolicy != openPolicyDirect {
		t.Errorf("InspectTreeFile(.vscode/tasks.json) = %+v", hiddenInfo)
	}
	nmInfo, err := workspace.InspectTreeFile("node_modules/pkg/cli.js", gen)
	if err != nil {
		t.Fatal(err)
	}
	if nmInfo.PreviewKind != previewKindNone || nmInfo.OpenPolicy != openPolicyBlocked {
		t.Errorf("InspectTreeFile(node_modules/pkg/cli.js) = %+v", nmInfo)
	}

	listing, err := workspace.ListDirectory("src")
	if err != nil {
		t.Fatal(err)
	}
	if len(listing.Entries) != 1 || listing.Entries[0].PreviewKind != previewKindText || listing.Entries[0].OpenPolicy != openPolicyBlocked {
		t.Errorf("ListDirectory(src) = %+v", listing.Entries)
	}

	if runtime.GOOS != "windows" {
		outsideDir := t.TempDir()
		existingOutside := filepath.Join(outsideDir, "secret.txt")
		mustWriteFile(t, existingOutside, []byte("secret"))
		missingOutside := filepath.Join(outsideDir, "does-not-exist.txt")

		linkExisting := filepath.Join(root, "link-existing.txt")
		linkMissing := filepath.Join(root, "link-missing.txt")
		if err := os.Symlink(existingOutside, linkExisting); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(missingOutside, linkMissing); err != nil {
			t.Fatal(err)
		}
		_, errExisting := workspace.InspectVisibleFile("link-existing.txt", gen)
		_, errMissing := workspace.InspectVisibleFile("link-missing.txt", gen)
		if !errors.Is(errExisting, errSymlinkEntry) || !errors.Is(errMissing, errSymlinkEntry) {
			t.Errorf("symlink oracle mismatch: existing=%v missing=%v, want both errSymlinkEntry", errExisting, errMissing)
		}

		execScript := filepath.Join(root, "run.txt")
		mustWriteFile(t, execScript, []byte("echo hi\n"))
		if err := os.Chmod(execScript, 0o755); err != nil {
			t.Fatal(err)
		}
		execInfo, err := workspace.InspectVisibleFile("run.txt", gen)
		if err != nil {
			t.Fatal(err)
		}
		if execInfo.OpenPolicy != openPolicyConfirm {
			t.Errorf("executable txt OpenPolicy = %q, want confirm", execInfo.OpenPolicy)
		}
	}
}

func TestReadPreviewTextFormatsLimitsAndEncodings(t *testing.T) {
	workspace, root, gen := openPreviewTestWorkspace(t)

	bomCSV := append([]byte{0xEF, 0xBB, 0xBF}, []byte("a,b\r\n1,2\r3,4")...)
	mustWriteFile(t, filepath.Join(root, "data.csv"), bomCSV)
	res, err := workspace.ReadPreviewText("data.csv", gen)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != previewTextStatusOK || res.Content != "a,b\n1,2\n3,4" || res.OpenPolicy != openPolicyDirect {
		t.Errorf("ReadPreviewText(csv) = %+v", res)
	}

	mustWriteFile(t, filepath.Join(root, ".gitignore"), []byte("dist/\n"))
	dotRes, err := workspace.ReadPreviewText(".gitignore", gen)
	if err != nil {
		t.Fatal(err)
	}
	if dotRes.Status != previewTextStatusOK || dotRes.Content != "dist/\n" {
		t.Errorf("ReadPreviewText(.gitignore) = %+v", dotRes)
	}

	mustWriteFile(t, filepath.Join(root, ".env"), []byte("API_KEY=secret\n"))
	envRes, err := workspace.ReadPreviewText(".env", gen)
	if err != nil {
		t.Fatal(err)
	}
	if envRes.Status != previewTextStatusUnsupported || envRes.Content != "" {
		t.Errorf("ReadPreviewText(.env) = %+v, want unsupported with empty content", envRes)
	}

	large := bytes.Repeat([]byte("a"), int(maxPreviewTextBytes)+1)
	mustWriteFile(t, filepath.Join(root, "big.txt"), large)
	bigRes, err := workspace.ReadPreviewText("big.txt", gen)
	if err != nil {
		t.Fatal(err)
	}
	if bigRes.Status != previewTextStatusTooLarge || bigRes.Content != "" || bigRes.Size != maxPreviewTextBytes+1 {
		t.Errorf("ReadPreviewText(big.txt) = %+v", bigRes)
	}

	mustWriteFile(t, filepath.Join(root, "nul.txt"), []byte{'a', 0, 'b'})
	binRes, err := workspace.ReadPreviewText("nul.txt", gen)
	if err != nil {
		t.Fatal(err)
	}
	if binRes.Status != previewTextStatusBinary || binRes.Content != "" {
		t.Errorf("ReadPreviewText(nul.txt) = %+v", binRes)
	}

	mustWriteFile(t, filepath.Join(root, "utf16.txt"), []byte{0xFF, 0xFE, 'A', 0})
	utf16Res, err := workspace.ReadPreviewText("utf16.txt", gen)
	if err != nil {
		t.Fatal(err)
	}
	if utf16Res.Status != previewTextStatusInvalidUTF8 || utf16Res.Content != "" {
		t.Errorf("ReadPreviewText(utf16.txt) = %+v", utf16Res)
	}

	mustWriteFile(t, filepath.Join(root, "gbk.txt"), []byte{0xB0, 0xA1, 0xFF})
	gbkRes, err := workspace.ReadPreviewText("gbk.txt", gen)
	if err != nil {
		t.Fatal(err)
	}
	if gbkRes.Status != previewTextStatusInvalidUTF8 || gbkRes.Content != "" {
		t.Errorf("ReadPreviewText(gbk.txt) = %+v", gbkRes)
	}

	if _, err := workspace.ReadPreviewText("data.csv", gen+1); !errors.Is(err, errWorkspaceChange) {
		t.Errorf("ReadPreviewText(stale gen) = %v, want errWorkspaceChange", err)
	}
}

func TestCaseInsensitivePathGuardsRejectMixedCaseExcludedPaths(t *testing.T) {
	workspace, root, gen := openPreviewTestWorkspace(t)
	mustWriteFile(t, filepath.Join(root, "node_modules", "pkg", "index.js"), []byte("export {}\n"))
	mustWriteFile(t, filepath.Join(root, ".git", "config"), []byte("[core]\n"))
	mustWriteFile(t, filepath.Join(root, "Thumbs.db"), []byte("thumb"))

	for _, rel := range []string{
		"Node_Modules/pkg/index.js",
		"NODE_MODULES/pkg/index.js",
		".GIT/config",
		"thumbs.db",
		"THUMBS.DB",
		".ds_store",
		"DESKTOP.INI",
		".NICOLE-0123456789ABCDEF.TMP",
	} {
		if _, err := workspace.InspectVisibleFile(rel, gen); err == nil {
			t.Errorf("InspectVisibleFile(%q) succeeded, want error", rel)
		}
		if _, err := workspace.ReadPreviewText(rel, gen); err == nil {
			t.Errorf("ReadPreviewText(%q) succeeded, want error", rel)
		}
	}
	for _, rel := range []string{".GIT/config", "thumbs.db", ".ds_store", "DESKTOP.INI"} {
		if _, err := workspace.InspectTreeFile(rel, gen); err == nil {
			t.Errorf("InspectTreeFile(%q) succeeded, want error", rel)
		}
	}
}
