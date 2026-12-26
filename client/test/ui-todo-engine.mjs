// An engine with a few things to do and conversations, for the tests of their pages. It decides, sets aside and takes back as the engine does.
const you = { kind: "self" };
const person = (sender, name, address) => ({ kind: "sender", sender, name, address });
const dana = person("p-42", "Dana Whitfield", "dana@northwind.example");
const alex = person("p-19", "Alex Chen", "alex@example.com");
const sam = person("p-23", "Sam Ortiz", "sam@fabrikam.example");
const cloud = person("p-31", "Example Cloud", "billing@cloud.example");
const origin = (message, thread, quote) => ({ message, thread, role: "origin", quote });
const task = (id, title, counterparty, over) => ({ id, form: "commitment", status: "open", title, direction: "you_owe", kind: "task", owner: you, counterparty, matter: null, account: "a-1", created: "2026-11-15T15:20:00Z", updated: "2026-11-15T15:20:00Z", derived: { by: "model" }, ...over });
const talk = (id, title, who, thread, message, over) => ({ id, form: "conversation", status: "active", title, thread, participants: [you, who], role: "direct", messages: 1, new: 1, your_turn: true, sources: [origin(message, thread, title)], matter: null, account: "a-1", created: "2026-11-15T15:20:00Z", updated: "2026-11-15T15:20:00Z", derived: { by: "rule", rule: "thread" }, ...over });
const mail = (id, from, date, text, over) => ({ id, thread: "", from: { name: from.name ?? null, address: from.address ?? "you@example.com" }, you: from === you, received: date, subject: "", labels: ["INBOX"], to: "you@example.com", cc: null, gone: false, hostile: [], holds: [], released: [], sender_kind: "person", near_copy: null, trusted_sender: null, items: [], text, ...over });

export const things = () => ({
  items: [
    task("c-311", "Review contract section 4", dana, { due: { date: "2026-11-17" }, sources: [origin("m-103", "t-10", "Can you review section 4 by Tuesday?")], matter: "g-4" }),
    talk("v-87", "Contract draft v3", dana, "t-10", "m-101", { latest: { at: "2026-11-15T15:20:00Z", from: dana, snippet: "Hi, version 3 is here." }, messages: 3, sources: [origin("m-101", "t-10", "Contract draft v3"), ...["m-102", "m-103"].map((message) => ({ message, thread: "t-10", role: "update" }))] }),
    talk("v-88", "Dinner on Thursday?", sam, "t-11", "m-111", { latest: { at: "2026-11-15T19:12:00Z", from: sam, snippet: "Are you free for dinner on Thursday?" } }),
    task("c-207", "SDK examples", you, { direction: "owed_to_you", owner: alex, due: { date: "2026-11-13" }, sources: [origin("m-121", "t-12", "I will send the SDK examples by Friday.")], account: "a-2" }),
    task("c-300", "Pay the cloud invoice", cloud, { service: true, kind: "payment", due: { date: "2026-11-20" }, amount: { value: "312.77", currency: "USD" }, sources: [origin("m-131", "t-13", "The amount is 312.77 USD, due on November 20.")], account: "a-2" }),
  ],
  mails: {
    "t-10": [
      mail("m-101", dana, "2026-11-09T10:02:00Z", "Version 2 is here. Legal still reads section 4.\n\nDana"),
      mail("m-102", you, "2026-11-10T09:14:00Z", "Thanks. I will wait for the final text."),
      mail("m-103", dana, "2026-11-15T15:20:00Z", "Hi, version 3 is here. Legal changed the notice period in section 4 from 30 to 60 days. The rest is the same.\n\nCan you review section 4 by Tuesday? I sign on Wednesday.\n\nDana", { items: ["c-311", "v-87"] }),
    ],
    "t-11": [mail("m-111", sam, "2026-11-15T19:12:00Z", "Are you free for dinner on Thursday? There is a new place near the station. I can book it for 7:30 PM.\n\nSam", { items: ["v-88"] })],
    "t-12": [mail("m-121", alex, "2026-11-10T14:20:00Z", "Hi,\n\nI will send the SDK examples by Friday. The release notes come after that.\n\nAlex", { items: ["c-207"] })],
    "t-13": [mail("m-131", cloud, "2026-11-13T06:00:00Z", "Your invoice for October is ready.\n\nThe amount is 312.77 USD, due on November 20.\n\n[Open the invoice](https://billing.cloud.example/i/2291)", { sender_kind: "service", items: ["c-300"] })],
  },
  drafts: { "t-10": "Hi Dana, the 60 days are fine for us. You can sign.", "t-12": "Hi Alex, did the SDK examples get stuck? I can help if you need another pair of eyes." },
  summary: { "c-311": { text: "Legal changed the notice period from 30 to 60 days. Dana signs on Wednesday and waits for your answer.", based_on: "m-103" } },
});

