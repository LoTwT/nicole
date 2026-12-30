package app

import (
	"bytes"
	"io/fs"
	"path/filepath"
	"runtime"
	"testing"
)

func TestClassifyWorkspacePreviewKindAndCredentialGuard(t *testing.T) {
	for _, tc := range []struct{ path, want string }{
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
	} {
		requireEqual(t, classifyWorkspacePreviewKind(tc.path), tc.want)
	}
}

func TestInspectVisibleAndTreeFilePoliciesAndSymlinkOracle(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{
		"docs/spec.pdf":           "%PDF-1.7",
		"src/app.js":              "console.log(1)\n",
		".vscode/tasks.json":      "{}\n",
		"node_modules/pkg/cli.js": "x\n",
		"docs/sub/":               "",
	})

	pdfInfo := must2(ws.InspectVisibleFile("docs/spec.pdf", gen))(t)
	requireTrue(t, pdfInfo.PreviewKind == previewKindNone && pdfInfo.OpenPolicy == openPolicyDirect && pdfInfo.Size == 8, "pdf = %+v", pdfInfo)

	jsInfo := must2(ws.InspectVisibleFile("src/app.js", gen))(t)
	requireTrue(t, jsInfo.PreviewKind == previewKindText && jsInfo.OpenPolicy == openPolicyBlocked, "js = %+v", jsInfo)

	for rel, want := range map[string]error{
		".vscode/tasks.json":      errIgnoredFolder,
		"node_modules/pkg/cli.js": errIgnoredFolder,
		"docs/sub":                errNotRegular,
		"docs/missing.pdf":        fs.ErrNotExist,
	} {
		_, err := ws.InspectVisibleFile(rel, gen)
		requireErrIs(t, err, want)
	}

	hiddenInfo := must2(ws.InspectTreeFile(".vscode/tasks.json", gen))(t)
	requireTrue(t, hiddenInfo.PreviewKind == previewKindNone && hiddenInfo.OpenPolicy == openPolicyDirect, "hidden = %+v", hiddenInfo)
	nmInfo := must2(ws.InspectTreeFile("node_modules/pkg/cli.js", gen))(t)
	requireTrue(t, nmInfo.PreviewKind == previewKindNone && nmInfo.OpenPolicy == openPolicyBlocked, "nm = %+v", nmInfo)

	entries := must2(ws.ListDirectory("src"))(t).Entries
	requireTrue(t, len(entries) == 1 && entries[0].PreviewKind == previewKindText && entries[0].OpenPolicy == openPolicyBlocked, "src = %+v", entries)

	if runtime.GOOS != "windows" {
		outsideDir := t.TempDir()
		existingOutside := filepath.Join(outsideDir, "secret.txt")
		mustWriteText(t, existingOutside, "secret")
		mustSymlink(t, existingOutside, filepath.Join(root, "link-existing.txt"))
		mustSymlink(t, filepath.Join(outsideDir, "does-not-exist.txt"), filepath.Join(root, "link-missing.txt"))

		_, errExisting := ws.InspectVisibleFile("link-existing.txt", gen)
		_, errMissing := ws.InspectVisibleFile("link-missing.txt", gen)
		requireErrIs(t, errExisting, errSymlinkEntry)
		requireErrIs(t, errMissing, errSymlinkEntry)

		execScript := filepath.Join(root, "run.txt")
		mustWriteText(t, execScript, "echo hi\n")
		mustChmod(t, execScript, 0o755)
		requireEqual(t, must2(ws.InspectVisibleFile("run.txt", gen))(t).OpenPolicy, openPolicyConfirm)
	}
}

func TestReadPreviewTextFormatsLimitsEncodingsAndCaseGuards(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{
		".gitignore":                "dist/\n",
		".env":                      "API_KEY=secret\n",
		"node_modules/pkg/index.js": "export {}\n",
		".git/config":               "[core]\n",
		"Thumbs.db":                 "thumb",
	})
	mustWriteFile(t, filepath.Join(root, "data.csv"), append([]byte{0xEF, 0xBB, 0xBF}, []byte("a,b\r\n1,2\r3,4")...))
	mustWriteFile(t, filepath.Join(root, "big.txt"), bytes.Repeat([]byte("a"), int(maxPreviewTextBytes)+1))
	mustWriteFile(t, filepath.Join(root, "nul.txt"), []byte{'a', 0, 'b'})
	mustWriteFile(t, filepath.Join(root, "utf16.txt"), []byte{0xFF, 0xFE, 'A', 0})
	mustWriteFile(t, filepath.Join(root, "gbk.txt"), []byte{0xB0, 0xA1, 0xFF})

	csvRes := must2(ws.ReadPreviewText("data.csv", gen))(t)
	requireTrue(t, csvRes.Status == previewTextStatusOK && csvRes.Content == "a,b\n1,2\n3,4" && csvRes.OpenPolicy == openPolicyDirect, "csv = %+v", csvRes)

	dotRes := must2(ws.ReadPreviewText(".gitignore", gen))(t)
	requireTrue(t, dotRes.Status == previewTextStatusOK && dotRes.Content == "dist/\n", "dot = %+v", dotRes)

	for _, tc := range []struct {
		rel, status string
		wantSize    int64
	}{
		{".env", previewTextStatusUnsupported, 0},
		{"big.txt", previewTextStatusTooLarge, maxPreviewTextBytes + 1},
		{"nul.txt", previewTextStatusBinary, 0},
		{"utf16.txt", previewTextStatusInvalidUTF8, 0},
		{"gbk.txt", previewTextStatusInvalidUTF8, 0},
	} {
		res := must2(ws.ReadPreviewText(tc.rel, gen))(t)
		requireTrue(t, res.Status == tc.status && res.Content == "" && (tc.wantSize == 0 || res.Size == tc.wantSize), "%s = %+v", tc.rel, res)
	}

	_, err := ws.ReadPreviewText("data.csv", gen+1)
	requireErrIs(t, err, errWorkspaceChange)

	for _, rel := range []string{
		"Node_Modules/pkg/index.js", "NODE_MODULES/pkg/index.js", ".GIT/config",
		"thumbs.db", "THUMBS.DB", ".ds_store", "DESKTOP.INI", ".NICOLE-0123456789ABCDEF.TMP",
	} {
		_, err := ws.InspectVisibleFile(rel, gen)
		requireErr(t, err)
		_, err = ws.ReadPreviewText(rel, gen)
		requireErr(t, err)
	}
	for _, rel := range []string{".GIT/config", "thumbs.db", ".ds_store", "DESKTOP.INI"} {
		_, err := ws.InspectTreeFile(rel, gen)
		requireErr(t, err)
	}
}
