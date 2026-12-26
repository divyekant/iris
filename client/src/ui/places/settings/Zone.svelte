<!-- The time zone of the owner: the days of due dates, and what "tomorrow" is. -->
<script lang="ts" module>
  // The names that the browser knows. It leaves out UTC, which Iris takes too.
  const ZONES = [...new Set(["UTC", ...((Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [])])];
  const words = (zone: string) => zone.replaceAll("_", " ");
</script>

<script lang="ts">
  import { postZone, wrote, type Status } from "../../../api";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import Input from "../../parts/Input.svelte";
  import Page from "../../parts/Page.svelte";
  import Lost from "./Lost.svelte";

  const status = live<Status>("status");
  /** "" is the zone of the machine that runs Iris. */
  const now = $derived(status.data?.time_zone_set ? (status.data.time_zone ?? "") : "");
  // The status names this zone only while it counts.
  const machine = $derived(!now && status.data?.time_zone ? ` (${words(status.data.time_zone)})` : "");
  const choices = $derived<[string, string][]>([
    ["", `Automatic${machine}`],
    ...(now && !ZONES.includes(now) ? [now, ...ZONES] : ZONES).map((z): [string, string] => [z, words(z)]),
  ]);

  // What you chose, until the engine has it. The newest choice counts.
  let picked = $state<string>();
  let why = $state("");
  let saved = $state(false);
  let last = 0;
  async function save(zone: string) {
    const mine = ++last;
    [picked, why, saved] = [zone, "", false];
    let problem = "";
    try {
      // The answer has the zone of now, so the page does not need another read for it.
      await status.write(async () => {
        const now = await postZone(zone || null);
        return status.data && { ...status.data, ...now };
      }, (now) => (now.time_zone_set ? now.time_zone : "") === zone);
    } catch (e) {
      problem = wrote(e, "saved the time zone", "Iris could not save it. Try again.");
    }
    if (mine === last) change(() => ([picked, why, saved] = [undefined, problem, !problem]));
  }
</script>

<Page title="Time zone" voice line="For the days of due dates, and for “tomorrow”.">
  <Lost of={status} what="your time zone" />
  {#if status.data}
    <Input label="Your time zone" {choices} bind:value={() => picked ?? now, (zone) => void save(zone)} {why} />
    <p class="note" role="status">{saved ? "Saved. It counts from now on." : "A new choice counts at once."}</p>
    <p class="note">“Automatic” is the zone of the machine that runs Iris.</p>
  {/if}
</Page>
