package app

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

const maxNativeMenuItems = 64

func appMenu(dev bool) *mygo.Menu {
	items := []*mygo.MenuItem{{Role: mygo.RoleAbout}, updater.MenuItem()}
	if runtime.GOOS == "darwin" {
		items = append(items, &mygo.MenuItem{ID: "app.settings", Label: "设置", Click: dispatchPageEvent("nicole:run-command", "app.settings")}, mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleHide}, &mygo.MenuItem{Role: mygo.RoleHideOthers}, &mygo.MenuItem{Role: mygo.RoleUnhide})
	}
	return mygo.NewMenu(menuBarItems(&mygo.MenuItem{Label: "Nicole", Submenu: append(items, mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleQuit})}, dev))
}
func menuBarItems(appMenu *mygo.MenuItem, dev bool) []*mygo.MenuItem {
	return []*mygo.MenuItem{appMenu, {Label: "文件", Submenu: fileMenuItems()}, {Role: mygo.RoleEditMenu}, {Role: mygo.RoleViewMenu, Submenu: viewMenuItems(dev)}, {Role: mygo.RoleWindowMenu, Submenu: windowMenuItems()}}
}
func fileMenuItems() []*mygo.MenuItem {
	return []*mygo.MenuItem{{Label: "关闭工作区", Click: dispatchPageEvent("nicole:run-command", "app.close-workspace")}}
}
func dispatchPageEvent(eventName, detail string) func(*mygo.MenuItem, *mygo.Window) {
	script := fmt.Sprintf(`window.dispatchEvent(new CustomEvent(%q, { detail: %q }))`, eventName, detail)
	return func(_ *mygo.MenuItem, win *mygo.Window) {
		if win == nil {
			win = mygo.FocusedWindow()
		}
		if win != nil && win.Page() != nil {
			_, _ = win.Page().Eval(script)
		}
	}
}
func customizeEditMenu(menu *mygo.Menu) {
	if menu == nil {
		return
	}
	overrides := map[mygo.MenuRole][2]string{mygo.RoleUndo: {"edit.undo", "undo"}, mygo.RoleRedo: {"edit.redo", "redo"}, mygo.RolePasteAndMatchStyle: {"edit.paste-plain", "paste-plain"}}
	for _, top := range menu.Items() {
		if top.Role == mygo.RoleEditMenu {
			for _, item := range top.Submenu {
				if ov, ok := overrides[item.Role]; ok {
					item.ID, item.Role, item.Click = ov[0], "", dispatchPageEvent("nicole:edit-command", ov[1])
				}
			}
		}
	}
}
func viewMenuItems(dev bool) (items []*mygo.MenuItem) {
	if dev {
		items = append(items, &mygo.MenuItem{Role: mygo.RoleToggleDevTools}, mygo.Separator())
	}
	return append(items, &mygo.MenuItem{Role: mygo.RoleResetZoom}, &mygo.MenuItem{Role: mygo.RoleZoomIn}, &mygo.MenuItem{Role: mygo.RoleZoomOut}, mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleToggleFullScreen})
}
func windowMenuItems() []*mygo.MenuItem {
	items := []*mygo.MenuItem{{Role: mygo.RoleMinimize}}
	if runtime.GOOS == "darwin" {
		items = append(items, &mygo.MenuItem{Role: mygo.RoleZoom}, mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleFront})
	}
	return items
}
func trimPageContextMenu(event *mygo.ContextMenuEvent, dev bool) {
	if event != nil && event.Menu != nil {
		event.Menu.Remove(mygo.ContextMenuBack, mygo.ContextMenuForward, mygo.ContextMenuReload, mygo.ContextMenuOpenLink, mygo.ContextMenuOpenLinkInNewWindow, mygo.ContextMenuDownloadLink, mygo.ContextMenuOpenImageInNewWindow, mygo.ContextMenuDownloadImage, mygo.ContextMenuCopyImageURL)
		if !dev {
			event.Menu.Remove(mygo.ContextMenuInspect)
		}
	}
}

type NativeMenuItem struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Accelerator string `json:"accelerator,omitempty"`
	Separator   bool   `json:"separator,omitempty"`
	Disabled    bool   `json:"disabled,omitempty"`
}
type NativeMenuRequest struct {
	X     int              `json:"x"`
	Y     int              `json:"y"`
	Items []NativeMenuItem `json:"items"`
}
type NativeMenu struct {
	settingsItem, undoItem, redoItem, pastePlainItem *mygo.MenuItem
}

func NewNativeMenu(menu *mygo.Menu) NativeMenu {
	if menu == nil {
		return NativeMenu{}
	}
	return NativeMenu{settingsItem: menu.ItemByID("app.settings"), undoItem: menu.ItemByID("edit.undo"), redoItem: menu.ItemByID("edit.redo"), pastePlainItem: menu.ItemByID("edit.paste-plain")}
}
func setItemAccelerator(item *mygo.MenuItem, acc string) {
	if item != nil {
		item.SetAccelerator(strings.TrimSpace(acc))
	}
}
func (m NativeMenu) SetEditAccelerators(undo, redo string) error {
	setItemAccelerator(m.undoItem, undo)
	setItemAccelerator(m.redoItem, redo)
	return nil
}
func (m NativeMenu) SetPastePlainAccelerator(acc string) error {
	setItemAccelerator(m.pastePlainItem, acc)
	return nil
}
func (m NativeMenu) SetSettingsAccelerator(acc string) error {
	if m.settingsItem == nil {
		return errors.New("menu: the Settings menu item is unavailable")
	}
	if acc = strings.TrimSpace(acc); acc == "" {
		return errors.New("menu: the Settings accelerator is empty")
	}
	m.settingsItem.SetAccelerator(acc)
	return nil
}
func (NativeMenu) PopupNativeMenu(ctx context.Context, request NativeMenuRequest) (string, error) {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return "", errors.New("menu: no window for the menu")
	}
	items, err := nativeMenuItems(request.Items)
	if err != nil {
		return "", err
	}
	menu := mygo.NewMenu(items)
	var mu sync.Mutex
	selected := ""
	for _, item := range menu.Items() {
		if id := item.ID; id != "" {
			item.Click = func(*mygo.MenuItem, *mygo.Window) { mu.Lock(); selected = id; mu.Unlock() }
		}
	}
	menu.PopupAt(win, max(request.X, 0), max(request.Y, 0))
	mu.Lock()
	defer mu.Unlock()
	return selected, nil
}
func nativeMenuItems(specs []NativeMenuItem) ([]*mygo.MenuItem, error) {
	if len(specs) == 0 || len(specs) > maxNativeMenuItems {
		return nil, fmt.Errorf("menu: invalid item count %d", len(specs))
	}
	seen, items := make(map[string]bool, len(specs)), make([]*mygo.MenuItem, 0, len(specs))
	for _, s := range specs {
		if s.Separator {
			if s.ID != "" || s.Label != "" {
				return nil, errors.New("menu: a separator cannot have an ID or label")
			}
			items = append(items, mygo.Separator())
		} else if s.ID == "" || s.Label == "" || seen[s.ID] {
			return nil, fmt.Errorf("menu: invalid or duplicate item %q", s.ID)
		} else {
			seen[s.ID], items = true, append(items, &mygo.MenuItem{ID: s.ID, Label: s.Label, Accelerator: s.Accelerator, Disabled: s.Disabled})
		}
	}
	return items, nil
}
