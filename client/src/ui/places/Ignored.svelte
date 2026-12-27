<!-- The senders that you ignored (`ignored`), with the way to let one in, and the way to get the question again. -->
<script lang="ts" module>
  /** How many parts of 200 the person asked for. A kept `live` reads it, so it is here and not in the page. */
  let parts = 1;
</script>

<script lang="ts">
  import { answerSender, get, type GatePage, type GateSender, type OneSender } from "../../api";
  import { addPage, initials } from "../../format";
  import { why } from "../answer.svelte.ts";
  import { from } from "../brief";
  import { live, moment } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Line from "../parts/Line.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import { refresh } from "../sources";

  // Who has an answer on this page stays on it, with the way back. The engine does not have them on the list any more.
  let kept = $state.raw<GateSender[]>([]);
  /**
   * `is`: the answer that the sender has. A way back that stopped in the middle leaves the sender with no answer.
   * `unknown`: a write failed, and the engine did not say what is true after it.
   */
  type Answer = OneSender["answer"] | "unknown";
  /**
   * `at`: the `moment` when the engine said it. A read of the list from after it knows more.
   * `number`: the number of the answer that the sender has, so that a press never takes back a newer one.
   * `mine`: the number of the answer that this page gave, when it changed something. Undo is there only while the sender
   * has this one, and never for the same answer of another window.
   */
  type Step = { is: Answer; number?: number | null; mine?: number | null; now: boolean; at: number; wrong: string };
  const steps: Record<string, Step> = $state({});

  /** The answer that the engine has now. */
  const now = (id: string): Promise<Pick<Step, "is" | "number">> => get<OneSender>(`senders/${id}`).then((it) => ({ is: it.answer, number: it.decision }), () => ({ is: "unknown" }));

  const list = live<GatePage & { answers: Record<string, Pick<Step, "is" | "number">> }>("gate/declined", 60_000, async () => {
    let all = await get<GatePage>("gate/declined?limit=200");
    for (let i = 1; i < parts && all.next; i++) {
      const page = await get<GatePage>(`gate/declined?limit=200&after=${encodeURIComponent(all.next)}`);
      // A sender can move from one page to the next between two answers.
      all = { ...page, senders: addPage(all.senders, page.senders) };
    }
    // Another window can answer a sender that stays on this page.
    const away = kept.filter((k) => !all.senders.some((s) => s.id === k.id));
    const answers = await Promise.all(away.map(async ({ id }) => [id, await now(id)] as const));
    return { ...all, answers: Object.fromEntries(answers) };
  });
  /** What the page shows of a sender. Undefined: the sender is on the list, and has no answer of this visit. */
  const shown = (id: string): Step | undefined => {
    const step = steps[id];
    if (!step || step.now || list.since < step.at || !list.data) return step;
    const { is, number } = list.data.answers[id] ?? { number: list.data.senders.find((s) => s.id === id)?.decision };
    // The read did not get the answer of this one sender. What the page knows stays.
    if (is === "unknown") return step;
    return { ...step, is: is === undefined ? "declined" : is, number, wrong: step.is === "unknown" ? "" : step.wrong };
  };
  // Each sender keeps the place that it had when it came to this page, so no row moves under the hand.
  const places = new Map<string, number>();
  const senders = $derived.by(() => {
    const now = list.data?.senders ?? [];
    const all = [...now, ...kept.filter((k) => !now.some((s) => s.id === k.id))];
    for (const { id } of all) if (!places.has(id)) places.set(id, places.size);
    return all.sort((a, b) => (places.get(a.id) ?? 0) - (places.get(b.id) ?? 0));
  });

  /** Iris asks about the sender, or has the answer. Another window, or a mail from you, can make a sender that you know: then there is no question any more. */
  const asks = (is: Answer) => is === "waiting" || is === "accepted" || is === "declined";

  /** The answer that the sender has is the one that this page gave. While a press runs, both numbers are 0. */
  const own = (s: Step) => s.mine != null && s.number === s.mine;

  const ANSWERS = { accept: "accepted", reopen: "waiting", decline: "declined" } as const;
  async function say(s: GateSender, verb: keyof typeof ANSWERS) {
    if (steps[s.id]?.now) return;
    if (!kept.some((k) => k.id === s.id)) kept = [...kept, s];
    const before = shown(s.id);
    const is = before?.is;
    let number = before ? before.number : s.decision;
    const was = is === "accepted" || is === "waiting" ? is : "declined";
    // An answer of before stands until the engine has the next one.
    let mine = steps[s.id]?.mine;
    change(() => (steps[s.id] = { is: ANSWERS[verb], number: 0, mine: 0, now: true, at: 0, wrong: "" }));
    let sure = true;
    try {
      await list.write(async () => {
        // The way back from "accepted" needs two steps: after the first one, the sender waits at the gate again.
        if (was === "accepted") {
          // Another window took it back already, so what the sender has now is the answer of that window.
          const back = await answerSender(s.id, "reopen", was, number);
          if (back.changed === false) return void (sure = false);
          number = back.decision;
          mine = number;
        }
        const { changed, decision } = await answerSender(s.id, verb, was === "accepted" ? "waiting" : was, number);
        number = decision;
        mine = changed === false ? undefined : decision;
      });
      // Iris can know the sender now, and then it asks nothing. Only a read says that.
      if (!sure || (verb === "reopen" && list.failed)) await look(s, mine);
      else change(() => Object.assign(steps[s.id], { number, mine, now: false, at: moment() }));
    } catch (e) {
      const wrong = why(e, "Iris could not save your answer. Try again.");
      await look(s, mine, wrong);
    }
    void refresh();
  }
  /** Ask the engine which answer the sender has now. */
  async function look(s: GateSender, mine?: number | null, wrong = "") {
    change(() => (steps[s.id].now = true));
    const { is, number } = await now(s.id);
    change(() => (steps[s.id] = { is, number, mine, now: false, at: moment(), wrong: is === "unknown" ? "Iris could not read which answer this sender has now. Look again before you go on." : wrong }));
  }
