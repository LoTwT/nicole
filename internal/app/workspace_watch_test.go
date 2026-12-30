package app

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestIgnoreWatchEntryKeepsNonMarkdownFiles(t *testing.T) {
	for _, tc := range []struct {
		path        string
		isDir, want bool
	}{
		{".git", true, true},
		{".obsidian", true, true},
		{"docs/node_modules", true, true},
		{"node_modules/pkg", true, false},
		{".nicole-0123456789abcdef.tmp", false, true},
		{"docs/.nicole-0123456789abcdef.tmp", false, true},
		{".DS_Store", false, true},
		{"Thumbs.db", false, true},
		{"desktop.ini", false, true},
		{".draft.md", false, false},
		{"notes.md", false, false},
		{"image.png", false, false},
		{"document.pdf", false, false},
		{"node_modules", false, false},
	} {
		requireEqual(t, ignoreWatchEntry(tc.path, tc.isDir), tc.want)
	}
}

func TestSelfWritesLifecycleAndWatchGuards(t *testing.T) {
	root := t.TempDir()
	writes := newSelfWrites()
	now := time.Now()
	writes.now = func() time.Time { return now }

	notePath := filepath.Join(root, "note.md")
	mustWriteText(t, notePath, "written")
	writes.record("note.md", []byte("written"))

	for _, op := range []mygo.FileOp{mygo.FileWrite, mygo.FileCreate} {
		requireTrue(t, writes.suppress(root, mygo.FileEvent{Op: op, Path: "note.md"}), "want suppress(%s)=true", op)
	}
	for _, op := range []mygo.FileOp{mygo.FileRemove, mygo.FileRename, mygo.FileHint} {
		requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: op, Path: "note.md"}), "want suppress(%s)=false", op)
	}
	requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: mygo.FileWrite, Path: "note.md", IsDir: true}), "suppressed dir")
	requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: mygo.FileWrite, Path: "other.md"}), "suppressed unwritten path")

	mustWriteText(t, notePath, "external")
	requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: mygo.FileWrite, Path: "note.md"}), "hid external edit")

	mustWriteText(t, notePath, "x")
	writes.record("note.md", []byte("x"))
	now = now.Add(selfWriteWindow + time.Second)
	requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: mygo.FileWrite, Path: "note.md"}), "hid expired write")

	writes.record("new.md", []byte("new"))
	_, oldOK := writes.records["note.md"]
	_, newOK := writes.records["new.md"]
	requireTrue(t, !oldOK && newOK, "prune failed: %+v", writes.records)

	writes.record("note.md", []byte("x"))
	writes.forget("note.md")
	requireTrue(t, !writes.suppress(root, mygo.FileEvent{Op: mygo.FileWrite, Path: "note.md"}), "suppressed forgotten write")

	ws, wsRoot, gen := newTestWorkspace(t, map[string]string{"note.md": "old"})
	requireNoErr(t, ws.WriteFile("note.md", "new", gen))
	requireTrue(t, ws.writes.suppress(wsRoot, mygo.FileEvent{Op: mygo.FileWrite, Path: "note.md"}), "WriteFile did not record self-write")

	var parts *mygo.Channel[FileWatchPart]
	requireErrIs(t, ws.Watch(context.Background(), gen-1, parts), errWorkspaceChange)
	requireErr(t, ws.Watch(context.Background(), gen, parts))
	requireErrIs(t, NewWorkspace().Watch(context.Background(), 1, parts), errNoWorkspace)
}
