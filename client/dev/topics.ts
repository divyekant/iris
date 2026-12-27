// Fixtures: the changes of a topic (POST /api/matters…), as the engine answers.
import { items, lease, matters, matterViews, members } from "./fixtures.ts";
import { later, takeBack } from "./fixtures.ts";
import { kept } from "./records.ts";
import type { Item, Matter, MatterView } from "../src/api";

const ALL = [...items, ...kept, lease];
const LIVE = (id: string) => ALL.find((i) => i.id === id);
const inside = (view: MatterView) => [...view.items.commitment, ...view.items.conversation, ...view.items.record, ...(view.items.signal ?? [])];
/** Each thing names the topic of the person that has it, so the answer about the thing and the answer about the topic agree. */
function agree(): void {
  const topic = new Map(matters.confirmed.flatMap(({ id }) => inside(matterViews[id]).map((i) => [i.id, id])));
  for (const i of [...ALL, ...Object.values(matterViews).flatMap((view) => [...inside(view), ...(view.additions ?? [])])]) i.matter = topic.get(i.id) ?? null;
}
agree();
/** The IDs of all things that a topic ever had. The engine keeps a deleted topic that had two or more. */
const had: Record<string, Set<string>> = Object.fromEntries(Object.values(matterViews).map((view) => [view.matter.id, new Set(view.matter.items)]));
let made = 900;
const no = (code: number, error: string): [number, unknown] => [code, { error }];

/** Each answer to a suggested topic: the topic before it, and after it. An edit makes a new one. */
type Answer = { n: number; id: string; before: MatterView; after: MatterView; back: boolean };
const answers: Answer[] = [];
const free = ({ id, before }: Answer) => ![...matters.proposed, ...matters.confirmed].some((m) => m.id !== id && m.items.some((item) => before.matter.items.includes(item)));
const canReopen = (a: Answer) => !a.back && matterViews[a.id] === a.after && free(a);
function answered(before: MatterView, after: MatterView): MatterView {
  const { id } = before.matter;
  const a: Answer = { n: answers.length + 1, id, before, after, back: false };
  answers.push(a);
  later.end(id);
  const decision = after.matter.status === "confirmed" ? "accept" : "decline";
  later.record(() => {
    const now = matterViews[id]?.matter;
    return a.back ? null : { kind: "topic", decision, id: now ? id : null, title: now?.title ?? null, count: 1, until: null, undone: decision === "accept" && now?.status !== "confirmed", undo: canReopen(a) ? takeBack(`/api/matters/${id}/reopen`, a.n) : null };
  });
  return after;
}

type Body = { title?: string; items?: string[]; add?: string[]; remove?: string[]; decision?: number };
/** The body of a request, or undefined when it has another shape. */
function read(text: string): Body | undefined {
  try {
    const body = JSON.parse(text || "{}");
    if (typeof body !== "object" || !body || Array.isArray(body)) return;
    const lists = [body.items, body.add, body.remove].every((list) => list === undefined || (Array.isArray(list) && list.every((id) => typeof id === "string")));
    if (lists && (body.title === undefined || typeof body.title === "string")) return body;
  } catch {}
}

/** `/matters`, `/matters/{id}/confirm`, `/decline`, `/edit` and `/delete`, `/reopen` too, with the checks of `crates/iris-matters`. */
export function topicPost(url: string, text: string): [number, unknown] {
  const body = read(text);
  if (!body) return no(400, "The body is not valid.");
  const [, id, verb] = url.slice(1).split("/");
  const { items: keep = [], add = [], remove = [] } = body;
  if ((!id || verb === "confirm") && (body.title === undefined || !keep.length)) return no(400, "A topic needs a title and one item or more.");
  if ([keep, add, remove].some((list) => list.length > 50 || new Set(list).size < list.length)) return no(400, "A list has at most 50 items, and each one time.");
  const title = body.title?.trim();
  if (title !== undefined && (!title || [...title].length > 80 || /\p{Cc}/u.test(title))) return no(400, "The title must have 1 to 80 characters, with no control character.");
  const now = new Date().toISOString();
  const store = (view: MatterView) => {
    const { matter } = (matterViews[view.matter.id] = view);
    for (const list of [matters.proposed, matters.confirmed]) list.splice(0, list.length, ...list.filter((m) => m.id !== matter.id));
    if (matter.status === "confirmed") matters.confirmed.unshift(matter);
    if (matter.status === "proposed") matters.proposed.unshift(matter);
    had[matter.id] = new Set([...(had[matter.id] ?? []), ...matter.items]);
    agree();
    return view;
  };
  const taken = (item: string) => [...matters.proposed, ...matters.confirmed].some((m) => m.items.includes(item));
  if (!id) {
    const list = keep.map(LIVE).filter((i) => i !== undefined);
    if (list.length < keep.length) return no(409, "An item is not live now.");
    if (keep.some(taken)) return no(409, "An item is in another topic.");
    return [201, store(members({ id: `g-${++made}`, title, status: "confirmed", created: now, updated: now, decided: now, derived: { by: "person" } }, list))];
  }
  const view = matterViews[id];
  if (!view) return no(404, "Not found.");
  const { matter } = view;
  const list = inside(view);
  if (verb === "decline" || verb === "confirm") {
    if (matter.status !== "proposed") return no(409, "You decided about this topic already.");
    if (verb === "decline") return [200, answered(view, store({ ...view, matter: { ...matter, status: "declined", decided: now } }))];
    if (!keep.every((item) => matter.items.includes(item))) return no(400, "An item to keep is not in this topic.");
    return [200, answered(view, store(members({ ...matter, title, status: "confirmed", decided: now }, list.filter((i) => keep.includes(i.id)))))];
  }
  if (verb === "reopen") {
    const a = answers.find((x) => x.id === id && x.n === body.decision);
    if (!a || !canReopen(a)) return no(409, "the topic, or one of its items, changed since your answer");
    a.back = true;
    return [200, store(members({ ...a.before.matter, title: matter.title, updated: now }, inside(a.before)))];
  }
  if (verb !== "edit" && verb !== "delete") return no(404, "Not found.");
  if (matter.status !== "confirmed") return no(409, "This is not one of your topics.");
  if (verb === "delete") {
    if (had[id].size > 1) store({ ...view, matter: { ...matter, status: "declined", decided: now } });
    else {
      matters.confirmed.splice(matters.confirmed.indexOf(matter), 1);
      delete matterViews[id];
      agree();
    }
    return [204, undefined];
  }
  if (title === undefined && !add.length && !remove.length) return no(400, "The edit is empty.");
  if (add.some((item) => remove.includes(item))) return no(400, "An item is in add and in remove.");
  const suggested = view.additions ?? [];
  const more = add.map((item) => suggested.find((s) => s.id === item) ?? LIVE(item)).filter((i) => i !== undefined);
  if (more.length < add.length) return no(409, "An item to add is not live now.");
  if (add.some(taken)) return no(409, "An item to add is in a topic.");
  if (!remove.every((item) => matter.items.includes(item) || suggested.some((s) => s.id === item))) return no(409, "An item to remove is not in this topic.");
  const next = [...list, ...more].filter((i: Item) => !remove.includes(i.id));
  if (!next.length || next.length > 50) return no(409, "A topic keeps 1 to 50 items.");
  const left = suggested.filter((s) => !add.includes(s.id) && !remove.includes(s.id));
  return [200, store(members({ ...(matter as Matter), title: title ?? matter.title, updated: now }, next, left))];
}
