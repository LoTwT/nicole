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
	windowStateFile    = "window-state.json"
	mainWindowStateKey = "main"

	titleBarHeight = 40

	trafficLightX = 16
	trafficLightY = (titleBarHeight - 14) / 2
)

var defaultWindowSize = mygo.Size{Width: 1100, Height: 780}

func mainWindowOptions() mygo.WindowOptions {
	options := mygo.WindowOptions{
		Title:           "Nicole",
		Width:           defaultWindowSize.Width,
		Height:          defaultWindowSize.Height,
		MinWidth:        640,
		MinHeight:       480,
		BackgroundColor: "light-dark(#f8f8f7, #131318)",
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

type windowStateStore struct {
	filePath string
	workArea func() mygo.Rectangle
}

var _ mygo.WindowStateStore = (*windowStateStore)(nil)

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

func cursorScreenWorkArea() mygo.Rectangle {
	display := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
	if display.WorkArea.Width <= 0 || display.WorkArea.Height <= 0 {
		display = mygo.Screen.PrimaryDisplay()
	}
	return display.WorkArea
}

func (s *windowStateStore) LoadWindowStates() (map[string]mygo.WindowState, error) {
	states, err := readWindowStates(s.filePath)
	if err != nil {

		states = nil
	}
	if states == nil {
		states = map[string]mygo.WindowState{}
	}
	states[mainWindowStateKey] = centerWindow(states[mainWindowStateKey], s.workArea(), defaultWindowSize)
	return states, nil
}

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
