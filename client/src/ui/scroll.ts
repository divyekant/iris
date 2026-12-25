// A list or a page that you come back to stands where you left it. One that you open starts at its top.
const tops: Record<string, number> = {};

/** The next visit of `key` starts at the top. */
export const fresh = (key: string): void => void delete tops[key];

/** Keep the place of a scroll box under `key` (use it with `{@attach}`). The box has one child that holds all of its content. */
export const keep = (key: string) => (box: HTMLElement): (() => void) => {
  // The text can come after the box. Go to the place as soon as the box is long enough, until the person scrolls.
  let want = tops[key] ?? 0;
  const stop = () => (want = 0);
  const back = () => {
    if (!want) return;
    box.scrollTop = want;
    if (box.scrollTop >= want - 1) stop();
  };
  const save = () => {
    if (!want) tops[key] = box.scrollTop;
  };
  back();
  const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(back);
  // The child is as high as all of the content, so content of any kind that comes later is seen.
  if (box.firstElementChild) size?.observe(box.firstElementChild);
  box.addEventListener("scroll", save, { passive: true });
  for (const kind of ["wheel", "touchstart", "keydown"]) box.addEventListener(kind, stop, { passive: true });
  return () => {
    size?.disconnect();
    box.removeEventListener("scroll", save);
    for (const kind of ["wheel", "touchstart", "keydown"]) box.removeEventListener(kind, stop);
  };
};
