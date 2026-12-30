//go:build unix

package app

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestListSnippetsSkipsFIFOWithoutBlocking(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{".nicole/snippets/normal.md": "ok"})
	fifo := filepath.Join(root, ".nicole", "snippets", "pipe.md")
	makeFIFO(t, fifo)

	res := runWithFIFOTimeout(t, fifo, func() (WorkspaceSnippets, error) {
		return ws.ListSnippets(gen)
	})
	requireTrue(t, len(res.Snippets) == 1 && res.Snippets[0].Label == "normal", "snippets = %#v", res.Snippets)
	requireTrue(t, len(res.Warnings) == 1 && strings.Contains(res.Warnings[0], "pipe.md"), "warnings = %#v", res.Warnings)
}
