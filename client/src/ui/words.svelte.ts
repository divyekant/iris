// The words that the person typed and did not send. They stay with their thing when its page closes,
// until the person sends them or takes them out. A page load forgets them, as in the old look.
const kept: Record<string, string> = $state({});

/** The words of the thing `key`, for the field of a page (`words` of `Bar`). */
export const words = (key: string): { text: string } => ({
  get text() {
    return kept[key] ?? "";
  },
  set text(value: string) {
    kept[key] = value;
  },
});

/** True when the person began words for this thing. */
export const began = (key: string): boolean => !!kept[key]?.trim();

/** The words left, or the person does not want them. */
export const drop = (key: string): void => void delete kept[key];
