<!-- The page of a thing to do, of a promise or of a conversation: its mails, your reply, and your answer to it. -->
<script lang="ts">
  import { flushSync, untrack } from "svelte";
  import { access, accountFact } from "../../access.svelte.ts";
  import { get, type Item, type OneSender } from "../../api";
  import { daysFrom, money, origin, other, party } from "../../format";
  import { canStart, dayOf } from "../../start";
  import { answer, bring, decide, later, rest, step, takeBack, undecide } from "../answer.svelte.ts";
  import { faceOf } from "../brief";
  import { dock } from "../dock.svelte.ts";
  import { joining } from "../join.svelte.ts";
  import { live, type Live } from "../load.svelte.ts";
  import { firm } from "../mail";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import { by, distrusted, entry, leave, opened, quotes, unsure, way } from "../origin";
  import AddTopic from "../parts/AddTopic.svelte";
  import Facts from "../parts/Facts.svelte";
  import Leaves from "../parts/Leaves.svelte";
  import Near from "../parts/Near.svelte";
  import Stale from "../parts/Stale.svelte";
  import Origin from "../parts/Origin.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Thread, { type ThreadMail } from "../parts/Thread.svelte";
  import type { Bar, Step } from "../parts/types";
  import Way from "../parts/Way.svelte";
  import { replyTo } from "../reply.svelte.ts";
  import { ago, agoAt, backOn, clockTime, dueChip, fullDay } from "../say";
  import { screen } from "../screen.svelte.ts";
  import { known } from "../sources";
  import { near, walk } from "../walk.svelte.ts";
  import type { Whole } from "./Todo.svelte";

  let { doc, it, thread, fresh }: {
    doc: Live<Whole>; it: Whole; thread: string;
    /** The page has an answer of now (`opened`). No link of an older one opens. */
    fresh: () => boolean;
  } = $props();
  const item = $derived(it.item);
  // svelte-ignore state_referenced_locally (each page starts new)
  const { id } = it.item;
  const talk = id.startsWith("v-");
  /** Another person owes it to you. */
  // svelte-ignore state_referenced_locally
  const owed = it.item.direction === "owed_to_you";

  // ---- Your answer ----

  type Said = "close" | "decline" | "mute" | "rest" | "later" | "over" | "gone";
  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  type Answer = { is: Said; day?: string | null };
  const past = $derived.by((): Answer | undefined => {
    if (it.away) return { is: it.away.until ? "later" : "rest", day: it.away.until };
    const is = ({ done: "close", declined: "decline", deferred: "later", muted: "mute", cancelled: "over", gone: "gone" } as Record<string, Said>)[item.status];
    return is && { is, day: item.deferred_until };
  });
  /** The page shows an answer at once, also before the engine has it. */
  const said = $derived(did.shows === "goes" && did.as ? (did.as as Answer) : did.shows === "back" ? undefined : past);

  /** The conversation that this page shows: this thing, or what one row of the brief shows with it. */
  const conv = $derived(talk ? item : it.talk?.item);
  // The page shows the newest mails, and says how many others there are. A mail that the engine had before the page read its
  // mails is one of these. A mail that came later is new to the person until the page shows it. So the thing counts from the
  // end of its read, and the mails from the start of theirs. When the engine says that it has no mails to show (409),
  // for example because each one is in the bin, the page counts those of the thing. After another failure the page does not
  // know what it does not show. Then an answer names only the mails that stand here.
  let older = $state.raw<string[]>([]);
  $effect(() => {
    const now = conv?.sources.map((s) => s.message) ?? [];
    const start = reply.at?.start;
    if (!start || (!start.data && start.status !== 409)) return;
    if (!start.data || doc.came < start.since) older = now;
    else if (untrack(() => now.some((m) => !here().includes(m)))) void start.again();
  });
  /** The mails that this page shows or counts. */
  const here = () => [...new Set([...older, ...list.map((m) => m.id), ...(it.from.mail ? [it.from.mail.id] : [])])];
  /** The mails that the person saw. A mail whose text did not come yet is not one of them: its words can come after this answer. */
  const seen = () => here().filter((id) => !list.some((m) => m.id === id && m.reading) && !(it.from.mail?.id === id && it.from.mail.reading && it.from.mail.text === null));

  /** Read the thing and its mails again. */
  const look = () => void Promise.all([doc.again(), reply.at?.start?.again()]);
  /** The engine refuses "Done" when a mail came that this page does not show yet. So show it now. */
  const refused = (e: unknown) => {
    void reply.at?.start?.again();
    throw e;
  };
  /** You answered this conversation, or it is quiet, so the brief does not have it. */
  const waiting = (it: Item) => it.status === "active" && !!(it.your_turn || it.new);
  const over = $derived(talk && !waiting(item));

  /** The brief shows a thing to do and the conversation of its mail as one row. The engine ends both with one answer, and one Undo brings back both. */
  const VERB = { close: "close", decline: "decline", later: "defer" } as const;
  function say(is: Exclude<Said, "over" | "gone">, day = "") {
    // A read can end before the engine gets this. The answer is about what the page shows now, at the press.
    const saw = seen();
    const words = { close: "Done", rest: "Done", decline: "Closed", mute: "Muted", later: backOn(day) }[is];
    const one = () => {
      if (is === "rest") return rest(id, saw).catch(refused);
      if (is === "mute") return decide(id, is);
      return talk ? later(id, day, saw).catch(refused) : decide(id, VERB[is], { seen: saw, ...(day && { date: day }) });
    };
    answer(id, words, doc, one, is === "later" ? "later" : "done", { is, day });
  }
  /** The conversation of this mail did not end with the thing: it has a mail that the person did not see. */
  const stays = $derived(!!said && !did.shows && !talk && !!it.talk && !it.talk.away && waiting(it.talk.item));
  const undo = $derived.by((): Step | undefined => {
    // Later, and Done on a conversation, are one state of the thing with one number. So the page can end it, also when another window made it.
    if (!said || said.is === "over" || said.is === "gone" || !(said.is === "later" || said.is === "rest" ? did.brings : did.back)) return undefined;
    // The decision that the page shows, by its own number: another window can have made another one since then.
    // When the thing was away until another day before it, the page shows that day next, with its own way back.
    // The answer of this page can be newer than what the page read. Then the engine said its way back with the answer.
    const [away, mark] = did.made ? [did.made.record, did.made.entry] : [it.away?.record, it.undo];
    // Later can have no number, for example when an agent chose the day. The engine brings the thing back all the same.
    const back = away ? () => bring(id, away) : mark ? () => undecide(id, mark) : said.is === "later" ? () => bring(id) : undefined;
    return back && { label: said.is === "later" ? "Bring it back" : "Undo", act: () => takeBack(id, doc, back) };
  });
  const result = $derived.by((): { title: string; text: string } | undefined => {
    if (!said) return undefined;
    const kept = "You find it in Activity.";
    if (said.is === "gone") return { title: "The mail of this is gone", text: "It left your mailbox, so this does not wait for you any more." };
    if (said.is === "later") return { title: said.day ? backOn(said.day) : "You set this aside", text: "Until then, it is under “Later” at the end of your brief." };
    // A rule, an agent or a later mail can decide it too, so Iris says "You" only after a press on this page.
    const done = did.yours ? "You marked this as done" : "This is done";
    if (said.is === "rest") return { title: done, text: "It comes back when a new mail comes." };
    if (said.is === "mute") return { title: did.yours ? "You muted this" : "This is muted", text: "New mail here does not come to your brief. You find it in Find, under Conversations." };
    if (said.is === "decline") return { title: !did.yours ? "This is closed" : owed ? "You do not need this" : "You will not do this", text: `No mail goes out. ${kept}` };
    // With no way back, a later mail ended it.
    return { title: said.is === "over" ? "This is cancelled" : done, text: undo || did.shows ? kept : "It does not wait for you any more." };
  });

  // ---- The mails ----

  /** The mails of the conversation are an answer of now too. */
  const read = opened({ get since() { return reply.at?.start?.since ?? 0; }, get failed() { return !!reply.at?.start?.failed; } });

  // svelte-ignore state_referenced_locally
  const reply = replyTo(thread, { remind: owed });
  // Iris can find a danger in a mail while the page shows it. Then its links and the field for a reply go away.
  // svelte-ignore state_referenced_locally
  live(`threads/${thread}/reply`, 60_000);
  const mail = $derived(it.from.mail);
  /** A company or a service wrote the mail that made the thing. It seldom reads an answer. */
  const service = $derived(firm(mail));
  /** Iris does not trust the mail that made the thing, so it never repeats its words. The conversation can know it later than the mail, or without it. */
  const fake = $derived(distrusted(it.from) || !!reply.start?.conversation.some((m) => m.id === origin(item) && m.hostile));
  /** The newest mail, which a reply answers. */
  const newest = $derived(reply.start?.conversation.at(-1));
  /** That mail is all that there is to see, and it says itself why Iris does not trust it. */
  const held = $derived(!!mail && distrusted(it.from) && (!newest || newest.id === mail.id));
  /** The sentences that made the thing. A conversation comes from its subject, and that says nothing new. */
  const marks = (id: string) => (talk ? [] : quotes(item, id));
  const list = $derived(reply.start?.conversation ?? []);
  /** The mail that made a thing to do always shows, also when it is not one of the newest. A conversation shows only its newest mails. */
  const apart = $derived(!talk && !!mail && !list.some((m) => m.id === mail.id));
  /** The mails of the conversation are here without the one that made the thing. Then a line says why. */
  const lost = $derived(!talk && !mail && !list.some((m) => m.id === origin(item)));
  /** The conversation counts that mail in the older ones. It does not count a mail in the bin or in spam. */
  const counted = $derived(apart && !mail!.gone && !mail!.labels.some((l) => l === "TRASH" || l === "SPAM"));
  const mails = $derived.by((): ThreadMail[] => {
    const all = list.map((m): ThreadMail =>
      // The page has the full text of the mail that made the thing.
      m.id === mail?.id ? { ...entry(mail, marks(m.id)), you: m.you, bad: fake, late: m.late && !fake } : { id: m.id, from: m.from, you: m.you, date: m.received, text: m.text ?? "", why: m.text === null && !m.hostile ? "Iris does not have the text of this mail now." : undefined, quotes: marks(m.id), square: firm(m) && !m.you, bad: m.hostile, late: m.late && !m.hostile });
    return apart ? [entry(mail!, marks(mail!.id)), ...all] : all;
  });
  /** The conversation has these too, for example in the bin. The count of the engine does not have a mail in the bin. */
  const missing = $derived(older.filter((m) => !((apart || !list.length) && m === mail?.id) && !list.some((x) => x.id === m)).length);
  const before = $derived(Math.max((reply.start?.earlier ?? 0) - (counted ? 1 : 0), missing));
  const cut = $derived(list.filter((m) => m.cut && m.id !== mail?.id).map((m) => m.id));
  const bad = $derived(list.filter((m) => m.hostile).at(-1));
  let tired = $state(false);
  $effect(() => {
    const end = setTimeout(() => (tired = true), 5000);
    return () => clearTimeout(end);
  });
  /**
   * The mails come in one piece, so that nothing moves below the eyes of the person. The answers come with them, because an
   * answer names the mails that the person saw. A conversation that does not come soon leaves the mail of the thing alone.
   */
  const waits = $derived(!tired && !reply.start && !reply.at?.start?.error && !reply.at?.start?.status);

  // ---- The words around it ----

  // svelte-ignore state_referenced_locally
  const join = joining(id);
  /** The page cannot say who wrote it: Iris does not trust the mail that made the thing, or nobody could read that mail. */
  const dim = $derived(fake || (unsure(it.from) && !list.some((m) => m.id === origin(item))));
  const who = $derived(by(other(item), dim));
  const name = $derived(party(who));
  const line = $derived(talk ? (item.your_turn && !said ? `${name} waits for you` : `A conversation with ${name}`) : said || !name ? name || "To do" : owed ? `${name} promised this` : `${name} waits for this`);
  // The sender of a mail that Iris does not trust can put a false name in the title.
  const title = $derived(!dim ? item.title : talk ? "A conversation" : owed ? "A promise" : "Something to do");
  const chip = $derived(said ? undefined : dueChip(item.due));
  const day = $derived(item.due?.date ?? (item.due?.at && dayOf(item.due.at)));
  const facts = $derived([
    ...(day ? [{ name: daysFrom(day) < 0 ? "Was due" : "Due", value: fullDay(day) + (item.due?.at ? `, ${clockTime(item.due.at)}` : "") }] : []),
    ...(item.amount ? [{ name: "Amount", value: money(item.amount) }] : []),
    ...(talk && item.latest ? [{ name: "Came", value: agoAt(item.latest.at) }] : []),
    ...join.facts,
    ...accountFact(item.account),
  ]);
  const KIND: Record<Item["form"], string> = { commitment: "To do", conversation: "Conversation", record: "Receipt", feed: "To read", signal: "Alert" };
  const sub = (i: Item) => [i.direction === "owed_to_you" ? "You wait for this" : KIND[i.form], dueChip(i.due)?.text ?? ago(i.latest?.at ?? i.published)].filter(Boolean).join(", ");

  // What else came from this person. The page does not wait for it.
  // svelte-ignore state_referenced_locally
  const sender = other(it.item)?.sender;
  let came = $state.raw<Item[]>([]);
  if (sender) void get<OneSender>(`senders/${sender}`).then((s) => (came = s.items), () => {});
  const others = $derived(came.filter((i) => i.id !== id && i.id !== it.talk?.item.id));

  /** Newer things that can be the same as this one. They are not in the brief, so the way to them is here (specification 1, section 7.5). */
  const twins = $derived.by(() => {
    const brief = known().brief;
    return [brief?.you_owe, brief?.owed_to_you, brief?.conversations].flatMap((part) => part?.duplicates?.[id] ?? []);
  });

  // ---- What you can do ----

  /** A company reads no answer most of the time, so the field for one opens only when you want it. */
  let asks = $state(false);
  function begin() {
    // In the press itself: a phone shows its keyboard only then.
    flushSync(() => change(() => (asks = true)));
    if (screen.small) dock.write();
    else document.querySelector<HTMLElement>(".answers textarea")?.focus();
  }
  const field = $derived(!held && !newest?.hostile && (!service || asks || reply.touched || !!reply.out));
  const door = $derived(service && !said && !fake ? way(mail) : undefined);
  const bar: Bar | undefined = $derived.by(() => {
    const next: Step | undefined = near(1) ? { label: "Next", act: () => walk(1) } : undefined;
    // A mail that can still be stopped has its words above.
    if (said || (over && !field)) return next && { main: next };
    if (waits) return undefined;
    const done: Step | undefined = over ? undefined : { label: "Done", act: () => say(talk ? "rest" : "close") };
    const words = field ? reply.words : undefined;
    const steps = { later: over ? undefined : { act: (d: string) => say("later", d), due: day }, words, tell: field ? reply.tell : undefined };
    if (reply.going) return { ...steps, no: done, main: next && { ...next, tone: "go" } };
    if (door?.href && !words) return { ...steps, tell: `The page is on ${door.host}.`, no: done, main: { label: door.text, icon: "outside", tone: "go", act: () => leave(doc, fresh, () => door?.href) } };
    if (words || !done) return { ...steps, no: done, main: words ? undefined : next };
    return { ...steps, main: { ...done, tone: "go" } };
  });
  const more = $derived([
    ...(!said && canStart(item) ? [{ label: "Give this to Iris", note: "It asks before it sends", act: () => open(`give/${id}`) }] : []),
    ...(said || waits ? [] : talk ? [{ label: "Mute it", note: "New mail here stays quiet", act: () => say("mute") }] : [{ label: owed ? "I do not need this" : "I will not do this", note: "No mail goes out", act: () => say("decline") }]),
    // With no start of a reply, for example when each mail is in the bin, no field can open.
    ...(service && reply.start && !field && !held && !newest?.hostile && !said ? [{ label: owed ? "Write a reminder" : "Write a reply", act: begin }] : []),
    ...(join.can ? [{ label: "Add to a topic", menu: topics }] : []),
    ...(mail ? [{ label: "Open the whole mail", act: () => open(mail.id) }] : []),
  ]);
