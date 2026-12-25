// A list or a page that you come back to stands where you left it. One that you open starts at its top.
const tops: Record<string, number> = {};

/** The next visit of `key` starts at the top. */
export const fresh = (key: string): void => void delete tops[key];

const PRESSES = ["wheel", "touchstart", "pointerdown", "keydown"];

/**
 * Keep the place of a scroll box under `key` (use it with `{@attach}`). The box has one child that holds all of its content.
 * `open`: the page that is open now. Its row is in view, because a link of a notice, another page or "Next" can open it.
 */
export const keep = (key: string, open: string | false = false) => (box: HTMLElement): (() => void) => {
  // The text can come after the box, and in parts. The box goes to its place with each part, until the first press of the person.
  let want = tops[key] ?? 0;
  // A list that you come back to stands where you left it, also when its open row is not in view there.
  let waits = !!open && Math.abs(box.scrollTop - want) < 1;
  const stop = () => ((want = 0), (waits = false));
  const back = () => {
    if (want) {
      box.scrollTop = want;
      if (box.scrollTop < want - 1) return;
      want = 0;
    }
    if (waits) box.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  };
  const save = () => {
    if (!want) tops[key] = box.scrollTop;
  };
  back();
  const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(back);
  // The child is as high as all of the content, so content of any kind that comes later is seen.
  if (box.firstElementChild) size?.observe(box.firstElementChild);
  box.addEventListener("scroll", save, { passive: true });
  for (const kind of PRESSES) window.addEventListener(kind, stop, { passive: true, capture: true });
  return () => {
    size?.disconnect();
    box.removeEventListener("scroll", save);
    for (const kind of PRESSES) window.removeEventListener(kind, stop, { capture: true });
  };
};
