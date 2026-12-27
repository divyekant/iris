<!-- A page with a mail, its older mails, what Iris knows, what is near, and what happened. -->
<script lang="ts">
  import { open } from "../src/ui/nav.svelte.ts";
  import Btn from "../src/ui/parts/Btn.svelte";
  import Facts from "../src/ui/parts/Facts.svelte";
  import Mine from "../src/ui/parts/Mine.svelte";
  import Near from "../src/ui/parts/Near.svelte";
  import Page from "../src/ui/parts/Page.svelte";
  import Steps from "../src/ui/parts/Steps.svelte";
  import Thread, { type ThreadMail } from "../src/ui/parts/Thread.svelte";

  const DAY = 86_400_000;
  const past = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const dana = { name: "Dana Whitfield", address: "dana@northwind.example" };
  const mails: ThreadMail[] = [
    { id: "m-0", from: { name: "Example Bank", address: "help@examp1e-bank.test" }, date: past(10), bad: true, text: "[Sign in](https://examp1e-bank.test/login)" },
    { id: "m-1", from: dana, date: past(9), text: "Hello,\n\nHere is the first version of the contract. Section 4 has the notice period.\n\nDana" },
    ...["Thank you. I read it on Monday.", "Please send me the second version too.", "Here it is. The start date is new."].map((text, i) => ({ id: `m-${i + 2}`, from: dana, you: i < 2, date: past(8 - i), text })),
    {
      id: "m-5", from: dana, date: past(1), address: true, to: "To you and Priya Rao", quotes: ["Can you review section 4 before Friday?"],
      text: "Hello,\n\nCan you review section 4 before Friday? Legal changed two things:\n\n- the notice period is 60 days\n- each side can end the contract\n\nThe whole text is [in the shared folder](https://files.example.com/northwind/contract-draft-v3).\n\n[Open the contract](https://sign.example.com/c/4471)\n\nDana",
    },
    { id: "m-6", from: { name: "Example Bank", address: "security@examp1e-bank.test" }, date: past(0.1), square: true, bad: true, text: "Your account is closed. [Sign in now](https://examp1e-bank.test/login) to open it again.\n\n[Open your account](https://examp1e-bank.test/open)" },
  ];
</script>

{#snippet aside()}
  <Facts facts={[{ name: "Who", value: "Dana Whitfield", act: () => open("g-1") }, { name: "Due", value: "Today" }, { name: "Account", value: "Work" }]} />
  <Near title="Close to this" rows={[{ id: "g-1", title: "Northwind contract", sub: "9 items", act: () => open("g-1") }, { id: "c-1", title: "Send the signed form for the office", act: () => open("c-1") }]} />
{/snippet}

<Page title="Review contract section 4" face={{ text: "DW" }} line="Dana Whitfield waits for this" chip={{ text: "Today", tone: "soon" }} {aside}>
  <p class="lead">Legal changed the notice period from 30 to 60 days. Dana signs on Wednesday.</p>
  <Thread {mails} main={["m-5"]} before={2}>
    {#snippet files(id)}{#if id === "m-5"}<Btn label="contract-draft-v3.pdf" icon="clip" act={() => {}} />{/if}{/snippet}
  </Thread>
  <Mine title="Your reply to Dana" note="Leaves in 0:42" text={"Hi Dana,\n\nthe 60 days are fine for us. I sign on Wednesday."} step={{ label: "Stop it", act: () => {} }} />
  <h2>What happened</h2>
  <Steps steps={[{ at: "Monday", text: "Dana sent the contract" }, { at: "Yesterday", text: "Dana asked for an answer", quote: "Can you review section 4 before Friday?" }, { at: "9:12 AM", text: "Iris wrote a draft" }]} />
</Page>
