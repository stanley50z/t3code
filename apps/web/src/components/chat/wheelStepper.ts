import { useEffect, type RefObject } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

/** +1 for scrolling down, -1 for scrolling up. */
export type WheelStepDirection = -1 | 1;

const TRACKPAD_STEP_PX = 40;
const TRACKPAD_QUIET_MS = 150;
const MOUSE_NOTCH_MIN_PX = 80;

type WheelSample = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "timeStamp" | "preventDefault"
>;

/** Turns wheel input into steps: one per mouse notch, one per smooth trackpad swipe. */
export function createWheelStepper(onStep: (direction: WheelStepDirection) => void) {
  let distance = 0;
  let lastDirection = 0;
  let lastTime = Number.NEGATIVE_INFINITY;
  let trackpadLocked = false;

  return (event: WheelSample) => {
    // Pinch zoom and sideways swipes belong to the browser.
    if (event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      return;
    }
    event.preventDefault();
    const direction: WheelStepDirection = event.deltaY < 0 ? -1 : 1;
    const now = event.timeStamp;
    if (direction !== lastDirection || now - lastTime > TRACKPAD_QUIET_MS) {
      distance = 0;
      trackpadLocked = false;
    }
    lastTime = now;
    lastDirection = direction;

    // Windows Chrome reports pixel deltas of 100 or 120 for a physical wheel notch.
    if (event.deltaMode !== 0 || Math.abs(event.deltaY) >= MOUSE_NOTCH_MIN_PX) {
      distance = 0;
      onStep(direction);
      return;
    }

    if (trackpadLocked) return;
    distance += Math.abs(event.deltaY);
    if (distance < TRACKPAD_STEP_PX) return;
    trackpadLocked = true;
    distance = 0;
    onStep(direction);
  };
}

/** Attaches a non-passive wheel listener, since React's onWheel cannot prevent page scroll. */
export function useWheelStep(
  ref: RefObject<HTMLElement | null>,
  onStep: ((direction: WheelStepDirection) => void) | undefined,
  disabled = false,
) {
  const runStep = useStableCallback((direction: WheelStepDirection) => onStep?.(direction));
  const enabled = onStep !== undefined && !disabled;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native non-passive wheel listener for scroll-to-cycle
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    const stepper = createWheelStepper(runStep);
    const handleWheel = (event: WheelEvent) => stepper(event);
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [ref, enabled, runStep]);
}
