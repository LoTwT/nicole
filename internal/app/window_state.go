package app

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"runtime"

	"github.com/egoist/mygo"
)

const (
	// windowStateFile is MyGo's own window state file; keeping its name and
	// format preserves the size remembered by earlier versions.
	windowStateFile    = "window-state.json"
	mainWindowStateKey = "main"

	// titleBarHeight is the height of the page's own top bar. It is the same
	// in full screen: MyGo's --mygo-titlebar-height becomes 0px there, so the
	// page must not follow that variable.
	titleBarHeight = 40

	// macOS traffic lights: a 14px button centered in the 40px bar, with its
	// left edge on the sidebar's 16px inset.
	trafficLightX = 16
	trafficLightY = (titleBarHeight - 14) / 2
)

// defaultWindowSize is used until a window size has been saved.
var defaultWindowSize = mygo.Size{Width: 1100, Height: 780}

// mainWindowOptions describes the single window: the page draws the title bar
// itself, under the window controls, and the top bar is titleBarHeight tall.
func mainWindowOptions() mygo.WindowOptions {
	options := mygo.WindowOptions{
		Title:           "Nicole",
		Width:           defaultWindowSize.Width,
		Height:          defaultWindowSize.Height,
		MinWidth:        640,
		MinHeight:       480,
		BackgroundColor: "light-dark(#f8f8f7, #131318)", // the page's surface canvas
		StateKey:        mainWindowStateKey,
		URL:             "/",
		TitleBarStyle:   mygo.TitleBarHidden,
		TitleBarHeight:  titleBarHeight,
	}
	if runtime.GOOS == "darwin" {
		options.TrafficLightPosition = &mygo.Point{X: trafficLightX, Y: trafficLightY}
	}
	return options
}

// windowStateStore reads and writes window states in window-state.json under
// PathUserData, as MyGo's default store does. Unlike the default store, it
// ignores the saved position and centers the window on the display under the
// pointer at launch, keeping the saved size limited to that display's work
// area. MyGo still records and saves the window's real size and position.
type windowStateStore struct {
	filePath string
	workArea func() mygo.Rectangle
}

var _ mygo.WindowStateStore = (*windowStateStore)(nil)

// startupWindowStateStore returns the store main uses. MyGo's client-generation
// run gets a path that is never read or created.
func startupWindowStateStore() (*windowStateStore, error) {
	filePath, err := startupUserDataPath(windowStateFile)
	if err != nil {
		return nil, err
	}
	return &windowStateStore{
		filePath: filePath,
		workArea: cursorScreenWorkArea,
	}, nil
}

// cursorScreenWorkArea is the usable area of the display with the pointer.
func cursorScreenWorkArea() mygo.Rectangle {
	display := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
	if display.WorkArea.Width <= 0 || display.WorkArea.Height <= 0 {
		display = mygo.Screen.PrimaryDisplay()
	}
	return display.WorkArea
}

// LoadWindowStates centers the main window on the display with the pointer,
// with the saved size when there is one and the default size otherwise.
func (s *windowStateStore) LoadWindowStates() (map[string]mygo.WindowState, error) {
	states, err := readWindowStates(s.filePath)
	if err != nil {
		// A damaged state file loses the saved size, not the centering.
		states = nil
	}
	if states == nil {
		states = map[string]mygo.WindowState{}
	}
	states[mainWindowStateKey] = centerWindow(states[mainWindowStateKey], s.workArea(), defaultWindowSize)
	return states, nil
}

// SaveWindowStates writes the states in one rename, like the default store,
// retrying while Windows reports the file in use.
func (s *windowStateStore) SaveWindowStates(states map[string]mygo.WindowState) error {
	data, err := json.MarshalIndent(states, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomicAbs(s.filePath, data)
}

func readWindowStates(filePath string) (map[string]mygo.WindowState, error) {
	data, err := os.ReadFile(filePath)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var states map[string]mygo.WindowState
	if err := json.Unmarshal(data, &states); err != nil {
		return nil, err
	}
	return states, nil
}

// centerWindow keeps the saved size, or the default size when none was
// saved, limits it to the work area, and centers it there. The saved
// position is deliberately not used: the window opens where the user is
// looking now, not on the display it was last on.
func centerWindow(saved mygo.WindowState, area mygo.Rectangle, fallback mygo.Size) mygo.WindowState {
	width, height := saved.Width, saved.Height
	if width <= 0 || height <= 0 {
		width, height = fallback.Width, fallback.Height
	}
	if area.Width > 0 {
		width = min(width, area.Width)
	}
	if area.Height > 0 {
		height = min(height, area.Height)
	}
	saved.Width, saved.Height = width, height
	saved.X = area.X + max(area.Width-width, 0)/2
	saved.Y = area.Y + max(area.Height-height, 0)/2
	return saved
}
