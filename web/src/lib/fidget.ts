// Builds the gesture burst behind the prototype's "Fidget" control: about a second
// of fast, contradictory swipes with stray pinches and a back. It stands in for the
// input a wearer produces when overstimulated.
//
// The first pinch comes early, in the middle of the burst, on whatever reply the
// swipes before it happened to highlight. That is the hard case for the guard: at
// the moment of the pinch only a few events have happened, and the rest of the burst
// follows it. If nothing was highlighted at that point the pinch does nothing and
// the last pinch, which always lands on a reply, is the one that gets checked.

import { SLOT_DIRECTIONS, type GestureType, type SwipeDirection } from "./types";

export type FidgetStep = {
  /** Milliseconds to wait after the previous step. */
  delay: number;
  type: GestureType;
  direction: SwipeDirection | null;
};

/**
 * `available` lists the slots that currently hold a reply. The last swipe lands on
 * one of them so the final pinch always has something to confirm.
 */
export function makeFidgetBurst(available: number[], random: () => number = Math.random): FidgetStep[] {
  const gap = () => 60 + Math.round(random() * 90);
  const swipe = (direction: SwipeDirection): FidgetStep => ({ delay: gap(), type: "swipe", direction });
  const target = available.length > 0 ? available[Math.floor(random() * available.length)]! : 0;
  const last = SLOT_DIRECTIONS[target] ?? "up";

  return [
    { ...swipe("left"), delay: 0 },
    swipe("right"),
    swipe("left"),
    { delay: gap(), type: "pinch", direction: null },
    swipe("up"),
    swipe("down"),
    { delay: gap(), type: "back", direction: null },
    swipe("right"),
    swipe("left"),
    swipe(last),
    { delay: gap(), type: "pinch", direction: null },
  ];
}
