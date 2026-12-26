import { describe, expect, it } from "vite-plus/test";

import { createWheelStepper } from "./wheelStepper";

function wheel(
  deltaY: number,
  overrides: Partial<Parameters<ReturnType<typeof createWheelStepper>>[0]> = {},
) {
  let prevented = false;
  return {
    event: {
      deltaX: 0,
      deltaY,
      deltaMode: 0,
      ctrlKey: false,
      timeStamp: 0,
      preventDefault: () => {
        prevented = true;
      },
      ...overrides,
    },
    wasPrevented: () => prevented,
  };
}

describe("createWheelStepper", () => {
  it("steps down for wheel down and up for wheel up while keeping the page still", () => {
    const steps: number[] = [];
    const stepper = createWheelStepper((direction) => steps.push(direction));

    const down = wheel(120);
    stepper(down.event);
    const up = wheel(-120, { timeStamp: 100 });
    stepper(up.event);

    expect(steps).toEqual([1, -1]);
    expect(down.wasPrevented()).toBe(true);
    expect(up.wasPrevented()).toBe(true);
  });

  it("steps once per mouse notch even when notches arrive close together", () => {
    const steps: number[] = [];
    const stepper = createWheelStepper((direction) => steps.push(direction));

    for (let i = 0; i < 4; i++) {
      stepper(wheel(120, { timeStamp: i * 20 }).event);
    }

    expect(steps).toEqual([1, 1, 1, 1]);
  });

  it("moves a trackpad swipe only one level until it pauses or reverses", () => {
    const steps: number[] = [];
    const stepper = createWheelStepper((direction) => steps.push(direction));

    const deltas = [12, 15, 18, 9, 22, 30, 40, 50];
    deltas.forEach((deltaY, index) => {
      stepper(wheel(deltaY, { timeStamp: index * 16 }).event);
    });
    expect(steps).toEqual([1]);

    // Reversing direction responds immediately, before any quiet gap.
    stepper(wheel(-20, { timeStamp: 130 }).event);
    stepper(wheel(-20, { timeStamp: 146 }).event);
    expect(steps).toEqual([1, -1]);

    // After a quiet gap a fresh swipe steps again.
    stepper(wheel(20, { timeStamp: 400 }).event);
    stepper(wheel(20, { timeStamp: 420 }).event);
    expect(steps).toEqual([1, -1, 1]);
  });

  it("supports line-mode wheels and leaves pinch zoom and horizontal swipes alone", () => {
    const steps: number[] = [];
    const stepper = createWheelStepper((direction) => steps.push(direction));

    const pinch = wheel(40, { ctrlKey: true });
    stepper(pinch.event);
    const sideways = wheel(30, { deltaX: 90 });
    stepper(sideways.event);
    stepper(wheel(3, { deltaMode: 1, timeStamp: 100 }).event);

    expect(steps).toEqual([1]);
    expect(pinch.wasPrevented()).toBe(false);
    expect(sideways.wasPrevented()).toBe(false);
  });
});
