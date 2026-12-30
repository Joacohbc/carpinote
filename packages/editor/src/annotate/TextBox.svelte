<script lang="ts">
  import { onMount } from "svelte";
  import { LINE_HEIGHT, MAX_TEXT_LENGTH, TEXT_FONT, measureTextLayer } from "@/annotate/layers.ts";
  import type { Point, TextLayer } from "@/annotate/layers.ts";
  import type { Translate } from "@/host.ts";

  interface Props {
    layer: Pick<TextLayer, "x" | "y" | "size" | "color">;
    text: string;
    /** Where the image starts and how much it is scaled on screen. */
    origin: Point;
    scale: number;
    t: Translate;
    onText: (text: string) => void;
    onCommit: () => void;
    onCancel: () => void;
  }

  let { layer, text, origin, scale, t, onText, onCommit, onCancel }: Props = $props();
  let input = $state() as HTMLTextAreaElement;
  const context = document.createElement("canvas").getContext("2d");
  const width = $derived(context ? measureTextLayer(context, { text, size: layer.size }).width : 0);

  onMount(() => input.focus());

  function onKeyDown(event: KeyboardEvent): void {
    // While an input method composes, its keys belong to it.
    if (event.isComposing) return event.stopPropagation();
    const isApply = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
    if (isApply) return onCommit();
    event.stopPropagation();
    const isCommit = (event.key === "Enter" && !event.shiftKey) || event.key === "Tab";
    if (!isCommit && event.key !== "Escape") return;
    event.preventDefault();
    if (isCommit) onCommit();
    else onCancel();
  }
</script>

<textarea
  bind:this={input}
  value={text}
  rows={text.split("\n").length}
  maxlength={MAX_TEXT_LENGTH}
  spellcheck="false"
  aria-label={t("Texto")}
  style:left={`${origin.x + layer.x * scale}px`}
  style:top={`${origin.y + layer.y * scale}px`}
  style:width={`${(width + layer.size) * scale}px`}
  style:color={layer.color}
  style:font-size={`${layer.size * scale}px`}
  style:font-family={TEXT_FONT}
  style:line-height={LINE_HEIGHT}
  oninput={(event) => onText(event.currentTarget.value)}
  onkeydown={onKeyDown}
  onblur={onCommit}
></textarea>

<style>
  textarea {
    position: absolute;
    margin: 0;
    padding: 0;
    overflow: hidden;
    white-space: pre;
    background: none;
    border: 0;
    outline: 1px dashed var(--cn-accent);
    resize: none;
  }
</style>
