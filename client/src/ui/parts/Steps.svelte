<!-- What happened, as one line of time. The violet dot is now. -->
<script lang="ts" module>
  /** `at`: the time in words. `quote`: words of an agent, a mail or a person. */
  export type Passed = { at: string; text: string; quote?: string };
</script>

<script lang="ts">
  let { steps }: { steps: Passed[] } = $props();
</script>

<ol>
  {#each steps as { at, text, quote }, i (i)}
    <li><time class="fine muted">{at}</time><i></i><div>{text}{#if quote}<p>{quote}</p>{/if}</div></li>
  {/each}
</ol>

<style>
  ol {
    margin: 8px 0 0;
  }
  li {
    position: relative;
    display: grid;
    grid-template-columns: 72px 12px minmax(0, 1fr);
    gap: 12px;
    padding-bottom: 16px;
  }
  time {
    line-height: 1.5rem;
    font-variant-numeric: tabular-nums;
  }
  div {
    overflow-wrap: anywhere;
  }
  i {
    z-index: 1;
    width: 12px;
    height: 12px;
    margin-top: 6px;
    border-radius: var(--radius-full);
    background: var(--color-page);
    box-shadow: inset 0 0 0 2px var(--color-text-muted);
  }
  li:last-child i {
    background: var(--color-primary);
    box-shadow: none;
  }
  li:not(:last-child)::before {
    content: "";
    position: absolute;
    top: 16px;
    bottom: -8px;
    left: 88px;
    width: 2px;
    margin-left: 1px;
    background: var(--tint-line);
  }
  p {
    margin-top: 8px;
    padding: 8px 12px;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
    white-space: pre-line;
  }
</style>
