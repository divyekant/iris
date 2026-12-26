<!--
  The iris: one petal for each thing that needs the person, in the order of the list. What cannot wait
  has a long petal, and the open thing has the longest one. It is a picture of the list, so it has no
  words for a screen reader.
-->
<script module lang="ts">
  // A fixed start gives the same picture each time.
  let seed = 20261117;
  const any = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const at = (deg: number, r: number) => `${(Math.cos((deg * Math.PI) / 180) * r).toFixed(1)} ${(Math.sin((deg * Math.PI) / 180) * r).toFixed(1)}`;
  const ray = (deg: number, from: number, to: number, bend: number) => `M${at(deg, from)}Q${at(deg + bend, (from + to) / 2)} ${at(deg, to)}`;
  const rays = (n: number, one: (i: number) => string) => Array.from({ length: n }, (_, i) => one(i));
  const bend = (by: number) => any() * by - by / 2;
  const outer = rays(132, (i) => ray(i * 2.727 + any() * 2, 18, 34 + any() * 17, bend(10))).join("");
  const inner = rays(74, (i) => ray(i * 4.865 + any() * 3, 17, 24 + any() * 9, bend(8))).join("");
  /** A petal that points to the right, from the middle to `r`. */
  const petal = (r: number, w: number) => `M${at(-w * 0.7, 16)}Q${at(-w, r * 0.55)} ${at(0, r)}Q${at(w, r * 0.55)} ${at(w * 0.7, 16)}Z`;
  /** The rays of the large iris, made at its first use. */
  let large: { far: string[]; close: string[] } | undefined;
  const largeRays = () => (large ??= {
    far: rays(300, (i) => ray(i * 1.2 + any() - 90, 15, 38 + 9 * Math.abs(Math.cos((i * 1.2 * Math.PI) / 120)) + any() * 12, bend(12))),
    close: rays(180, (i) => ray(i * 2 + any() * 1.6 - 90, 14.5, 22 + any() * 13, bend(8))),
  });
  // The large iris grows in small parts, so that it shows how much of the first copy is there.
  const STEPS = Array.from({ length: 26 }, (_, i) => i / 25);
  /** With more petals than this, they stand too close to tell one from the other. The number in the middle is exact. */
  export const MOST = 24;
</script>

<script lang="ts">
  /** `gap`: a new group starts here. */
  type Petal = { id: string; long?: boolean; on?: boolean; gap?: boolean };
  let {
    look = "large", petals = [], count = 0, part = 1, late = false,
  }: {
    /** `small`: beside the title. `corner`: at the top of the phone. `large`: alone on a page. */
    look?: "small" | "corner" | "large";
    petals?: Petal[];
    /** The number in the middle. */
    count?: number;
    /** How much of the large iris is there, from 0 to 1. */
    part?: number;
    /** What makes it grow stopped: a yellow petal stands where it stopped. */
    late?: boolean;
  } = $props();

  const shown = $derived(petals.slice(0, MOST));
  // All around, with a gap between the groups. In the corner of the phone, the petals point at the list.
  const turns = $derived.by(() => {
    const gaps = shown.filter((p, i) => i && p.gap).length;
    const corner = look === "corner";
    const room = corner ? shown.length - 1 + gaps * 0.8 : shown.length + (gaps + 1) * 0.9;
    const step = (corner ? 128 : 360) / (room || 1);
    let deg = corner ? (shown.length > 1 ? 82 : 140) : -86;
    return shown.map((p, i) => (deg += i ? step * (p.gap ? (corner ? 1.8 : 1.9) : 1) : 0));
  });
  const long = (p: Petal) => (look === "corner" ? (p.long ? 54 : 43) : p.on ? 60 : p.long ? 52 : 44) / 60;
  const parts = $derived(look === "large" ? STEPS.slice(1).filter((step) => step <= part + 0.001) : []);
  const cut = (list: string[], i: number) => list.slice(Math.round(list.length * STEPS[i]), Math.round(list.length * STEPS[i + 1])).join("");
</script>

{#if look === "large"}
  <svg class="eye large" viewBox="-60 -60 120 120" aria-hidden="true">
    <circle r="14" class="far" fill="none" stroke-width="0.5" opacity="0.6" />
    {#each parts as step, i (step)}
      <g class="grown"><path class="far" d={cut(largeRays().far, i)} stroke-width="0.55" /><path class="close" d={cut(largeRays().close, i)} stroke-width="0.6" /></g>
    {/each}
    {#if late}<!-- The motion sets the transform of the petal, so the turn is on the group. --><g transform="rotate({(parts.at(-1) ?? 0) * 360 - 90})"><path class="petal grown" d={petal(44, 5)} /></g>{/if}
    <circle r="12.5" class="middle" />
  </svg>
{:else}
  <svg class="eye {look}" viewBox="-61 -61 122 122" aria-hidden="true">
    <path class="far" d={outer} stroke-width={look === "corner" ? 0.8 : 1} />
    <path class="close" d={inner} stroke-width={look === "corner" ? 0.9 : 1.1} />
    {#each shown as p, i (p.id)}
      <g style="transform: rotate({turns[i].toFixed(1)}deg)"><path class="petal" d={petal(60, look === "corner" ? 3.4 : p.on ? 6.5 : 6)} style="transform: scale({long(p).toFixed(2)})" /></g>
    {/each}
    <circle r={look === "corner" ? 16 : 18} class="hole" />
    <text class="voice" class:wide={count > 99} text-anchor="middle" y={look === "corner" ? 6.5 : 8.5} font-size={(look === "corner" ? 18 : 24) * (count > 999 ? 0.6 : count > 99 ? 0.75 : 1)}>{count.toLocaleString("en-US")}</text>
  </svg>
{/if}

<style>
  .eye {
    flex: none;
    width: 136px;
    height: 136px;
    overflow: visible;
  }
  .corner {
    position: absolute;
    top: -104px;
    left: max(168px, calc(100vw - 224px));
    width: 320px;
    height: 320px;
  }
  /* The side of a small phone would cut the number. The title says it too. */
  @media (max-width: 352px) {
    .corner text {
      display: none;
    }
  }
  @media (max-width: 368px) {
    .corner .wide {
      display: none;
    }
  }
  /* The page around it says how large it is. */
  .large {
    width: 100%;
    height: auto;
    aspect-ratio: 1;
  }
  .far,
  .close {
    fill: none;
    stroke: var(--ray);
    stroke-linecap: round;
  }
  .close {
    stroke: var(--ray-inner);
  }
  .petal {
    fill: var(--color-warning);
    transition: transform var(--time-move) var(--ease);
  }
  g {
    transition: transform var(--time-far) var(--ease);
  }
  .hole {
    fill: var(--color-list);
  }
  text {
    fill: var(--color-text);
  }
  .middle {
    fill: var(--color-rail);
    stroke: var(--color-primary);
    stroke-width: 0.8;
  }
  .grown {
    animation: grow var(--time-far) var(--ease) both;
  }
  @keyframes grow {
    from {
      opacity: 0;
      transform: scale(0.88);
    }
  }
</style>