/** The answers of the engine for `at` of ui-page.mjs. `world.sent` is what it did, in order. */
export function engine(world = things()) {
  const { items, mails, drafts, summary } = world;
  const did = {};
  const away = {};
  let entry = 100;
  let records = 0;
  const WAITS = ["open", "active"];
  const AFTER = { close: "done", decline: "declined", mute: "muted", defer: "deferred" };
  /** The conversation has no mail that the person did not see. */
  const saw = (i, seen) => mails[i.thread ?? i.sources[0].thread].every((m) => m.you || seen.includes(m.id));
  const undo = (i) => {
    const last = did[i.id];
    if (!last) return;
    Object.assign(i, last.was);
    for (const id of last.ended) delete away[id];
    did[i.id] = last.before;
  };
  const waits = (i) => WAITS.includes(i.status) && !(i.id in away);
  const part = (keep) => ({ count: items.filter(keep).length, items: items.filter(keep) });
  const later = () => {
    const things = items.flatMap((i) => {
      const until = i.status === "deferred" ? i.deferred_until : away[i.id]?.until;
      return until ? [{ id: i.id, title: i.title, until, since: null }] : [];
    });
    return { count: things.length, things, next: null, away: {} };
  };
  // A mail that the person watched for, about the contract.
  let watched = !!world.watched;
  const answers = {
    messages: (_, query) => ({ messages: Object.values(mails).flat().filter((m) => query.get("ids").split(",").includes(m.id)).map((m) => ({ ...m, held: m.holds.length > 0 })) }),
    watches: () => (watched ? [{ id: "w-1", text: "contract", created: "2026-11-14T09:00:00Z", state: "arrived", arrived: "2026-11-15T15:20:00Z", message: { ...mails["t-10"][2], thread: "t-10" } }] : []),
    "POST watches/w-1/remove": () => ((watched = false), { removed: "w-1" }),
    "POST watches/w-1/restore": () => ((watched = true), { restored: "w-1" }),
    brief: (b) => ({
      ...b, you_owe: part((i) => i.direction === "you_owe" && waits(i)), owed_to_you: part((i) => i.direction === "owed_to_you" && waits(i)), conversations: part((i) => i.form === "conversation" && waits(i)),
      later: later(), signals: { count: 0, items: [] }, bundles: [], strangers: { count: 0, items: [] }, gate: { count: 0, senders: [], next: null }, declined: 0,
    }),
    gate: { count: 0, senders: [], next: null }, notices: { count: 0, notices: [], next: null },
    changesets: { changesets: [], next: null }, matters: { proposed: [], confirmed: [{ id: "g-4", title: "Northwind contract", items: ["c-311"] }] },
    "POST matters/g-4/edit": (_, { add = [], remove = [] }) => {
      for (const i of items) i.matter = add.includes(i.id) ? "g-4" : remove.includes(i.id) ? null : i.matter;
      return { matter: { id: "g-4", title: "Northwind contract", items: items.filter((i) => i.matter).map((i) => i.id) } };
    },
    "senders/p-42": { items: items.filter((i) => i.id === "v-87").concat(task("c-290", "Get the signed renewal from Dana", dana, { direction: "owed_to_you", due: { date: "2026-11-20" } })) },
    "senders/p-31": { items: [{ id: "r-91", form: "record", title: "Example Cloud, 298.10 USD", published: "2026-10-19T06:00:00Z" }] },
    "POST later": (_, { id, until, seen }) => {
      if (!saw(items.find((i) => i.id === id), seen)) return 409;
      const record = away[id]?.until === until ? null : ++records;
      if (record) away[id] = { until, record };
      return { id, until, record };
    },
    "POST later/remove": (_, { id, record: only }) => {
      if (only && away[id] && away[id].record !== only) return 409;
      const i = items.find((x) => x.id === id);
      while (i.status === "deferred" && did[i.id]) undo(i);
      // Something else than the person chose the day, so there is no step to take back.
      if (i.status === "deferred") Object.assign(i, { status: "open", deferred_until: undefined });
      // A conversation that ended with the answer to a task comes back with it.
      undo(items.find((x) => did[x.id]?.ended.includes(id)) ?? {});
      delete away[id];
      return { id };
    },
  };
  for (const id of ["p-19", "p-23"]) answers[`senders/${id}`] = { items: [] };
  for (const i of items) {
    answers[`items/${i.id}`] = () => i;
    answers[`items/${i.id}/joinable`] = () => ({ joinable: !i.matter });
    answers[`items/${i.id}/undo`] = () => ({ entry: did[i.id]?.entry ?? null, away: away[i.id] ?? null });
    answers[`items/${i.id}/summary`] = summary[i.id] ?? 404;
    for (const verb of Object.keys(AFTER))
      answers[`POST items/${i.id}/${verb}`] = (_, { seen, date }) => {
        // The engine takes each verb one time only, but Later can change its day.
        if (i.status === AFTER[verb] && verb !== "defer") return 409;
        if (i.status === AFTER[verb] && i.deferred_until === date) return { ...i, entry: did[i.id].entry, changed: false };
        // The conversation ends with the last thing that you owe in it, in the same write.
        const more = items.some((x) => x !== i && x.direction === "you_owe" && waits(x) && x.sources[0].thread === i.sources[0].thread);
        const ended = i.direction === "you_owe" && seen && !more ? items.filter((x) => x.form === "conversation" && x.thread === i.sources[0].thread && waits(x) && saw(x, seen)).map((x) => x.id) : [];
        did[i.id] = { entry: `l-${++entry}`, was: { status: i.status, deferred_until: i.deferred_until }, ended, before: did[i.id] };
        Object.assign(i, { status: AFTER[verb], deferred_until: date });
        for (const id of ended) away[id] = { until: null, record: ++records };
        return { ...i, entry: did[i.id].entry, changed: true };
      };
    answers[`POST items/${i.id}/done`] = (_, { seen }) => {
      if (!saw(i, seen)) return 409;
      const done = !(i.id in away);
      if (done) away[i.id] = { until: null, record: ++records };
      return { id: i.id, done, record: done ? records : null };
    };
    answers[`POST items/${i.id}/undo`] = (_, { entry }) => {
      if (did[i.id] && did[i.id].entry !== entry) return 409;
      undo(i);
      return i;
    };
  }
  for (const [thread, list] of Object.entries(mails)) {
    for (const m of list) answers[`messages/${m.id}`] = () => ({ ...m, thread });
    answers[`threads/${thread}/reply`] = () => {
      const parent = list.at(-1);
      const others = list.filter((m) => !m.you).at(-1);
      return { account: "a-1", parent: { id: parent.id, from: parent.from, date: parent.received, text: parent.text }, to: [others.from.address], cc: [], all: [], subject: "Re", topic: "Re", earlier: 0, conversation: list.map((m) => ({ id: m.id, from: m.from, received: m.received, to: m.to, you: m.you, hostile: m.holds.length > 0, text: m.text, cut: !!m.cut })) };
    };
    answers[`threads/${thread}/draft`] = () => (drafts[thread] ? { thread, body: drafts[thread], based_on: list.at(-1).id, nudge: thread === "t-12", to: thread === "t-12" ? list[0].from.address : null } : {});
  }
  return answers;
}
