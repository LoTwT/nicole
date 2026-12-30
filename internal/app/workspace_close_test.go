package app

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

type closeRecorder struct {
	emitted       []int
	emitErr       error
	destroyed     int
	confirmCalls  int
	confirmResult bool
	confirmErr    error
	afterCalls    int
	afterDelay    time.Duration
	after         func()
}

func newInstrumentedCloseWorkspace() (*Workspace, *closeRecorder) {
	ws := NewWorkspace()
	rec := &closeRecorder{}
	ws.close.emit = func(_ *mygo.Window, token int) error {
		if rec.emitErr != nil {
			return rec.emitErr
		}
		rec.emitted = append(rec.emitted, token)
		return nil
	}
	ws.close.destroy = func(*mygo.Window) { rec.destroyed++ }
	ws.close.confirm = func(_ *mygo.Window) (bool, error) {
		rec.confirmCalls++
		return rec.confirmResult, rec.confirmErr
	}
	ws.close.after = func(delay time.Duration, cb func()) {
		rec.afterCalls++
		rec.afterDelay = delay
		rec.after = cb
	}
	return ws, rec
}

func fireCloseTimeout(t *testing.T, rec *closeRecorder) {
	t.Helper()
	requireTrue(t, rec.after != nil, "close request did not schedule timeout")
	rec.after()
}

func TestWorkspaceCloseHandshake(t *testing.T) {
	t.Run("waitsForSaveThenClosesAndIgnoresWrongTokenOrStaleTimeout", func(t *testing.T) {
		ws, rec := newInstrumentedCloseWorkspace()
		requireTrue(t, ws.requestClose(nil), "requestClose = false")
		requireDeepEqual(t, rec.emitted, []int{1})
		requireTrue(t, rec.afterDelay == closeSaveTimeout && rec.after != nil, "afterDelay = %v", rec.afterDelay)

		ws.finishClose(nil, 99, true)
		requireEqual(t, rec.destroyed, 0)
		ws.finishClose(nil, 1, true)
		requireTrue(t, rec.destroyed == 1 && rec.confirmCalls == 0, "rec = %+v", rec)
		fireCloseTimeout(t, rec)
		requireEqual(t, rec.destroyed, 1)
	})

	t.Run("saveFailureConfirmedDestroys", func(t *testing.T) {
		ws, rec := newInstrumentedCloseWorkspace()
		rec.confirmResult = true
		ws.requestClose(nil)
		ws.finishClose(nil, 1, false)
		requireTrue(t, rec.confirmCalls == 1 && rec.destroyed == 1, "rec = %+v", rec)
		fireCloseTimeout(t, rec)
		requireEqual(t, rec.destroyed, 1)
	})

	t.Run("saveFailureCancelledReallowsCloseWithNewToken", func(t *testing.T) {
		ws, rec := newInstrumentedCloseWorkspace()
		rec.confirmResult = false
		ws.requestClose(nil)
		ws.finishClose(nil, 1, false)
		requireTrue(t, rec.confirmCalls == 1 && rec.destroyed == 0, "rec = %+v", rec)
		fireCloseTimeout(t, rec)
		requireEqual(t, rec.destroyed, 0)

		requireTrue(t, ws.requestClose(nil), "retry requestClose = false")
		requireTrue(t, len(rec.emitted) == 2 && rec.emitted[0] == 1 && rec.emitted[1] != 1, "emitted = %v", rec.emitted)
	})

	t.Run("timeoutDestroysAndLateAnswerIgnored", func(t *testing.T) {
		ws, rec := newInstrumentedCloseWorkspace()
		ws.requestClose(nil)
		fireCloseTimeout(t, rec)
		requireEqual(t, rec.destroyed, 1)
		ws.finishClose(nil, 1, true)
		requireTrue(t, rec.destroyed == 1 && rec.confirmCalls == 0, "rec = %+v", rec)
	})

	t.Run("repeatedRequestsEmitOneEventAndErrorsDoNotTrap", func(t *testing.T) {
		ws, rec := newInstrumentedCloseWorkspace()
		requireTrue(t, ws.requestClose(nil) && ws.requestClose(nil), "requestClose failed")
		requireDeepEqual(t, rec.emitted, []int{1})
		requireEqual(t, rec.afterCalls, 1)

		failWS, failRec := newInstrumentedCloseWorkspace()
		failRec.emitErr = errors.New("page is gone")
		requireTrue(t, !failWS.requestClose(nil) && failRec.afterCalls == 0 && failRec.destroyed == 0, "failRec = %+v", failRec)

		errWS, errRec := newInstrumentedCloseWorkspace()
		errRec.confirmErr = errors.New("dialog unavailable")
		errWS.requestClose(nil)
		errWS.finishClose(nil, 1, false)
		requireTrue(t, errRec.destroyed == 0 && errWS.requestClose(nil), "errRec = %+v", errRec)
	})
}
