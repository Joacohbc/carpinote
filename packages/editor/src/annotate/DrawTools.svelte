<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "@/ui/Icon.svelte";
  import { hexColor } from "@/annotate/color.ts";
  import { ANNOTATE_TOOLS } from "@/annotate/tools.ts";
  import type { AnnotateToolId } from "@/annotate/tools.ts";
  import type { Translate } from "@/host.ts";
  import type { Shortcuts } from "@/preferences/shortcuts.ts";
  import type { Snippet } from "svelte";

  interface Ink {
    label: string;
    value: string;
  }

  interface Props {
    /** The tools on offer, or all of them. */
    tools?: readonly AnnotateToolId[] | null;
    tool: AnnotateToolId;
    color: string;
    /** Thickness, relative to the size of the image. */
    weight: number;
    t: Translate;
    shortcuts: Shortcuts;
    disabled?: boolean;
    onTool: (id: AnnotateToolId) => void;
    /** The color field was closed from the keyboard, so the focus needs another place. */
    onDone: () => void;
    children?: Snippet;
  }

  let { tools = null, tool, color = $bindable(), weight = $bindable(), t, shortcuts, disabled = false, onTool, onDone, children }: Props = $props();

  const INKS = $derived<readonly (readonly [string, string])[]>([
    ["--cn-ink-red", t("Rojo")],
    ["--cn-ink-yellow", t("Amarillo")],
    ["--cn-ink-green", t("Verde")],
    ["--cn-ink-blue", t("Azul")],
    ["--cn-ink-black", t("Negro")],
    ["--cn-ink-white", t("Blanco")],
  ]);
  const TOOL_LABELS = $derived({
    arrow: t("Flecha"),
    line: t("Línea"),
    rect: t("Rectángulo"),
    pen: t("Lápiz"),
    text: t("Texto"),
    number: t("Numerar"),
    pixelate: t("Pixelar"),
    crop: t("Recortar"),
    expand: t("Agregar espacio"),
    erase: t("Borrar trazo"),
    pick: t("Cuentagotas"),
  });
  const WEIGHTS = $derived([{ label: t("Fino"), value: 1, bar: 2 }, { label: t("Medio"), value: 2, bar: 4 }, { label: t("Grueso"), value: 4, bar: 6 }]);
  const options = $derived(ANNOTATE_TOOLS.filter(({ id }) => !tools || tools.includes(id)).map(({ id, icon }) => ({ id, icon, title: shortcuts.title(TOOL_LABELS[id], `tool.${id}`) })));

  let box = $state() as HTMLDivElement;
  let inks = $state<Ink[]>([]);
  let hexDraft = $state<string | null>(null);

  onMount(() => {
    const context = box.ownerDocument.createElement("canvas").getContext("2d");
    if (!context) return;
    const style = getComputedStyle(box);
    // Resolves each theme token to the `#rrggbb` that layers store.
    inks = INKS.map(([token, label]) => {
      context.fillStyle = style.getPropertyValue(token).trim();
      return { label, value: context.fillStyle as string };
    }).filter(({ value }) => value.startsWith("#"));
    color ||= inks[0]?.value ?? "";
  });

  function applyColor(next: string): void {
    color = next;
    hexDraft = null;
  }

  function onColorInput(event: Event & { currentTarget: HTMLInputElement }): void {
    const next = hexColor(event.currentTarget.value);
    if (next) applyColor(next);
  }

  function onHexInput(event: Event & { currentTarget: HTMLInputElement }): void {
    const value = event.currentTarget.value;
    hexDraft = value;
    const next = hexColor(value);
    if (next && value.trim().replace(/^#/, "").length === 6) color = next;
  }

  function onHexKeyDown(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
    if (event.key !== "Escape" && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    const next = event.key === "Enter" ? hexColor(event.currentTarget.value) : null;
    if (next) color = next;
    hexDraft = null;
    event.currentTarget.value = color;
    onDone();
  }

  function onHexBlur(event: FocusEvent & { currentTarget: HTMLInputElement }): void {
    const next = hexDraft == null ? null : hexColor(hexDraft);
    if (next) color = next;
    hexDraft = null;
    event.currentTarget.value = color;
  }
</script>

<div class="draw-tools" bind:this={box}>
  {#each options as option (option.id)}
    <button class="tool" class:on={tool === option.id} aria-pressed={tool === option.id} title={option.title} aria-label={option.title} {disabled} onclick={() => onTool(option.id)}>
      <Icon name={option.icon} />
    </button>
  {/each}
  <span class="sep"></span>
  {#each inks as ink (ink.label)}
    <button class="ink" class:on={color === ink.value} aria-pressed={color === ink.value} title={ink.label} aria-label={ink.label} {disabled} onclick={() => applyColor(ink.value)}>
      <span style:background={ink.value}></span>
    </button>
  {/each}
  <input type="color" class="swatch" title={t("Elegir color")} aria-label={t("Elegir color")} value={color} {disabled} oninput={onColorInput} />
  <input
    class="hex"
    value={hexDraft ?? color}
    aria-label={t("Color en hexadecimal")}
    maxlength="7"
    spellcheck="false"
    {disabled}
    oninput={onHexInput}
    onkeydown={onHexKeyDown}
    onblur={onHexBlur}
  />
  <span class="sep"></span>
  {@render children?.()}
  {#each WEIGHTS as option (option.value)}
    <button class="widthButton" class:on={weight === option.value} aria-pressed={weight === option.value} title={option.label} aria-label={option.label} {disabled} onclick={() => { weight = option.value; }}>
      <span class="width" style:height={`${option.bar}px`}></span>
    </button>
  {/each}
</div>

<style>
  /* Its controls line up with the others of the bar that holds them. */
  .draw-tools { display: contents; }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    color: var(--cn-fg-muted);
    background: none;
    border: 1px solid transparent;
    border-radius: var(--cn-radius-ctl);
    cursor: pointer;
  }
  button:hover:not(:disabled) { background: var(--cn-bg-hover); color: var(--cn-fg); }
  button.on { background: var(--cn-bg-selected); color: var(--cn-fg); }
  button:focus-visible, .ink.on { border-color: var(--cn-accent); outline: none; }
  :disabled { opacity: 0.4; cursor: default; }
  .ink span { width: 14px; height: 14px; border: 1px solid var(--cn-line-focus); border-radius: 50%; }
  .width { display: block; width: 16px; background: currentColor; border-radius: 1px; }
  .swatch {
    width: 26px;
    height: 26px;
    padding: 0;
    background: none;
    border: 1px solid var(--cn-line-focus);
    border-radius: var(--cn-radius-ctl);
    cursor: pointer;
  }
  .hex {
    box-sizing: content-box;
    width: 8ch;
    height: 20px;
    padding: 2px 6px;
    font-size: 12px;
    color: var(--cn-fg);
    background: none;
    border: 1px solid var(--cn-line);
    border-radius: var(--cn-radius-ctl);
  }
  .swatch:focus-visible, .hex:focus-visible { border-color: var(--cn-accent); outline: none; }
  .sep { width: 1px; height: 16px; margin: 0 4px; background: var(--cn-line); }
</style>
