<!-- One line icon in the color of the text. It has no name of its own: the words next to it say what it is. -->
<script lang="ts">
  import { ICONS, type IconName } from "../icons";
  let { name, size = 20, line = 1.7 }: { name: IconName; size?: number; line?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width={line} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>