</script>

{#if list.data}
  <Page title={senders.length ? "Senders that you ignored" : "You ignored nobody."} voice line={senders.length ? "New mail from a sender that you ignore stays out of your brief." : "When you ignore a sender, you find it here."}>
    <ul>
      {#each senders as s (s.id)}
        {@const now = shown(s.id)}
        <li data-k="l:{s.id}">
          <Line face={{ text: initials(from(s)) }} title={s.known_as ? s.address : s.name || s.address} sub={now?.is === "unknown" ? "" : now && !asks(now.is) ? "Iris does not ask about this sender any more." : now?.is === "accepted" ? "Accepted. New mail comes to your brief." : now?.is === "waiting" ? "This sender waits for your answer in your brief." : s.known_as ? `It uses the name of a person that you know at ${s.known_as}. This is a new address.` : [s.name && s.address, s.items[0]?.title].filter(Boolean).join(". ")} act={() => open(s.id)} />
          <div class="ways">
            {#if now?.is === "unknown"}
              <Btn label="Look again" more={s.name || s.address} busy={now.now ? "One moment" : ""} tiny k="b:{s.id}" act={() => void look(s, now.mine)} />
            {:else if now && now.is !== "declined" && (!own(now) || !asks(now.is))}
              <!-- No answer of this page to take back. The page of the sender has the way on. -->
            {:else if now && now.is !== "declined"}
              <Btn label="Undo" more={s.name || s.address} busy={now.now ? "One moment" : ""} tiny k="b:{s.id}" act={() => void say(s, "decline")} />
            {:else}
              <Btn label="Ask again" more={s.name || s.address} busy={now?.now ? "One moment" : ""} tiny k="a:{s.id}" act={() => void say(s, "reopen")} />
              <!-- With a name that you know and a new address, the page of the sender comes before Accept. -->
              {#if !s.known_as}<Btn label="Accept" more={s.name || s.address} busy={now?.now ? "One moment" : ""} tiny k="b:{s.id}" act={() => void say(s, "accept")} />{/if}
            {/if}
          </div>
          {#if now?.wrong}<p class="box look" role="alert">{now.wrong}</p>{/if}
        </li>
      {/each}
    </ul>
    {#if list.data.next}<p class="note"><Btn label="Show more" tiny act={() => (parts++, void list.again())} /></p>{/if}
    {#if list.error}<p class="note" role="alert">Iris could not read this list again, so it can be old. {list.error}</p>{/if}
  </Page>
{:else}
  <Lost from={list} name="list" />
{/if}

<style>
  ul {
    margin-top: 24px;
    border-top: 1px solid var(--tint-line);
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 12px;
    border-bottom: 1px solid var(--tint-line);
  }
  .ways {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  /* With no room for the words, the buttons go under them, in each state: so no row moves after an answer. */
  @media (max-width: 480px) {
    .ways {
      flex-basis: 100%;
      justify-content: flex-end;
      padding-bottom: 8px;
    }
  }
  li > :global(.line) {
    flex: 1;
    width: auto;
    min-width: 0;
    border: 0;
  }
  .box {
    flex-basis: 100%;
    margin: 0 0 12px;
  }
</style>
