<!-- A button, or a way out of Iris (`href`) that looks the same. The base CSS has its look. -->
<script lang="ts">
  import type { IconName } from "../icons";
  import { change, early } from "../motion";
  import Icon from "./Icon.svelte";

  let {
    label, act, href, icon, tone = "", tiny = false, off = false, busy = "", more = "", open, k = `b:${label}`,
  }: {
    label: string;
    act?: () => void;
    /** A page outside Iris. It opens in the browser, and the button shows that before the press. */
    href?: string;
    icon?: IconName;
    /** `slot`: an icon over a word, in the bar of the phone. */
    tone?: "go" | "danger" | "word" | "slot" | "";
    tiny?: boolean;
    off?: boolean;
    busy?: string;
    /** Words for a screen reader after the label, for example the file that the button removes. */
    more?: string;
    /** The button opens a menu, and this says if the menu is open. */
    open?: boolean;
    /** The name of the button for the motion. A button that takes other words keeps its name. */
    k?: string;
  } = $props();
</script>

{#if href}
  <a class="btn {tone}" class:tiny {href} target="_blank" rel="noreferrer">{label}{#if more}<span class="unseen">{more}</span>{/if}<Icon name="outside" size={16} line={1.9} /></a>
{:else}
  <!-- A button that waits keeps the focus, so it is not `disabled`. -->
  <button type="button" class="btn {busy ? 'busy' : tone}" class:tiny class:off={off && !busy} aria-disabled={busy || off ? "true" : undefined} aria-expanded={open} data-k={k} onclick={(e) => busy || early(e) || (act && change(act))}>
    {#if busy}<i class="spin"></i>{busy}{:else}{#if icon}<Icon name={icon} size={tiny ? 16 : 20} line={1.9} />{/if}{label}{/if}{#if more}<span class="unseen">{more}</span>{/if}
  </button>
{/if}