</script>

{#snippet topics(close: () => void)}<AddTopic {join} {close} />{/snippet}
{#snippet aside()}
  {#if facts.length}<Facts {facts} />{/if}
  {#if others.length}<Near title="{item.service ? 'From' : 'With'} {name}" rows={others.map((i) => ({ id: i.id, title: i.title, sub: sub(i), act: () => open(i.id) }))} />{/if}
{/snippet}

{#snippet whole(m: string)}{#if cut.includes(m)}<p class="note"><Way label="Read the whole mail" act={() => open(m)} /></p>{/if}{/snippet}

<Page {title} face={faceOf(item, who)} {line} {chip} {more} {bar} aside={facts.length || others.length ? aside : undefined}>
  {#if result}<Result {...result} {undo} />{/if}
  {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
  {#each twins as twin (twin)}<p class="note">Maybe the same thing came again. <Way label="Look at the new one" act={() => open(twin)} /></p>{/each}
  {#if stays}<p class="note">The conversation of this mail still waits in your brief. <Way label="Open the conversation" act={() => open(it.talk?.item.id ?? "")} /></p>{/if}
  {#if it.summary && !dim}
    <p class="lead">{it.summary.text}</p>
    <p class="note">Iris wrote this summary from the {it.summary.upTo ? `mails up to ${fullDay(it.summary.upTo)}, ${clockTime(it.summary.upTo)}` : "newest mail"}. Read the mail for the exact words.</p>
  {/if}
  {#if !held && list.length}
    {#if bad}<div class="box bad" data-k="alarm"><b>Do not trust each of these mails</b><span>Iris found a sign of danger in one of them. Do not open its links, and do not do what it asks. <Way label="Look at the mail" act={() => open(bad.id)} /></span></div>{/if}
    <Thread {mails} main={mail ? [mail.id] : []} {before} still={!(fresh() && read())} files={whole} />
    {#if (doc.failed || reply.at?.start?.failed) && !did.wrong}<Stale again={look} />{/if}
  {/if}
  {#if list.length && !held ? lost : held || !waits}
    <Origin fresh={fresh()} old={doc.failed && !did.wrong} from={[it.from]} items={talk ? [] : [item]} before={said || list.length ? 0 : missing} again={() => void doc.again()} />
  {/if}
  <Leaves {reply} />
</Page>
