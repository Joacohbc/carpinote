<script lang="ts">
  import { onMount, tick } from "svelte";
  import { formatBytes } from "@/assets/media.ts";
  import { createShortcuts } from "@/preferences/shortcuts.ts";
  import { keepFocusInside } from "@/ui/focus.ts";
  import { VideoError, convertVideo } from "@/video/convert.ts";
  import { formatTime, movedRange } from "@/video/source.ts";
  import type { Translate } from "@/host.ts";
  import type { Shortcuts } from "@/preferences/shortcuts.ts";
  import type { TimeRange, VideoQuality } from "@/video/source.ts";

  interface Result {
    blob: Blob;
    url: string;
    start: number;
  }

  interface Props {
    source: Blob;
    name: string;
    duration: number;
    canCompress?: boolean;
    t: Translate;
    shortcuts?: Shortcuts | null;
    /** The result is being stored in the note. */
    busy?: boolean;
    onDirty?: (dirty: boolean) => void;
    onApply: (video: Blob) => void;
    onCancel: () => void;
  }

  let { source, name, duration, canCompress = false, t, shortcuts = null, busy = false, onDirty = () => {}, onApply, onCancel }: Props = $props();

  // The editor mounts once per video, so its props are only read as initial values.
  // svelte-ignore state_referenced_locally
  const activeShortcuts = shortcuts ?? createShortcuts(null);
  // svelte-ignore state_referenced_locally
  const sourceUrl = URL.createObjectURL(source);
  // svelte-ignore state_referenced_locally
  let range = $state<TimeRange>({ start: 0, end: duration });
  let quality = $state<VideoQuality>("original");
  let result = $state.raw<Result | null>(null);
  let progress = $state<number | null>(null);
  let error = $state("");
  let current = $state(0);
  let dialog = $state() as HTMLDivElement;
  let player = $state() as HTMLVideoElement;
  let work: AbortController | null = null;

  const isWorking = $derived(progress !== null);
  const isChanged = $derived(range.start > 0 || range.end < duration || quality !== "original");
  const qualities = $derived<[VideoQuality, string][]>([["original", t("Original")], ["high", t("Alta")], ["medium", t("Media")], ["low", t("Baja")]]);
  const length = $derived(range.end - range.start);
  const isMoved = $derived(Boolean(result) && Math.abs((result as Result).start - range.start) > 0.05);

  onMount(() => {
    dialog.focus();
    return () => {
      work?.abort();
      clearResult();
      URL.revokeObjectURL(sourceUrl);
    };
  });

  function clearResult(): void {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
  }

  /** The focused control can disappear or be disabled, and then no key would reach the dialog. */
  async function keepFocus(): Promise<void> {
    await tick();
    dialog?.focus();
  }

  function move(change: Partial<TimeRange>): void {
    range = movedRange(range, change, duration);
    error = "";
    onDirty(isChanged);
    player.pause();
    player.currentTime = change.start === undefined ? range.end : range.start;
  }

  function chooseQuality(value: string): void {
    quality = value as VideoQuality;
    error = "";
    onDirty(isChanged);
  }

  function failureOf(cause: unknown): string {
    if (cause instanceof VideoError && cause.reason === "notSmaller") return t("El video ya está muy comprimido y no quedaría más liviano. La nota no cambió.");
    return t("Este equipo no puede crear este video. La nota no cambió.");
  }

  function onTime(): void {
    current = player.currentTime;
    if (result || player.paused || current < range.end) return;
    player.pause();
  }

  function onPlay(): void {
    if (result) return;
    if (player.currentTime < range.start || player.currentTime >= range.end - 0.05) player.currentTime = range.start;
  }

  async function create(): Promise<void> {
    if (isWorking || busy || !isChanged) return;
    const controller = new AbortController();
    work = controller;
    progress = 0;
    error = "";
    player.pause();
    void keepFocus();
    try {
      const { blob, start } = await convertVideo(source, name, { range: { ...range }, quality }, {
        signal: controller.signal,
        onProgress: (value) => { if (work === controller) progress = value; },
      });
      if (controller.signal.aborted) return;
      result = { blob, start, url: URL.createObjectURL(blob) };
    } catch (cause) {
      if (!controller.signal.aborted) error = failureOf(cause);
    } finally {
      if (work === controller) {
        work = null;
        progress = null;
        void keepFocus();
      }
    }
  }

  function cancel(): void {
    if (busy) return;
    if (isWorking) work?.abort();
    else if (result) {
      clearResult();
      void keepFocus();
    } else onCancel();
  }

  function confirm(): void {
    if (busy) return;
    if (result) onApply(result.blob);
    else void create();
  }

  function onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === "Tab") return keepFocusInside(dialog, event);
    const run = (action: () => void) => { event.preventDefault(); action(); };
    if (event.key === "Escape") return run(cancel);
    if (((event.ctrlKey || event.metaKey) && event.key === "Enter") || activeShortcuts.actionFor(event) === "save") return run(confirm);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="video-editor" role="dialog" aria-modal="true" aria-label={t("Editar video")} tabindex="-1" bind:this={dialog} onkeydown={onKeyDown}>
  <div class="tools">
    <span>{result ? t("Resultado") : t("Editar video")}</span>
    <div class="finish">
      <button disabled={busy} onclick={cancel}>{result ? t("Volver") : t("Cancelar")}</button>
      {#if result}
        <button class="apply" disabled={busy} onclick={confirm}>{t("Reemplazar")}</button>
      {:else}
        <button class="apply" disabled={isWorking || !isChanged} onclick={confirm}>{t("Crear video")}</button>
      {/if}
    </div>
  </div>
  <div class="view">
    <!-- svelte-ignore a11y_media_has_caption -->
    <video src={result?.url ?? sourceUrl} controls bind:this={player} ontimeupdate={onTime} onplay={onPlay}></video>
  </div>
  <div class="panel">
    {#if isWorking}
      <progress max="1" value={progress} aria-label={t("Creando el video")}></progress>
      <span role="status">{t("Creando el video: {n} %", { n: Math.round((progress ?? 0) * 100) })}</span>
    {:else if result}
      <span role="status">{t("Antes: {before} · Ahora: {after}", { before: formatBytes(source.size), after: formatBytes(result.blob.size) })}</span>
      {#if isMoved}<span>{t("Este equipo no puede cortar justo ahí: el video empieza en {time}.", { time: formatTime(result.start) })}</span>{/if}
    {:else}
      <label>
        <span>{t("Inicio")}</span>
        <input type="range" min="0" max={duration} step="0.1" value={range.start} aria-valuetext={formatTime(range.start)} oninput={(e) => { move({ start: e.currentTarget.valueAsNumber }); e.currentTarget.value = String(range.start); }} />
        <output>{formatTime(range.start)}</output>
        <button onclick={() => move({ start: current })}>{t("Empezar aquí")}</button>
      </label>
      <label>
        <span>{t("Fin")}</span>
        <input type="range" min="0" max={duration} step="0.1" value={range.end} aria-valuetext={formatTime(range.end)} oninput={(e) => { move({ end: e.currentTarget.valueAsNumber }); e.currentTarget.value = String(range.end); }} />
        <output>{formatTime(range.end)}</output>
        <button onclick={() => move({ end: current })}>{t("Terminar aquí")}</button>
      </label>
      <div class="row">
        <span>{t("Duración: {time}", { time: formatTime(length) })}</span>
        {#if canCompress}
          <label class="quality">
            <span>{t("Calidad")}</span>
            <select class="cn-select" value={quality} onchange={(e) => chooseQuality(e.currentTarget.value)}>
              {#each qualities as [id, label] (id)}<option value={id}>{label}</option>{/each}
            </select>
          </label>
        {/if}
      </div>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  </div>
</div>

<style>
  .video-editor {
    position: absolute;
    inset: 0;
    z-index: 96;
    display: flex;
    flex-direction: column;
    background: var(--cn-bg);
    color: var(--cn-fg);
    outline: none;
  }
  .tools {
    display: flex;
    align-items: center;
    padding: 6px 10px;
    border-bottom: 1px solid var(--cn-line);
    font-size: 12px;
    color: var(--cn-fg-muted);
  }
  .finish { display: flex; gap: 4px; margin-left: auto; }
  button {
    height: 26px;
    padding: 2px 8px;
    font: inherit;
    font-size: 12px;
    color: var(--cn-fg-muted);
    background: none;
    border: 1px solid transparent;
    border-radius: var(--cn-radius-ctl);
    cursor: pointer;
  }
  button:hover:not(:disabled) { background: var(--cn-bg-hover); color: var(--cn-fg); }
  button:disabled { opacity: 0.4; cursor: default; }
  button:focus-visible { border-color: var(--cn-fg); outline: none; }
  .apply, .apply:hover:not(:disabled) { color: var(--cn-accent-fg); background: var(--cn-accent); }
  .view { display: grid; flex: 1; place-items: center; min-height: 0; padding: 12px; overflow: hidden; }
  video { max-width: 100%; max-height: 100%; min-height: 0; border-radius: var(--cn-radius-ctl); background: var(--cn-media-bg); }
  .panel {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-top: 1px solid var(--cn-line);
    font-size: 12px;
    color: var(--cn-fg-muted);
  }
  .panel label { display: flex; align-items: center; gap: 8px; }
  .panel label > span { width: 4em; }
  .row { display: flex; align-items: center; min-height: 26px; }
  .panel .quality { margin-left: auto; }
  .panel .quality > span { width: auto; }
  .panel input[type="range"], progress { flex: 1; min-width: 0; accent-color: var(--cn-accent); }
  progress { width: 100%; }
  output { min-width: 5em; text-align: right; color: var(--cn-fg); font-variant-numeric: tabular-nums; }
  .error { margin: 0; color: var(--cn-danger); }
</style>
