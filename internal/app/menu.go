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
	appItems := []*mygo.MenuItem{
		{Role: mygo.RoleAbout},
		updater.MenuItem(),
	}
	if runtime.GOOS == "darwin" {

		appItems = append(appItems, &mygo.MenuItem{
			ID:    "app.settings",
			Label: "设置",
			Click: dispatchPageEvent("nicole:run-command", "app.settings"),
		})
	}
	appItems = append(appItems, mygo.Separator())
	if runtime.GOOS == "darwin" {
		appItems = append(appItems,
			&mygo.MenuItem{Role: mygo.RoleHide},
			&mygo.MenuItem{Role: mygo.RoleHideOthers},
			&mygo.MenuItem{Role: mygo.RoleUnhide},
			mygo.Separator(),
		)
	}
	appItems = append(appItems, &mygo.MenuItem{Role: mygo.RoleQuit})

	items := menuBarItems(&mygo.MenuItem{Label: "Nicole", Submenu: appItems}, dev)
	return mygo.NewMenu(items)
}

func menuBarItems(appMenu *mygo.MenuItem, dev bool) []*mygo.MenuItem {
	return []*mygo.MenuItem{
		appMenu,
		{Label: "文件", Submenu: fileMenuItems()},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu, Submenu: viewMenuItems(dev)},
		{Role: mygo.RoleWindowMenu, Submenu: windowMenuItems()},
	}
}

func fileMenuItems() []*mygo.MenuItem {
	return []*mygo.MenuItem{
		{Label: "关闭工作区", Click: dispatchPageEvent("nicole:run-command", "app.close-workspace")},
	}
}

func dispatchPageEvent(eventName, detail string) func(*mygo.MenuItem, *mygo.Window) {
	return func(_ *mygo.MenuItem, win *mygo.Window) {
		if win == nil {
			win = mygo.FocusedWindow()
		}
		if win == nil {
			return
		}
		if page := win.Page(); page != nil {
			script := fmt.Sprintf(
				`window.dispatchEvent(new CustomEvent(%q, { detail: %q }))`,
				eventName,
				detail,
			)
			_, _ = page.Eval(script)
		}
	}
}

func customizeEditMenu(menu *mygo.Menu) {
	if menu == nil {
		return
	}
	for _, top := range menu.Items() {
		if top.Role != mygo.RoleEditMenu {
			continue
		}
		for _, item := range top.Submenu {
			switch item.Role {
			case mygo.RoleUndo:
				item.ID = "edit.undo"
				item.Role = ""
				item.Click = dispatchPageEvent("nicole:edit-command", "undo")
			case mygo.RoleRedo:
				item.ID = "edit.redo"
				item.Role = ""
				item.Click = dispatchPageEvent("nicole:edit-command", "redo")
			case mygo.RolePasteAndMatchStyle:
				item.ID = "edit.paste-plain"
				item.Role = ""
				item.Click = dispatchPageEvent("nicole:edit-command", "paste-plain")
			}
		}
	}
}

func viewMenuItems(dev bool) []*mygo.MenuItem {
	items := make([]*mygo.MenuItem, 0, 7)
	if dev {
		items = append(items,
			&mygo.MenuItem{Role: mygo.RoleToggleDevTools},
			mygo.Separator(),
		)
	}
	return append(items,
		&mygo.MenuItem{Role: mygo.RoleResetZoom},
		&mygo.MenuItem{Role: mygo.RoleZoomIn},
		&mygo.MenuItem{Role: mygo.RoleZoomOut},
		mygo.Separator(),
		&mygo.MenuItem{Role: mygo.RoleToggleFullScreen},
	)
}

func windowMenuItems() []*mygo.MenuItem {
	items := []*mygo.MenuItem{{Role: mygo.RoleMinimize}}
	if runtime.GOOS == "darwin" {
		items = append(items,
			&mygo.MenuItem{Role: mygo.RoleZoom},
			mygo.Separator(),
			&mygo.MenuItem{Role: mygo.RoleFront},
		)
	}
	return items
}

