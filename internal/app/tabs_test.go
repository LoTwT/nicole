package app

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func newTestTabs(t *testing.T) (*WorkspaceTabs, string, string) {
	t.Helper()
	dir := t.TempDir()
	root := filepath.Join(dir, "notes")
	mustMkdirAll(t, root)
	filePath := filepath.Join(dir, tabsFileName)
	svc := NewWorkspaceTabs(newTabsStoreIn(filePath))
	svc.useCurrentRoot(func() string { return root })
	return svc, root, filePath
}

func jsonEqual(left, right []byte) bool {
	var l, r any
	if json.Unmarshal(left, &l) != nil || json.Unmarshal(right, &r) != nil {
		return false
	}
	return reflect.DeepEqual(l, r)
}

func TestTabsRoundTripAndEmptyDeletion(t *testing.T) {
	svc, root, filePath := newTestTabs(t)
	selection := json.RawMessage(`{"ranges":[{"anchor":3,"head":7}],"main":0}`)
	tabs := []StoredTab{
		{Kind: tabKindMarkdown, Path: "essay/README.md", Selection: selection, ScrollTopLine: 12, ScrollTopOffset: 6.5},
		{Kind: tabKindPreview, Path: "assets/cover.png", Size: 2048},
	}
	requireNoErr(t, svc.Save(root, tabs, "assets/cover.png", []string{"essay/README.md"}))

	got := must2(svc.Get(root))(t)
	requireEqual(t, got.Active, "assets/cover.png")
	requireEqual(t, len(got.Tabs), 2)
	requireTrue(t, jsonEqual(got.Tabs[0].Selection, selection), "Selection = %s", got.Tabs[0].Selection)
	requireTrue(t, got.Tabs[0].ScrollTopLine == 12 && got.Tabs[0].ScrollTopOffset == 6.5 && got.Tabs[1].Size == 2048, "tabs = %+v", got.Tabs)
	requireDeepEqual(t, got.RecentFiles, []string{"essay/README.md"})

	data := mustReadFile(t, filePath)
	requireTrue(t, len(data) > 0 && data[len(data)-1] == '\n', "missing newline")
	var stored map[string]any
	requireNoErr(t, json.Unmarshal(data, &stored))

	requireNoErr(t, svc.Save(root, nil, "", nil))
	cleared := must2(svc.Get(root))(t)
	requireTrue(t, len(cleared.Tabs) == 0 && cleared.Active == "" && !strings.Contains(mustReadText(t, filePath), root), "cleared = %+v", cleared)
}

func TestTabsRootGuardsAndSanitization(t *testing.T) {
	svc, root, filePath := newTestTabs(t)
	other := filepath.Join(filepath.Dir(root), "other")

	_, err := svc.Get(other)
	requireErrIs(t, err, errTabsRootNotCurrent)
	requireErrIs(t, svc.Save(other, nil, "", nil), errTabsRootNotCurrent)
	_, err = svc.Get("relative")
	requireErrIs(t, err, errInvalidTabsRootPath)
	_, err = NewWorkspaceTabs(newTabsStoreIn(filepath.Join(t.TempDir(), tabsFileName))).Get(root)
	requireErrIs(t, err, errTabsRootNotCurrent)

	requireNoErr(t, svc.Save(root, []StoredTab{
		{Kind: "unknown", Path: "x.md"},
		{Kind: tabKindMarkdown, Path: "../outside.md"},
		{Kind: tabKindMarkdown, Path: "/absolute.md"},
		{Kind: tabKindMarkdown, Path: `dir\file.md`},
		{Kind: tabKindMarkdown, Path: "dir:file.md"},
		{Kind: tabKindMarkdown, Path: "."},
		{Kind: tabKindMarkdown, Path: "a.md", Selection: json.RawMessage(`{not json`)},
		{Kind: tabKindMarkdown, Path: "a.md"},
		{Kind: tabKindPreview, Path: "cover.png", Size: -2, ScrollTopLine: -9},
	}, "missing.md", nil))
	got := must2(svc.Get(root))(t)
	requireTrue(t, got.Active == "" && len(got.Tabs) == 2 && got.Tabs[0].Path == "a.md" && got.Tabs[0].Selection == nil &&
		got.Tabs[1].Path == "cover.png" && got.Tabs[1].Size == 0 && got.Tabs[1].ScrollTopLine == 0, "got = %+v", got)

	recent := []string{"a.md", "../outside.md", "/absolute.md", `dir\file.md`, "dir/./file.md", "a.md"}
	for i := range maxRecentFiles + 3 {
		recent = append(recent, "note-"+string(rune('a'+i))+".md")
	}
	requireNoErr(t, svc.Save(root, nil, "", recent))
	recGot := must2(svc.Get(root))(t)
	requireTrue(t, len(recGot.Tabs) == 0 && len(recGot.RecentFiles) == maxRecentFiles &&
		recGot.RecentFiles[0] == "a.md" && recGot.RecentFiles[1] == "note-a.md", "recGot = %+v", recGot)
	for _, p := range recGot.RecentFiles {
		requireTrue(t, validStoredTabPath(p), "invalid recent path %q", p)
	}
	requireTrue(t, strings.Contains(mustReadText(t, filePath), "recentFiles"), "missing recentFiles key")

	bigSel := json.RawMessage(`"` + strings.Repeat("x", maxSelectionBytes) + `"`)
	requireNoErr(t, svc.Save(root, []StoredTab{{Kind: tabKindMarkdown, Path: "big.md", Selection: bigSel}}, "big.md", nil))
	requireTrue(t, must2(svc.Get(root))(t).Tabs[0].Selection == nil, "oversized selection kept")
}

func TestTabsCorruptBackupNullAndConcurrentSaves(t *testing.T) {
	svc, root, filePath := newTestTabs(t)
	mustWriteText(t, filePath, "{broken")
	got := must2(svc.Get(root))(t)
	requireEqual(t, len(got.Tabs), 0)
	backups := mustGlob(t, filePath+".corrupt-*")
	requireEqual(t, len(backups), 1)
	requireFileText(t, backups[0], "{broken")
	requireNoErr(t, svc.Save(root, []StoredTab{{Kind: tabKindMarkdown, Path: "a.md"}}, "a.md", nil))

	rootKey := must2(json.Marshal(root))(t)
	mustWriteText(t, filePath, `{"roots":{`+string(rootKey)+`:{"tabs":null,"active":"a.md","recentFiles":["a.md"]}}}`+"\n")
	nullGot := must2(svc.Get(root))(t)
	requireTrue(t, nullGot.Tabs != nil && len(nullGot.Tabs) == 0, "Tabs = %#v", nullGot.Tabs)
	requireDeepEqual(t, nullGot.RecentFiles, []string{"a.md"})

	mustRunConcurrent(t, 20, func(i int) error {
		p := "note-" + string(rune('a'+i)) + ".md"
		return svc.Save(root, []StoredTab{{Kind: tabKindMarkdown, Path: p}}, p, nil)
	})
	must2(svc.Get(root))(t)
}
