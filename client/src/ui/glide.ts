// The two moves that all motion of Iris is made of: a part glides to its place, or it leaves.

/** fast: an answer to a press, and what leaves. move: a thing finds its new place. far: a page crosses the screen. */
export const TIME = { fast: 120, move: 200, far: 400 };
const EASE = "cubic-bezier(.32,.72,0,1)";
/** A new part waits until the old one is almost gone, so two texts never stand on top of each other. */
export const AFTER: KeyframeAnimationOptions = { delay: 60, fill: "backwards" };

/** False when the person asked the computer for less motion, and where nothing can move (a test without a browser). */
export const moves = (): boolean => typeof matchMedia === "function" && typeof document.body.animate === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Move a part from its old look to its new one. */
export function glide(el: Element | null | undefined, from: Keyframe, to: Keyframe, ms = TIME.move, more?: KeyframeAnimationOptions): Animation | null {
  return el && moves() ? el.animate([from, to], { duration: ms, easing: EASE, ...more }) : null;
}

export const SHOWN: Keyframe = { opacity: 1, transform: "none" };
/** A part that comes in at its place. */
export const appear = (el: Element | null | undefined, ms = TIME.move, more?: KeyframeAnimationOptions) => glide(el, { opacity: 0 }, { opacity: 1 }, ms, more);
/** A part that finds its new place from `x`, `y` px away. */
export const slide = (el: Element, x: number, y: number, ms = TIME.move, more?: KeyframeAnimationOptions) => glide(el, { transform: `translate(${x}px, ${y}px)` }, { transform: "none" }, ms, more);

/** Where a part stands in the window. */
export type Spot = { left: number; top: number; right: number; bottom: number; width: number; height: number };
export const spot = (el: Element | null | undefined): Spot | null => {
  if (!el) return null;
  const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
};

/**
 * A part that is gone from the page leaves as a picture of itself: nobody can press it, a screen
 * reader does not read it, and it goes away by itself. `node` must be out of the page, or a copy.
 */
export function leave(node: HTMLElement, at: Spot | null, box: Element | null, to: Keyframe, ms = TIME.fast, from: Keyframe = SHOWN): void {
  if (!at?.width || !box || !moves()) return;
  const ghost = document.createElement("div");
  const over = box.getBoundingClientRect();
  ghost.className = "ghost";
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  // The bar of the phone grows at its top edge, so its parts hold on to the bottom.
  const y = box.matches(".dock") ? `bottom:${over.bottom - at.bottom}px` : `top:${at.top - over.top + box.scrollTop}px`;
  ghost.style.cssText = `left:${at.left - over.left + box.scrollLeft}px;${y};width:${at.width}px;height:${at.height}px`;
  // A second element with the same key, ID or group of radio buttons changes the real one.
  for (const el of [node, ...node.querySelectorAll("[id], [name], [data-k], [role]")]) for (const name of ["id", "name", "data-k", "role"]) el.removeAttribute(name);
  Object.assign(node.style, { position: "relative", inset: "auto", width: "100%", maxWidth: "none", height: "100%", margin: "0", transform: "none" });
  ghost.append(node);
  pass(ghost, box, from, to, ms);
}

/** Put `ghost` in `box` until its motion ends. A motion that fails leaves nothing behind. */
export function pass(ghost: HTMLElement, box: Element, from: Keyframe, to: Keyframe, ms: number): void {
  box.append(ghost);
  try {
    const run = ghost.animate([from, to], { duration: ms, easing: EASE, fill: "forwards" });
    run.onfinish = run.oncancel = () => ghost.remove();
  } catch (e) {
    ghost.remove();
    throw e;
  }
}
