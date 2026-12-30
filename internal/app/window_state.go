package app

import (
	"runtime"

	"github.com/egoist/mygo"
)

const (
	windowStateFile, mainWindowStateKey          = "window-state.json", "main"
	titleBarHeight, trafficLightX, trafficLightY = 40, 16, (40 - 14) / 2
)

var defaultWindowSize = mygo.Size{Width: 1100, Height: 780}

func mainWindowOptions() mygo.WindowOptions {
	opts := mygo.WindowOptions{
		Title: "Nicole", Width: defaultWindowSize.Width, Height: defaultWindowSize.Height,
		MinWidth: 640, MinHeight: 480, BackgroundColor: "light-dark(#f8f8f7, #131318)",
		StateKey: mainWindowStateKey, URL: "/", TitleBarStyle: mygo.TitleBarHidden, TitleBarHeight: titleBarHeight,
	}
	if runtime.GOOS == "darwin" {
		opts.TrafficLightPosition = &mygo.Point{X: trafficLightX, Y: trafficLightY}
	}
	return opts
}

type windowStateStore struct {
	filePath string
	workArea func() mygo.Rectangle
}

func startupWindowStateStore() (*windowStateStore, error) {
	filePath, err := startupUserDataPath(windowStateFile)
	if err != nil {
		return nil, err
	}
	return &windowStateStore{filePath: filePath, workArea: func() mygo.Rectangle {
		d := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
		if d.WorkArea.Width <= 0 || d.WorkArea.Height <= 0 {
			d = mygo.Screen.PrimaryDisplay()
		}
		return d.WorkArea
	}}, nil
}

func (s *windowStateStore) LoadWindowStates() (map[string]mygo.WindowState, error) {
	states, err := readWindowStates(s.filePath)
	if err != nil || states == nil {
		states = map[string]mygo.WindowState{}
	}
	states[mainWindowStateKey] = centerWindow(states[mainWindowStateKey], s.workArea(), defaultWindowSize)
	return states, nil
}
func (s *windowStateStore) SaveWindowStates(states map[string]mygo.WindowState) error {
	return writeJSONFileAtomic(s.filePath, states)
}
func readWindowStates(filePath string) (map[string]mygo.WindowState, error) {
	states, _, err := readJSONFileWithBackup[map[string]mygo.WindowState]("window-state", filePath)
	return states, err
}

func centerWindow(saved mygo.WindowState, area mygo.Rectangle, fallback mygo.Size) mygo.WindowState {
	w, h := saved.Width, saved.Height
	if w <= 0 || h <= 0 {
		w, h = fallback.Width, fallback.Height
	}
	if area.Width > 0 {
		w = min(w, area.Width)
	}
	if area.Height > 0 {
		h = min(h, area.Height)
	}
	saved.Width, saved.Height, saved.X, saved.Y = w, h, area.X+max(area.Width-w, 0)/2, area.Y+max(area.Height-h, 0)/2
	return saved
}
