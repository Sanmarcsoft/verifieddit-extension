/*
 * Keeps the verify pop-up inside the window after it resizes (#192).
 *
 * The overlay is placed when it opens, from the badge's position and the
 * frame's height at that moment. The panel then redraws (a view is chosen, a
 * section opens) and asks the page to resize the frame, which grows it
 * downward from where it was placed. Without a second look the bottom of the
 * pop-up runs below the window, the problem decision 5 of the navigation
 * strategy set out to fix.
 */

/**
 * The page-space top that keeps a frame of `height` inside the visible window.
 * A frame that already fits, or that the reader has scrolled above the window,
 * stays where it is; one that runs below moves up just far enough; one taller
 * than the window shows its top.
 */
export function fitTop (top: number, height: number, scrollY: number, innerHeight: number, margin: number): number {
  const lowestTop = scrollY + innerHeight - height - margin
  if (top <= lowestTop) return top
  return Math.max(lowestTop, scrollY + margin)
}
