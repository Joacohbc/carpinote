<script lang="ts">
  import { onMount, tick } from "svelte";
  import Annotator from "@/annotate/Annotator.svelte";
  import { formatBytes } from "@/assets/media.ts";
  import { createAnnotationHistory } from "@/annotate/layers.ts";
  import { createShortcuts } from "@/preferences/shortcuts.ts";
  import Icon from "@/ui/Icon.svelte";
  import IconButton from "@/ui/IconButton.svelte";
  import { keepFocusInside } from "@/ui/focus.ts";
  import { createVideo, drawMarks } from "@/video/compose.ts";
  import { VideoError } from "@/video/convert.ts";
  import { formatTime } from "@/video/source.ts";
  import { changesVideo, cropOf, isUsableCrop, keepOneSide, nextKept, secondsOf, segmentAt, splitAt, toggleRemoved, untouched } from "@/video/timeline.ts";
  import type { ImageEdit } from "@/annotate/edits.ts";
  import type { Layer } from "@/annotate/layers.ts";
  import type { AnnotateToolId } from "@/annotate/tools.ts";
  import type { Translate } from "@/host.ts";
  import type { Shortcuts } from "@/preferences/shortcuts.ts";
  import type { VideoQuality } from "@/video/source.ts";
  import type { Segment, VideoEdit } from "@/video/timeline.ts";

  interface Result {
    blob: Blob;
    url: string;
    start: number;
  }

  /** The frame being drawn on, for the marks of a segment or for the crop of the whole video. */
  interface Drawing {
    kind: "marks" | "crop";
    segment: number;
    image: HTMLCanvasElement;
    layers: Layer[];
    edits: ImageEdit[];
  }

  interface Props {
    source: Blob;
    name: string;
    duration: number;
    /** This engine can write the image again; without it the video can only be shortened. */
    canCompress?: boolean;
    t: Translate;
    shortcuts?: Shortcuts | null;
    /** The result is being stored in the note. */
    busy?: boolean;
    confirmDiscard?: () => Promise<boolean>;
    onDirty?: (dirty: boolean) => void;
    onApply: (video: Blob) => void;
    onCancel: () => void;
  }

  let { source, name, duration, canCompress = false, t, shortcuts = null, busy = false, confirmDiscard = async () => true, onDirty = () => {}, onApply, onCancel }: Props = $props();

  const MARK_TOOLS: readonly AnnotateToolId[] = ["line", "arrow", "rect", "pen", "text", "number", "pixelate", "erase", "pick"];
  const CROP_TOOLS: readonly AnnotateToolId[] = ["crop"];
  const STEP_SECONDS = 0.1;

  // The editor mounts once per video, so its props are only read as initial values.
  // svelte-ignore state_referenced_locally
  const activeShortcuts = shortcuts ?? createShortcuts(null);
  // svelte-ignore state_referenced_locally
  const sourceUrl = URL.createObjectURL(source);
  // svelte-ignore state_referenced_locally
  const history = createAnnotationHistory<VideoEdit>(untouched(duration));
  let edit = $state.raw<VideoEdit>(history.state);
  let undoable = $state({ canUndo: false, canRedo: false });
  let drawing = $state.raw<Drawing | null>(null);
  let isDrawn = false;
  let isOpening = false;
  let result = $state.raw<Result | null>(null);
  let progress = $state<number | null>(null);
  let error = $state("");
  let current = $state(0);
  let isPlaying = $state(false);
  let dialog = $state() as HTMLDivElement;
  let player = $state<HTMLVideoElement>();
  let overlay = $state<HTMLCanvasElement>();
  let work: AbortController | null = null;
  let frame = 0;

  const isWorking = $derived(progress !== null);
  const isChanged = $derived(changesVideo(edit));
  const qualities = $derived<[VideoQuality, string][]>([["original", t("Original")], ["high", t("Alta")], ["medium", t("Media")], ["low", t("Baja")]]);
  const index = $derived(segmentAt(edit.segments, current));
  const segment = $derived(edit.segments[index]);
  const canToggle = $derived(toggleRemoved(edit.segments, index) !== edit.segments);
  const canSplit = $derived(splitAt(edit.segments, current) !== edit.segments);
  const canStart = $derived(keepOneSide(edit.segments, current, "after") !== edit.segments);
  const canFinish = $derived(keepOneSide(edit.segments, current, "before") !== edit.segments);
  const isMoved = $derived(Boolean(result) && Math.abs((result as Result).start - (nextKept(edit.segments, 0) ?? 0)) > 0.05);

  onMount(() => {
    dialog.focus();
    return () => {
      cancelAnimationFrame(frame);
      work?.abort();
      clearResult();
      URL.revokeObjectURL(sourceUrl);
    };
  });

  $effect(() => {
    void [edit, index, overlay];
    drawOverlay();
  });

  function clearResult(): void {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
  }

  /** The focused control can disappear or be disabled, and then no key would reach the dialog. */
  async function keepFocus(): Promise<void> {
    await tick();
    if (!document.activeElement?.matches(".video-editor :is(select, input)")) dialog?.focus();
  }

  function refresh(): void {
    edit = history.state;
    undoable = { canUndo: history.canUndo, canRedo: history.canRedo };
    error = "";
    onDirty(history.dirty);
    void keepFocus();
  }

  function change(next: Partial<VideoEdit>): void {
    if (next.segments === edit.segments) return;
    history.push({ ...edit, ...next });
    refresh();
  }

  function undo(): void {
    history.undo();
    refresh();
  }

  function redo(): void {
    history.redo();
    refresh();
  }

  /** What the video will show at this moment, over the source that is playing. */
  function drawOverlay(): void {
    const context = overlay?.getContext("2d");
    if (!overlay || !context || !player?.videoWidth) return;
    const { videoWidth: width, videoHeight: height } = player;
    if (overlay.width !== width || overlay.height !== height) Object.assign(overlay, { width, height });
    context.clearRect(0, 0, width, height);
    if (segment.marks) {
      // The pixelated areas need the image itself.
      if (segment.marks.edits.length) context.drawImage(player, 0, 0, width, height);
      drawMarks(overlay, segment.marks);
    }
    if (!edit.crop && !segment.removed) return;
    context.save();
    context.globalAlpha = 0.7;
    context.fillStyle = getComputedStyle(dialog).getPropertyValue("--cn-media-bg").trim();
    context.beginPath();
    context.rect(0, 0, width, height);
    if (edit.crop && !segment.removed) context.rect(edit.crop.x, edit.crop.y, edit.crop.w, edit.crop.h);
    context.fill("evenodd");
    context.restore();
  }

  function seek(time: number): void {
    player?.pause();
    current = Math.max(0, Math.min(duration, time));
    if (player) player.currentTime = current;
  }

  /** Follows the playback, jumping over what was removed. */
  function follow(): void {
    cancelAnimationFrame(frame);
    if (!player || player.paused) return;
    current = Math.min(duration, player.currentTime);
    const next = nextKept(edit.segments, current);
    if (next === null) player.pause();
    else if (next - current > 0.01) player.currentTime = next;
    if (segment.marks?.edits.length) drawOverlay();
    frame = requestAnimationFrame(follow);
  }

  function togglePlay(): void {
    if (!player) return;
    if (!player.paused) return player.pause();
    const next = nextKept(edit.segments, current) ?? nextKept(edit.segments, 0) ?? 0;
    if (next !== current) player.currentTime = next;
    void player.play()?.catch(() => {});
  }

  function onReady(): void {
    if (player && current) player.currentTime = current;
    drawOverlay();
  }

  function split(): void {
    change({ segments: splitAt(edit.segments, current) });
  }

  function toggle(): void {
    change({ segments: toggleRemoved(edit.segments, index) });
  }

  function keepSide(side: "before" | "after"): void {
    change({ segments: keepOneSide(edit.segments, current, side) });
  }

  /** Opens once the frame under the cursor is on screen. */
  async function draw(kind: Drawing["kind"]): Promise<void> {
    const video = player;
    if (!video || isOpening || (kind === "marks" && segment.removed)) return;
    video.pause();
    isOpening = true;
    for (let i = 0; i < 50 && (video.seeking || video.readyState < 2); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    isOpening = false;
    if (video !== player || drawing || isWorking) return;
    if (!video.videoWidth || video.seeking || video.readyState < 2) {
      error = t("No se pudo abrir el video");
      return;
    }
    const image = Object.assign(document.createElement("canvas"), { width: video.videoWidth, height: video.videoHeight });
    image.getContext("2d")?.drawImage(video, 0, 0, image.width, image.height);
    const marks = segment.marks ?? { layers: [], edits: [] };
    const crop: ImageEdit[] = edit.crop ? [{ type: "crop", ...edit.crop }] : [];
    drawing = { kind, segment: index, image, layers: kind === "marks" ? [...marks.layers] : [], edits: kind === "marks" ? [...marks.edits] : crop };
    isDrawn = false;
  }

  function applyDrawing({ layers, edits }: { layers: Layer[]; edits: ImageEdit[] }, isDirty: boolean): void {
    const { kind, segment: at } = drawing as Drawing;
    drawing = null;
    if (!isDirty) return void keepFocus();
    if (kind === "marks") {
      const marks = layers.length || edits.length ? { layers, edits } : null;
      return change({ segments: edit.segments.with(at, { ...edit.segments[at], marks }) });
    }
    const crop = cropOf(edits);
    if (isUsableCrop(crop)) return change({ crop });
    onDirty(history.dirty);
    error = t("Esa zona es demasiado pequeña para un video.");
    void keepFocus();
  }

  async function cancelDrawing(): Promise<void> {
    if (isDrawn && !(await confirmDiscard())) return;
    drawing = null;
    onDirty(history.dirty);
    void keepFocus();
  }

  function onDrawn(dirty: boolean): void {
    isDrawn = dirty;
    onDirty(dirty || history.dirty);
  }

  function failureOf(cause: unknown): string {
    if (cause instanceof VideoError && cause.reason === "notSmaller") return t("El video ya está muy comprimido y no quedaría más liviano. La nota no cambió.");
    return t("Este equipo no puede crear este video. La nota no cambió.");
  }

  async function create(): Promise<void> {
    if (isWorking || busy || !isChanged) return;
    const controller = new AbortController();
    work = controller;
    progress = 0;
    error = "";
    player?.pause();
    void keepFocus();
    try {
      const { blob, start } = await createVideo(source, name, edit, {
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

  /** Keys of the timeline, for the hand that is not on the mouse. */
  function timelineAction(event: KeyboardEvent): (() => void) | null {
    const target = event.target as HTMLElement;
    const isTimeline = target === dialog || target.matches('input[type="range"]');
    if (event.key === " ") return isTimeline ? togglePlay : null;
    if (target === dialog && event.key === "ArrowLeft") return () => seek(current - STEP_SECONDS);
    if (target === dialog && event.key === "ArrowRight") return () => seek(current + STEP_SECONDS);
    if (!canCompress || target.tagName === "SELECT" || event.ctrlKey || event.metaKey || event.altKey) return null;
    switch (event.key.toLowerCase()) {
      case "s": return split;
      case "delete": case "backspace": return toggle;
      case "m": return () => draw("marks");
      case "c": return () => draw("crop");
      default: return null;
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (drawing) return;
    if (event.key === "Tab") return keepFocusInside(dialog, event);
    const run = (action: () => void) => { event.preventDefault(); action(); };
    if (event.key === "Escape") return run(cancel);
    const noteAction = activeShortcuts.actionFor(event);
    if (((event.ctrlKey || event.metaKey) && event.key === "Enter") || noteAction === "save") return run(confirm);
    if (isWorking || result) return;
    if (noteAction === "undo") return run(undo);
    if (noteAction === "redo") return run(redo);
    const action = timelineAction(event);
    if (action) run(action);
  }

  function positionText(at: number, { removed }: Segment): string {
    const params = { time: formatTime(current), n: at + 1, total: edit.segments.length };
    return removed ? t("{time}, trozo {n} de {total}, quitado", params) : t("{time}, trozo {n} de {total}", params);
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
    {#if result}
      <video src={result.url} controls></video>
    {:else}
      <video src={sourceUrl} playsinline bind:this={player} onloadeddata={onReady} onseeked={drawOverlay} onplay={() => { isPlaying = true; follow(); }} onpause={() => { isPlaying = false; }} onclick={togglePlay}></video>
      <canvas class="overlay" bind:this={overlay}></canvas>
    {/if}
  </div>
  <div class="panel">
    {#if isWorking}
      <progress max="1" value={progress} aria-label={t("Creando el video")}></progress>
      <span role="status">{t("Creando el video: {n} %", { n: Math.round((progress ?? 0) * 100) })}</span>
    {:else if result}
      <span role="status">{t("Antes: {before} · Ahora: {after}", { before: formatBytes(source.size), after: formatBytes(result.blob.size) })}</span>
      {#if isMoved}<span>{t("Este equipo no puede cortar justo ahí: el video empieza en {time}.", { time: formatTime(result.start) })}</span>{/if}
    {:else}
      <div class="row">
        <IconButton icon={isPlaying ? "pause" : "play"} label={isPlaying ? t("Pausar") : t("Reproducir")} onclick={togglePlay} />
        <output>{formatTime(current)}</output>
        <span class="sep"></span>
        {#if canCompress}
          <IconButton icon="scissors" label={t("Cortar aquí")} title={t("Divide el video en dos trozos por donde está el cursor (S)")} disabled={!canSplit} onclick={split}>{t("Cortar aquí")}</IconButton>
          {#if segment.removed}
            <IconButton icon="restore" label={t("Recuperar trozo")} title={t("Vuelve a poner en el video el trozo donde está el cursor (Supr)")} onclick={toggle}>{t("Recuperar trozo")}</IconButton>
          {:else}
            <IconButton icon="trash" label={t("Quitar trozo")} title={t("Quita del video el trozo donde está el cursor (Supr)")} disabled={!canToggle} onclick={toggle}>{t("Quitar trozo")}</IconButton>
          {/if}
          <span class="sep"></span>
        {/if}
        <button title={t("Quita todo lo anterior al cursor")} disabled={!canStart} onclick={() => keepSide("after")}>{t("Empezar aquí")}</button>
        <button title={t("Quita todo lo posterior al cursor")} disabled={!canFinish} onclick={() => keepSide("before")}>{t("Terminar aquí")}</button>
        {#if canCompress}
          <span class="sep"></span>
          <IconButton icon="pencil" label={t("Marcar")} title={t("Dibuja encima del trozo donde está el cursor: líneas, flechas, texto o pixelado (M)")} disabled={segment.removed} onclick={() => draw("marks")}>{t("Marcar")}</IconButton>
          <IconButton icon="crop" label={t("Recortar imagen")} title={t("Deja solo una zona de la imagen en todo el video (C)")} onclick={() => draw("crop")}>{t("Recortar imagen")}</IconButton>
        {/if}
        <span class="sep"></span>
        <IconButton icon="undo" label={t("Deshacer")} title={activeShortcuts.title(t("Deshacer"), "undo")} disabled={!undoable.canUndo} onclick={undo} />
        <IconButton icon="redo" label={t("Rehacer")} title={activeShortcuts.title(t("Rehacer"), "redo")} disabled={!undoable.canRedo} onclick={redo} />
        <span class="length">{t("Duración: {time}", { time: formatTime(secondsOf(edit.segments)) })}</span>
        {#if canCompress}
          <label>
            <span>{t("Calidad")}</span>
            <select class="cn-select" value={edit.quality} onchange={(e) => change({ quality: e.currentTarget.value as VideoQuality })}>
              {#each qualities as [id, label] (id)}<option value={id}>{label}</option>{/each}
            </select>
          </label>
        {/if}
      </div>
      <div class="timeline">
        {#each edit.segments as piece, i (piece.start)}
          <span class="segment" class:removed={piece.removed} class:current={i === index} style:left={`${(piece.start / duration) * 100}%`} style:width={`${((piece.end - piece.start) / duration) * 100}%`}>
            {#if piece.marks}<Icon name="pencil" small />{/if}
          </span>
        {/each}
        <input type="range" min="0" max={duration} step="0.05" value={current} aria-label={t("Línea de tiempo")} aria-valuetext={positionText(index, segment)} oninput={(e) => seek(e.currentTarget.valueAsNumber)} />
      </div>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  </div>
  {#if drawing}
    <Annotator
      image={drawing.image}
      width={drawing.image.width}
      height={drawing.image.height}
      layers={drawing.layers}
      edits={drawing.edits}
      tools={drawing.kind === "marks" ? MARK_TOOLS : CROP_TOOLS}
      label={drawing.kind === "marks" ? t("Marcar el video") : t("Recortar imagen")}
      isFrame
      {t}
      {shortcuts}
      onDirty={onDrawn}
      onApply={applyDrawing}
      onCancel={cancelDrawing}
    />
  {/if}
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
  .view { position: relative; flex: 1; min-height: 0; margin: 12px; }
  /* Both fit the same way, so what is drawn stays over its place in the image. */
  .view > * { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
  .overlay { pointer-events: none; }
  .panel {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px 12px;
    border-top: 1px solid var(--cn-line);
    font-size: 12px;
    color: var(--cn-fg-muted);
  }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-height: 26px; }
  .row label { display: flex; align-items: center; gap: 8px; }
  .length { margin: 0 12px 0 auto; font-variant-numeric: tabular-nums; }
  .sep { width: 1px; height: 16px; margin: 0 4px; background: var(--cn-line); }
  .timeline { position: relative; height: 44px; }
  .segment {
    position: absolute;
    inset-block: 6px;
    display: grid;
    place-items: center;
    color: var(--cn-fg);
    background: var(--cn-bg-selected);
    border: 1px solid var(--cn-line-focus);
    border-radius: var(--cn-radius-ctl);
  }
  .segment.current { border-color: var(--cn-accent); }
  .segment.removed { opacity: 0.45; background: repeating-linear-gradient(45deg, var(--cn-bg) 0 5px, var(--cn-line) 5px 10px); }
  /* The whole timeline is the slider; its thumb is the cursor. */
  .timeline input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; appearance: none; background: none; cursor: pointer; outline: none; }
  .timeline input::-webkit-slider-runnable-track { height: 100%; background: none; }
  .timeline input::-webkit-slider-thumb { width: 3px; height: 100%; appearance: none; background: var(--cn-accent); border: 0; border-radius: 2px; }
  .timeline input::-moz-range-track { height: 100%; background: none; }
  .timeline input::-moz-range-thumb { width: 3px; height: 100%; background: var(--cn-accent); border: 0; border-radius: 2px; }
  .timeline:focus-within { outline: 1px solid var(--cn-line-focus); outline-offset: 2px; border-radius: var(--cn-radius-ctl); }
  progress { width: 100%; accent-color: var(--cn-accent); }
  output { min-width: 5em; color: var(--cn-fg); font-variant-numeric: tabular-nums; }
  .error { margin: 0; color: var(--cn-danger); }
</style>
