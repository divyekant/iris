// One finger on the phone. A push to the side or a pull down moves a part together with the finger,
// and the part goes on from there when the finger leaves. Each push has a button that does the same.

/** `x`: a push to the side. `y`: a pull down. */
export type Way = "x" | "y";
export type Hand = {
  /** The ways that the finger can go from the part that it touches: `x`, `y`, `xy`, or nothing. */
  can?: (touched: Element) => string;
  /** The finger is `by` px away from where it began. Left is less than 0. */
  move: (way: Way, by: number) => void;
  /** The finger left the screen. `by` is 0 when the push does not count. */
  end: (way: Way, by: number) => void;
};

/** The browser goes back and on with a push from the side of the window. */
const EDGE = 24;
/** A finger that shakes does not push. */
const STILL = 8;

/** Follow the finger over a part (use it with `{@attach}`). The part has `touch-action: pan-y pinch-zoom`, so the browser still scrolls it up and down. */
export const hand = ({ can = () => "x", move, end }: Hand) => (part: HTMLElement): (() => void) => {
  let at: { x: number; y: number; can: string; way?: Way; by: number } | null = null;
  function stop(by: number): void {
    const last = at;
    at = null;
    if (last?.way) end(last.way, by);
  }
  function touchstart(e: TouchEvent): void {
    // A second finger zooms.
    if (e.touches.length > 1) return stop(0);
    const { clientX: x, clientY: y } = e.touches[0]!;
    at = x < EDGE || x > innerWidth - EDGE ? null : { x, y, can: can(e.target as Element), by: 0 };
  }
  function touchmove(e: TouchEvent): void {
    if (!at) return;
    if (e.touches.length > 1) return stop(0);
    const x = e.touches[0]!.clientX - at.x;
    const y = e.touches[0]!.clientY - at.y;
    if (!at.way) {
      if (Math.abs(x) > STILL && Math.abs(x) > Math.abs(y) * 1.3) at.way = "x";
      else if (Math.abs(y) > STILL) at.way = "y";
      else return;
      // The page scrolls, or this part does not go that way.
      if (!at.can.includes(at.way) || y < 0 && at.way === "y" || !e.cancelable) return void (at = null);
    }
    e.preventDefault();
    at.by = at.way === "x" ? x : Math.max(0, y);
    move(at.way, at.by);
  }
  const touchend = (e: TouchEvent) => stop(e.touches.length ? 0 : (at?.by ?? 0));
  const touchcancel = () => stop(0);
  const all = { touchstart, touchmove, touchend, touchcancel };
  for (const [kind, act] of Object.entries(all)) part.addEventListener(kind, act as EventListener, { passive: kind !== "touchmove" });
  return () => {
    for (const [kind, act] of Object.entries(all)) part.removeEventListener(kind, act as EventListener);
  };
};
