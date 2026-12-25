<!-- A new mail, or a draft that is not a reply. After Send, the page is the mail that leaves. -->
<script lang="ts">
  import { tick } from "svelte";
  import type { DraftContent } from "../../api";
  import { change } from "../motion";
  import { back, open } from "../nav.svelte.ts";
  import File from "../parts/File.svelte";
  import Leaves from "../parts/Leaves.svelte";
  import Entry from "../parts/Entry.svelte";
  import Mine from "../parts/Mine.svelte";
  import Page from "../parts/Page.svelte";
  import People from "../parts/People.svelte";
  import type { Bar } from "../parts/types";
  import { mailOf } from "../reply.svelte.ts";
  import { screen } from "../screen.svelte.ts";

  let { draft, every }: { draft?: DraftContent; every?: number } = $props();
  // svelte-ignore state_referenced_locally
  const reply = mailOf(draft, { every });
  const { words, out, state: way } = $derived(reply);
  const busy = $derived(!!words?.send.busy);
  const ready = $derived(!!words?.text.trim() && !words.send.off);
  const none = $derived(!out && reply.at?.status.data && !reply.accounts.length);

  let form = $state<HTMLElement>();
  let input = $state<HTMLInputElement>();
  let end = $state<HTMLElement>();
  const focus = (name: string) => form?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
  // With a keyboard, the person can write at once. On the phone, a field that opens by itself hides half of the page.
  let begun = false;
  $effect(() => {
    if (!form || begun) return;
    begun = true;
    if (!screen.small && !reply.touched) focus("to");
  });
  // Send stopped at a line. The lines for people go to their own field.
  $effect(() => {
    const { miss } = reply;
    if (miss === "from" || miss === "subject" || miss === "body") void tick().then(() => focus(miss));
  });
  // After a stop, the words are back, and the page begins with the line that says so.
  // svelte-ignore state_referenced_locally
  let left = !!out;
  $effect(() => {
    if (out) left = true;
    else if (left && form) {
      left = false;
      form.scrollIntoView({ block: "start" });
    }
  });
  // What Iris says about the mail stands at its end, so it comes into view.
  $effect(() => {
    if (words?.wrong || words?.check) void tick().then(() => end?.scrollIntoView({ block: "nearest" }));
  });

  function chosen() {
    const files = [...(input?.files ?? [])];
    // The same file again is a new choice.
    if (input) input.value = "";
    void reply.attach(files);
  }
  function discard() {
    reply.discard();
    if (draft) back();
    else if (!screen.small) focus("to");
  }

  const LINES = { waiting: "This mail leaves soon", saving: "This mail leaves soon", review: "This mail waits for your yes", sent: "You sent this mail", stopped: "This mail did not leave" };
  const line = $derived(reply.left === "maybe" ? "Iris does not know if this mail left" : reply.left ? LINES.sent : way.state === "waiting" && (!way.sending || way.bcc_check) ? "This mail waits" : LINES[way.state]);
  const bar = $derived.by<Bar | undefined>(() => {
    if (none) return { main: { label: "Add an account", tone: "go", act: () => open("accounts", { place: "settings", list: "" }) } };
    if (out) return { main: { label: "Write another mail", act: () => (draft ? open("write") : reply.next()) } };
    if (reply.shut) return { small: reply.touched ? [{ label: "Discard", icon: "trash", act: discard }] : undefined, main: reply.shut.step, tell: reply.tell };
    if (!words) return undefined;
    return {
      small: [
        { label: "Attach", icon: "clip", act: () => busy || input?.click(), busy: reply.adding ? "Attaching" : undefined },
        ...(reply.touched && !busy ? [{ label: "Discard", icon: "trash" as const, act: discard }] : []),
      ],
      main: { ...words.send, tone: ready ? "go" : undefined, off: !ready },
      tell: reply.tell,
    };
  });
</script>