func trimPageContextMenu(event *mygo.ContextMenuEvent, dev bool) {
	if event == nil || event.Menu == nil {
		return
	}
	event.Menu.Remove(
		mygo.ContextMenuBack,
		mygo.ContextMenuForward,
		mygo.ContextMenuReload,
		mygo.ContextMenuOpenLink,
		mygo.ContextMenuOpenLinkInNewWindow,
		mygo.ContextMenuDownloadLink,
		mygo.ContextMenuOpenImageInNewWindow,
		mygo.ContextMenuDownloadImage,
		mygo.ContextMenuCopyImageURL,
	)
	if !dev {
		event.Menu.Remove(mygo.ContextMenuInspect)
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
	settingsItem   *mygo.MenuItem
	undoItem       *mygo.MenuItem
	redoItem       *mygo.MenuItem
	pastePlainItem *mygo.MenuItem
}

func NewNativeMenu(menu *mygo.Menu) NativeMenu {
	if menu == nil {
		return NativeMenu{}
	}
	return NativeMenu{
		settingsItem:   menu.ItemByID("app.settings"),
		undoItem:       menu.ItemByID("edit.undo"),
		redoItem:       menu.ItemByID("edit.redo"),
		pastePlainItem: menu.ItemByID("edit.paste-plain"),
	}
}

func (m NativeMenu) SetEditAccelerators(undo, redo string) error {
	if m.undoItem != nil {
		m.undoItem.SetAccelerator(strings.TrimSpace(undo))
	}
	if m.redoItem != nil {
		m.redoItem.SetAccelerator(strings.TrimSpace(redo))
	}
	return nil
}

func (m NativeMenu) SetPastePlainAccelerator(accelerator string) error {
	if m.pastePlainItem != nil {
		m.pastePlainItem.SetAccelerator(strings.TrimSpace(accelerator))
	}
	return nil
}

func (m NativeMenu) SetSettingsAccelerator(accelerator string) error {
	if m.settingsItem == nil {
		return errors.New("menu: the Settings menu item is unavailable")
	}
	accelerator = strings.TrimSpace(accelerator)
	if accelerator == "" {
		return errors.New("menu: the Settings accelerator is empty")
	}
	m.settingsItem.SetAccelerator(accelerator)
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
		id := item.ID
		if id == "" {
			continue
		}
		item.Click = func(*mygo.MenuItem, *mygo.Window) {
			mu.Lock()
			selected = id
			mu.Unlock()
		}
	}
	x, y := max(request.X, 0), max(request.Y, 0)
	menu.PopupAt(win, x, y)
	mu.Lock()
	defer mu.Unlock()
	return selected, nil
}

func nativeMenuItems(specs []NativeMenuItem) ([]*mygo.MenuItem, error) {
	if len(specs) == 0 {
		return nil, errors.New("menu: no items")
	}
	if len(specs) > maxNativeMenuItems {
		return nil, fmt.Errorf("menu: at most %d items", maxNativeMenuItems)
	}
	seen := make(map[string]bool, len(specs))
	items := make([]*mygo.MenuItem, 0, len(specs))
	for _, spec := range specs {
		if spec.Separator {
			if spec.ID != "" || spec.Label != "" {
				return nil, errors.New("menu: a separator cannot have an ID or label")
			}
			items = append(items, mygo.Separator())
			continue
		}
		if spec.ID == "" {
			return nil, errors.New("menu: every item needs an ID")
		}
		if seen[spec.ID] {
			return nil, fmt.Errorf("menu: duplicate item ID %q", spec.ID)
		}
		if spec.Label == "" {
			return nil, fmt.Errorf("menu: item %q has no label", spec.ID)
		}
		seen[spec.ID] = true
		items = append(items, &mygo.MenuItem{
			ID:          spec.ID,
			Label:       spec.Label,
			Accelerator: spec.Accelerator,
			Disabled:    spec.Disabled,
		})
	}
	return items, nil
}
