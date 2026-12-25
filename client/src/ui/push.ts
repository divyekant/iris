// What a push of a row of the brief does on the phone: the same answers as the buttons of its page. A row says no more
// than the brief, so a push names the mails that the brief knows. The engine refuses it when another one came.
import { first, type Verb } from "../act";
import { access } from "../access.svelte.ts";
import { doneNotice } from "../notices";
import { answer, bring, decide, later, reopenNotice, rest, takeBack, undecide, type Made } from "./answer.svelte.ts";
import type { GroupName, Thing } from "./brief";
import { tell } from "./notice.svelte.ts";
import type { Push } from "./parts/types";
import { skip, unskip } from "./places/Bundle.svelte";
import { backOn } from "./say";

/**
 * Gives the answer to the engine. `made`: what the engine said, for the page of the thing, which has the same way back.
 * `back`: the way back of this one step. Undefined: there is none, for example because the engine had this answer already.
 */
type Work = () => Promise<{ made: Made; back?: Back }>;
type Back = () => Promise<unknown>;

/** `body`: `seen` for a thing to do, and the day of Later. The engine gives the entry of this answer, so Undo never takes back another one. */
const verb = (id: string, name: Verb, body?: object): Work => async () => {
  const made = await decide(id, name, body);
  const { entry, changed } = made;
  return { made, back: changed && entry ? () => undecide(id, entry) : undefined };
};
/** Later, and Done on a conversation. The engine has a record of each, so Undo never takes back what another window set aside. */
const aside = (id: string, work: () => Promise<{ record: number | null }>): Work => async () => {
  const made = await work();
  const { record } = made;
  return { made, back: record === null ? undefined : () => bring(id, record) };
};

const isMail = (id: string) => id.startsWith("m-");
function done({ id, holds = [], takes }: Thing, kind: string): Work | undefined {
  if (kind === "c-") return verb(id, "close", { seen: holds.filter(isMail) });
  if (kind === "s-") return verb(id, "dismiss");
  if (kind === "f-") return verb(id, "skip");
  if (kind === "n-") return async () => {
    const made = await doneNotice(id);
    return { made, back: made.changed ? () => reopenNotice(id) : undefined };
  };
  if (kind === "v-") return aside(id, () => rest(id, holds.filter(isMail)));
  // Done takes only what asks nothing from the person. A bundle with only alerts and tasks has no such step.
  if (takes)
    return async () => {
      const changeset = await skip(id.slice("bundle/".length), takes);
      return { made: { changeset }, back: () => unskip(changeset) };
    };
  return undefined;
}

/** What a push of the row of `thing` does. Undefined: the row does not move. */
export function push(thing: Thing, group: GroupName): Push | undefined {
  const { id, title, holds = [] } = thing;
  const kind = /^(?:bundle\/|[a-z]+-)/.exec(id)?.[0] ?? "";
  if (group === "Later" || !["c-", "v-", "p-", "s-", "n-", "f-", "bundle/"].includes(kind)) return undefined;
  const step = (work: Work, said: string, as: { is: string; day?: string }) => {
    let back: Back | undefined;
    const act = async () => {
      const did = await work();
      back = did.back;
      return did.made;
    };
    const end = answer(id, said, undefined, act, as.day ? "later" : "done", as, holds.filter((h) => /^[nw]-/.test(h)));
    // Iris says it when the engine has it, so Undo never comes too early. A step that fails says so by itself. The row
    // of the push knows this end too (`Row.svelte`).
    return end?.then(() => tell({ text: said, about: title, undo: back && (() => takeBack(id, undefined, back!)) }), () => {});
  };
  // A new person needs a yes or a no.
  const end = kind === "p-" ? undefined : done(thing, kind);
  const wait = () => {
    const day = first(new Date(), access.zone);
    return step(kind === "c-" ? verb(id, "defer", { seen: holds.filter(isMail), date: day }) : aside(id, () => later(id, day, holds.filter(isMail))), backOn(day), { is: "later", day });
  };
  const waits = ["c-", "v-", "p-"].includes(kind);
  // With no step to a side at all, the row does not move.
  if (!end && !waits) return undefined;
  return { done: end && (() => step(end, "Done", { is: kind === "v-" ? "rest" : "close" })), later: waits ? wait : undefined };
}