<!-- One page for the form and the mail that leaves: another one would go back to the place of the page before it. -->
{#if none}
  <Page title="Add an account first." voice line="Then you can write a mail here." {bar} />
{:else}
  <Page title={out ? out.subject || "No subject" : draft ? "Your draft" : "New mail"} voice={!out} face={out && { text: "Y" }} line={out ? line : reply.start ? "" : reply.tell} {bar}>
    {#if out}
      <Leaves {reply} />
    {:else if reply.start && reply.shut}
      <Mine title="Your {reply.kind} to {reply.who}" text={reply.body} />
    {:else if reply.start}
      <div class="letter" bind:this={form} inert={busy}>
        {#if words?.by}<p class="by fine muted" role="status">{words.by}</p>{/if}
        <Entry label="From" why={reply.orphan ? "The account of this mail is not in Iris any more. Choose another one." : ""}>
          {#if reply.accounts.length > 1 || reply.orphan}
            <select name="from" aria-label="From" value={reply.from} onchange={(e) => reply.leave(e.currentTarget.value)}>
              {#if reply.orphan}<option value={reply.from} disabled>Choose an account</option>{/if}
              {#each reply.accounts as a (a.id)}<option value="a-{a.id}">{a.address}</option>{/each}
            </select>
          {:else}<span class="one">{reply.accounts[0]?.address}</span>{/if}
        </Entry>
        {#if words}
          <People {reply} />
          <Entry label="Subject" why={reply.miss === "subject" ? "Write a subject." : ""}>
            <input name="subject" type="text" autocomplete="off" enterkeyhint="next" aria-label="Subject" aria-invalid={reply.miss === "subject" || undefined} bind:value={() => reply.subject, (text) => reply.entitle(text)} />
          </Entry>
          {#if reply.files.length}
            <Entry label={reply.files.length === 1 ? "File" : "Files"}>
              {#each reply.files as file (file.sha256 + file.name)}<File name={file.name} size={file.size} drop={() => change(() => reply.detach(file), { then: () => focus("body") })} />{/each}
            </Entry>
          {/if}
          <textarea name="body" aria-label={words.hint} placeholder={words.hint} aria-invalid={reply.miss === "body" || undefined} bind:value={() => words.text, (text) => (words.text = text)}></textarea>
        {:else}
          <p class="box look">{reply.tell}</p>
        {/if}
      </div>
      <input bind:this={input} type="file" multiple hidden aria-label="Files" onchange={chosen} />
      <div bind:this={end} class="end">
        {#if reply.miss === "body"}<p class="why fine" role="alert">{words?.empty}</p>{/if}
        {#if words?.check}<p class="box look" role="status">{words.check}</p>{/if}
        {#if words?.wrong}<p class="why fine" role="alert">{words.wrong}</p>{/if}
      </div>
    {/if}
  </Page>
{/if}

<style>
  .letter {
    --label: 72px;
    /* The title is above it. */
    scroll-margin-top: 96px;
    margin-top: 16px;
  }
  .by {
    margin-bottom: 8px;
  }
  .one {
    overflow-wrap: anywhere;
    line-height: 1.5rem;
  }
  select {
    appearance: none;
    background-image: linear-gradient(45deg, transparent 50%, var(--color-text-muted) 50%), linear-gradient(-45deg, transparent 50%, var(--color-text-muted) 50%);
    background-position: right 24px center, right 16px center;
    background-repeat: no-repeat;
    background-size: 8px 8px;
    text-overflow: ellipsis;
  }
  option {
    background: var(--color-page);
  }
  textarea {
    display: block;
    width: 100%;
    min-height: 192px;
    padding: 12px 0;
    outline: 0;
    background: none;
    color: var(--color-text);
    font-size: var(--font-size-0);
    line-height: 1.5rem;
    /* The page grows with the words, and only the page scrolls. */
    field-sizing: content;
    resize: none;
  }
  .end {
    scroll-margin-bottom: 112px;
  }
  /* The bar of the phone. More than its room moves the whole window. */
  @media (max-width: 880px) {
    .end {
      scroll-margin-bottom: var(--room);
    }
  }
  .why {
    color: var(--color-error);
  }
</style>
