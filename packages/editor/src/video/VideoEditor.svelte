<script lang="ts">
  import { onMount, tick } from "svelte";
  import DrawTools from "@/annotate/DrawTools.svelte";
  import TextBox from "@/annotate/TextBox.svelte";
  import { formatBytes } from "@/assets/media.ts";
  import { areaFromDrag, blockSize } from "@/annotate/edits.ts";
  import { createAnnotationHistory, drawLayers, extendStroke, layerAt, layerFromStroke, nextNumber, strokeUnit, textAt } from "@/annotate/layers.ts";
  import { ANNOTATE_TOOLS } from "@/annotate/tools.ts";
  import { createShortcuts } from "@/preferences/shortcuts.ts";
  import Icon from "@/ui/Icon.svelte";
  import IconButton from "@/ui/IconButton.svelte";
  import { keepFocusInside } from "@/ui/focus.ts";
  import { createVideo, drawMark } from "@/video/compose.ts";
  import { VideoError } from "@/video/convert.ts";
  import { MIN_SECONDS, formatTime } from "@/video/source.ts";
  import { changesVideo, evenArea, isUsableCrop, keepOneSide, lanesOf, marksAt, newMarkRange, nextKept, secondsOf, segmentAt, shiftedMark, splitAt, toggleRemoved, untouched } from "@/video/timeline.ts";
  import type { Layer, Point, Stroke, TextLayer } from "@/annotate/layers.ts";
  import type { AnnotateToolId } from "@/annotate/tools.ts";
  import type { Translate } from "@/host.ts";
  import type { IconName } from "@/ui/icons.ts";
  import type { Shortcuts } from "@/preferences/shortcuts.ts";
  import type { VideoQuality } from "@/video/source.ts";
  import type { Area, Mark, MarkPart, Segment, VideoEdit } from "@/video/timeline.ts";

  interface Result {
    blob: Blob;
    url: string;
    start: number;
  }

  /** Text being typed, and the layer of a mark that it replaces when it is not new. */
  interface TextDraft {
    markId: number | null;
    index: number;
    layer: TextLayer;
    text: string;
  }

  /** A mark being moved with the pointer; the history only gets where it ends. */
  interface MarkDrag {
    mark: Mark;
    moved: Mark;
    part: MarkPart;
    x: number;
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
    onDirty?: (dirty: boolean) => void;
    onApply: (video: Blob) => void;
    onCancel: () => void;
  }

  let { source, name, duration, canCompress = false, t, shortcuts = null, busy = false, onDirty = () => {}, onApply, onCancel }: Props = $props();

  const TOOLS: readonly AnnotateToolId[] = ["arrow", "line", "rect", "pen", "text", "number", "pixelate", "crop", "erase", "pick"];
  const EDGES: readonly MarkPart[] = ["start", "end"];
  const STEP_SECONDS = 0.1;
  const LANE_PIXELS = 26;
  /** How far from what is drawn a click still reaches it, in pixels of the screen. */
  const PICK_TOLERANCE = 6;

  // The editor mounts once per video, so its props are only read as initial values.
  // svelte-ignore state_referenced_locally
  const activeShortcuts = shortcuts ?? createShortcuts(null);
  // svelte-ignore state_referenced_locally
  const sourceUrl = URL.createObjectURL(source);
  // svelte-ignore state_referenced_locally
  const history = createAnnotationHistory<VideoEdit>(untouched(duration));
  let edit = $state.raw<VideoEdit>(history.state);
  let undoable = $state({ canUndo: false, canRedo: false });
  let tool = $state<AnnotateToolId>("arrow");
  let previousTool: AnnotateToolId = "arrow";
  let color = $state("");
  let weight = $state(2);
  let stroke: Stroke | null = null;
  let wasPlaying = false;
  /** The last drawing, while it was made with the pen, and the time it was made at. */
  let penMark: { id: number; time: number } | null = null;
  let draft = $state.raw<TextDraft | null>(null);
  let size = $state.raw({ width: 0, height: 0 });
  /** The frame on screen has another size than the video, as when a recorded window is resized. */
  let isResized = $state(false);
  let viewWidth = $state(0);
  let viewHeight = $state(0);
  let selectedId = $state<number | null>(null);
  let drag = $state.raw<MarkDrag | null>(null);
  let lanesBox = $state<HTMLDivElement>();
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
  let drawFrame = 0;

  /** Where the image is inside its view, which it fits without stretching. */
  const place = $derived.by(() => {
    const scale = Math.min(viewWidth / size.width, viewHeight / size.height) || 1;
    return { scale, x: (viewWidth - size.width * scale) / 2, y: (viewHeight - size.height * scale) / 2 };
  });
  const unit = $derived(strokeUnit(size));
  const ink = $derived({ color, width: Math.round(unit * weight) });
  const isWorking = $derived(progress !== null);
  const isChanged = $derived(changesVideo(edit));
  const qualities = $derived<[VideoQuality, string][]>([["original", t("Original")], ["high", t("Alta")], ["medium", t("Media")], ["low", t("Baja")]]);
  const index = $derived(segmentAt(edit.segments, current));
  const segment = $derived(edit.segments[index]);
  const marks = $derived(edit.marks.map((mark) => (mark.id === drag?.mark.id ? drag.moved : mark)));
  const shown = $derived(marksAt(marks, current, duration));
  const selected = $derived(marks.find(({ id }) => id === selectedId) ?? null);
  /** Rows do not change while a mark is dragged, or it would jump under the pointer. */
  const lanes = $derived(lanesOf(edit.marks));
  const canToggle = $derived(toggleRemoved(edit.segments, index) !== edit.segments);
  const canSplit = $derived(splitAt(edit.segments, current) !== edit.segments);
  const canStart = $derived(keepOneSide(edit.segments, current, "after") !== edit.segments);
  const canFinish = $derived(keepOneSide(edit.segments, current, "before") !== edit.segments);
  const isMoved = $derived(Boolean(result) && Math.abs((result as Result).start - (nextKept(edit.segments, 0) ?? 0)) > 0.05);

  onMount(() => {
    dialog.focus();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(drawFrame);
      work?.abort();
      clearResult();
      URL.revokeObjectURL(sourceUrl);
    };
  });

  $effect(() => {
    if (selectedId !== null) lanesBox?.querySelector(".on")?.scrollIntoView?.({ block: "nearest" });
  });

  $effect(() => {
    void [edit, index, overlay, draft, isResized, shown.map(({ id }) => id).join()];
    drawOverlay();
  });

  function clearResult(): void {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
  }

  /** The focused control can disappear or be disabled, and then no key would reach the dialog. */
  async function keepFocus(): Promise<void> {
    await tick();
    if (!document.activeElement?.matches(".video-editor :is(select, input, .lanes *)")) dialog?.focus();
  }

  function refresh(): void {
    drag = null;
    stroke = null;
    edit = history.state;
    undoable = { canUndo: history.canUndo, canRedo: history.canRedo };
    error = "";
    onDirty(history.dirty);
    void keepFocus();
  }

  function change(next: Partial<VideoEdit>): void {
    if (next.segments === edit.segments || next.marks === edit.marks) return;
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

  /** The pixelated areas need the image itself, and a frame of another size, its place in the new video. */
  const needsFrame = (): boolean => isResized || shown.some(({ edits }) => edits.length);

  /** Fits the frame as the new video does. */
  function drawVideoFrame(context: CanvasRenderingContext2D, video: HTMLVideoElement): void {
    const { videoWidth, videoHeight } = video;
    const scale = Math.min(size.width / videoWidth, size.height / videoHeight);
    const [width, height] = [videoWidth * scale, videoHeight * scale];
    context.drawImage(video, (size.width - width) / 2, (size.height - height) / 2, width, height);
  }

  function onResize(): void {
    if (player && size.width) isResized = player.videoWidth !== size.width || player.videoHeight !== size.height;
  }

  /** What the video will show at this moment, over the source that is playing. */
  function drawOverlay(): void {
    const context = overlay?.getContext("2d");
    if (!overlay || !context || !player?.videoWidth || !size.width) return;
    const { width, height } = size;
    if (overlay.width !== width || overlay.height !== height) Object.assign(overlay, { width, height });
    context.clearRect(0, 0, width, height);
    if (needsFrame()) drawVideoFrame(context, player);
    for (const mark of shown) drawMark(overlay, draft && draft.markId === mark.id ? { ...mark, layers: mark.layers.toSpliced(draft.index, 1) } : mark);
    if (stroke) return drawStroke(context, stroke);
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

  const isAreaTool = (): boolean => tool === "pixelate" || tool === "crop";

  const strokeLayer = (drawn: Stroke): Layer | null => layerFromStroke(tool, drawn, { ...ink, n: nextNumber(edit.marks.flatMap(({ layers }) => layers)) });

  function drawStroke(context: CanvasRenderingContext2D, drawn: Stroke): void {
    if (!isAreaTool()) {
      const layer = strokeLayer(drawn);
      if (layer) drawLayers(context, [layer]);
      return;
    }
    const area = areaFromDrag(drawn.from, drawn.to, size);
    if (!area) return;
    context.save();
    context.strokeStyle = getComputedStyle(dialog).getPropertyValue("--cn-accent").trim();
    context.lineWidth = 2 / place.scale;
    context.setLineDash([6 / place.scale, 4 / place.scale]);
    context.strokeRect(area.x, area.y, area.w, area.h);
    context.restore();
  }

  function scheduleDraw(): void {
    cancelAnimationFrame(drawFrame);
    drawFrame = requestAnimationFrame(drawOverlay);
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
    if (needsFrame()) drawOverlay();
    frame = requestAnimationFrame(follow);
  }

  /** The image moves on after the last time that was followed, and a cut has to be where it stopped. */
  function onPause(): void {
    isPlaying = false;
    if (player && !player.seeking) current = Math.min(duration, player.currentTime);
  }

  function togglePlay(): void {
    if (!player) return;
    if (!player.paused) return player.pause();
    const next = nextKept(edit.segments, current) ?? nextKept(edit.segments, 0) ?? 0;
    if (next !== current) player.currentTime = next;
    void player.play()?.catch(() => {});
  }

  function onReady(): void {
    if (player && !size.width) size = { width: player.videoWidth, height: player.videoHeight };
    if (player && current) player.currentTime = current;
    drawOverlay();
  }

  function split(): void {
    selectedId = null;
    change({ segments: splitAt(edit.segments, current) });
  }

  function toggle(): void {
    change({ segments: toggleRemoved(edit.segments, index) });
  }

  /** The drawing chosen, while it is on screen, or else the piece under the cursor. */
  function removeSelected(): void {
    if (selectedId !== null && !segment.removed && shown.some(({ id }) => id === selectedId)) removeMark(selectedId);
    else toggle();
  }

  function keepSide(side: "before" | "after"): void {
    change({ segments: keepOneSide(edit.segments, current, side) });
  }

  function selectTool(id: AnnotateToolId): void {
    if (id === "pick" && tool !== "pick") previousTool = tool;
    tool = id;
  }

  function pointOf(event: MouseEvent): Point {
    const box = (overlay as HTMLCanvasElement).getBoundingClientRect();
    return { x: (event.clientX - box.left - place.x) / place.scale, y: (event.clientY - box.top - place.y) / place.scale };
  }

  function insideImage({ x, y }: Point): Point {
    return { x: Math.max(0, Math.min(size.width, x)), y: Math.max(0, Math.min(size.height, y)) };
  }

  /** A drag draws; a click that draws nothing plays or pauses, as in any other video. */
  function onDrawDown(event: PointerEvent & { currentTarget: HTMLCanvasElement }): void {
    if (event.button !== 0 || busy || isWorking || !player) return;
    if (draft) return commitText();
    dialog.focus();
    wasPlaying = !player.paused;
    if (wasPlaying) {
      player.pause();
      current = Math.min(duration, player.currentTime);
    }
    const point = pointOf(event);
    const inside = insideImage(point);
    if (!canCompress || segment.removed || inside.x !== point.x || inside.y !== point.y) return playAgain();
    if (tool === "pick") return pickColor(point);
    if (tool === "text") return openText(point);
    if (tool === "erase") return eraseAt(point);
    event.currentTarget.setPointerCapture(event.pointerId);
    stroke = { from: point, to: point, points: [] };
    extendStroke(stroke.points, point, 0);
    scheduleDraw();
  }

  function onDrawMove(event: PointerEvent): void {
    if (!stroke) return;
    stroke.to = insideImage(pointOf(event));
    if (tool === "pen") {
      const samples = event.getCoalescedEvents?.() ?? [];
      for (const sample of samples.length ? samples : [event]) extendStroke(stroke.points, insideImage(pointOf(sample)), 1 / place.scale);
    }
    scheduleDraw();
  }

  function onDrawUp(event: PointerEvent): void {
    if (!stroke) return;
    stroke.to = insideImage(pointOf(event));
    const drawn = stroke;
    stroke = null;
    drawOverlay();
    const area = isAreaTool() ? areaFromDrag(drawn.from, drawn.to, size) : null;
    const layer = isAreaTool() ? null : strokeLayer(drawn);
    if (layer) addLayer(layer);
    else if (area && tool === "crop") cropTo(evenArea(area));
    else if (area) addMark({ layers: [], edits: [{ type: "pixelate", ...area, block: blockSize(area, unit) }] });
    else playAgain();
  }

  function cancelStroke(): void {
    stroke = null;
    drawOverlay();
  }

  /** The click has already paused what was playing. */
  function playAgain(): void {
    if (!wasPlaying) togglePlay();
  }

  function cropTo(crop: Area): void {
    if (isUsableCrop(crop)) change({ crop });
    else error = t("Esa zona es demasiado pequeña para un video.");
  }

  /** Every drawing has its own time, but the strokes of the pen that follow each other are a single one. */
  function addLayer(layer: Layer): void {
    const last = tool === "pen" && penMark?.time === current && selectedId === penMark.id ? shown.find(({ id }) => id === selectedId) : null;
    if (last) return replaceMark({ ...last, layers: [...last.layers, layer] });
    addMark({ layers: [layer], edits: [] });
  }

  function addMark(content: Pick<Mark, "layers" | "edits">): void {
    const id = 1 + Math.max(0, ...edit.marks.map((mark) => mark.id));
    selectedId = id;
    penMark = tool === "pen" ? { id, time: current } : null;
    change({ marks: [...edit.marks, { id, ...newMarkRange(current, duration), ...content }] });
  }

  const isLine = (layer: Layer): boolean => layer.type === "pen" && layer.points.length === 4;

  function iconOf({ layers: [layer] }: Mark): IconName {
    const kind = !layer ? "pixelate" : isLine(layer) ? "line" : layer.type;
    return ANNOTATE_TOOLS.find(({ id }) => id === kind)?.icon ?? "pencil";
  }

  /** Mark and layer under the point, the ones on top first. */
  function layerUnder(point: Point): { mark: Mark; index: number } | null {
    const context = overlay?.getContext("2d");
    if (!context) return null;
    for (const mark of shown.toReversed()) {
      const at = layerAt(context, mark.layers, point, PICK_TOLERANCE / place.scale);
      if (at >= 0) return { mark, index: at };
    }
    return null;
  }

  function eraseAt(point: Point): void {
    const found = layerUnder(point);
    if (found) return keepInMark({ ...found.mark, layers: found.mark.layers.toSpliced(found.index, 1) });
    const { x, y } = point;
    for (const mark of shown.toReversed()) {
      const at = mark.edits.findLastIndex((one) => one.type === "pixelate" && x >= one.x && x <= one.x + one.w && y >= one.y && y <= one.y + one.h);
      if (at >= 0) return keepInMark({ ...mark, edits: mark.edits.toSpliced(at, 1) });
    }
  }

  /** A mark without anything drawn goes away. */
  function keepInMark(mark: Mark): void {
    if (mark.layers.length || mark.edits.length) replaceMark(mark);
    else removeMark(mark.id);
  }

  function openText(point: Point): void {
    const found = layerUnder(point);
    const layer = found?.mark.layers[found.index];
    if (found && layer?.type === "text") {
      selectedId = found.mark.id;
      draft = { markId: found.mark.id, index: found.index, layer, text: layer.text };
    } else draft = { markId: null, index: -1, layer: textAt(point, ink), text: "" };
  }

  function onText(text: string): void {
    draft = { ...(draft as TextDraft), text };
    onDirty(true);
  }

  function commitText(): void {
    if (!draft) return;
    const { markId, index: at, layer } = draft;
    const text = draft.text.trimEnd();
    const mark = edit.marks.find(({ id }) => id === markId);
    draft = null;
    if (text === layer.text) return refresh();
    const next = text ? [{ ...layer, text }] : [];
    if (mark) keepInMark({ ...mark, layers: mark.layers.toSpliced(at, 1, ...next) });
    else addMark({ layers: next, edits: [] });
  }

  function cancelText(): void {
    draft = null;
    refresh();
  }

  function pickColor(point: Point): void {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
    if (!context || !player || !overlay) return;
    const [x, y] = [Math.min(size.width - 1, Math.floor(point.x)), Math.min(size.height - 1, Math.floor(point.y))];
    context.translate(-x, -y);
    drawVideoFrame(context, player);
    context.drawImage(overlay, 0, 0);
    const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    color = `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    tool = previousTool;
  }

  function replaceMark(mark: Mark): void {
    const at = edit.marks.findIndex(({ id }) => id === mark.id);
    change({ marks: at < 0 ? [...edit.marks, mark] : edit.marks.with(at, mark) });
  }

  function removeMark(id: number): void {
    const rest = edit.marks.filter((mark) => mark.id !== id);
    if (rest.length === edit.marks.length) return;
    selectedId = null;
    change({ marks: rest });
  }

  function shiftMark(mark: Mark, part: MarkPart, seconds: number): void {
    const moved = shiftedMark(mark, part, seconds, duration);
    if (moved.start === mark.start && moved.end === mark.end) return;
    replaceMark(moved);
    showEdge(moved, part);
  }

  /** The video shows the moment that is being chosen. The end is the first one without the mark. */
  const showEdge = (mark: Mark, part: MarkPart): void => seek(part === "end" ? mark.end : mark.start);

  function onMarkDown(event: PointerEvent & { currentTarget: HTMLElement }, mark: Mark, part: MarkPart): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    selectedId = mark.id;
    drag = { mark, moved: mark, part, x: event.clientX };
  }

  function onMarkMove(event: PointerEvent): void {
    if (!drag || !lanesBox) return;
    const seconds = ((event.clientX - drag.x) / lanesBox.clientWidth) * duration;
    drag = { ...drag, moved: shiftedMark(drag.mark, drag.part, Math.round(seconds * 20) / 20, duration) };
    if (drag.moved.start !== drag.mark.start || drag.moved.end !== drag.mark.end) showEdge(drag.moved, drag.part);
  }

  function onMarkUp(): void {
    if (!drag) return;
    const { mark, moved } = drag;
    drag = null;
    if (moved.start !== mark.start || moved.end !== mark.end) replaceMark(moved);
  }

  function onMarkKey(event: KeyboardEvent, mark: Mark, part: MarkPart): void {
    const by = event.key === "ArrowLeft" ? -STEP_SECONDS : event.key === "ArrowRight" ? STEP_SECONDS : 0;
    const isDelete = event.key === "Delete" || event.key === "Backspace";
    if (drag || (!by && !isDelete)) return;
    selectedId = mark.id;
    event.preventDefault();
    event.stopPropagation();
    if (isDelete) removeMark(mark.id);
    else shiftMark(mark, part, by);
  }

  function failureOf(cause: unknown): string {
    if (cause instanceof VideoError && cause.reason === "notSmaller") return t("El video ya está muy comprimido y no quedaría más liviano. La nota no cambió.");
    return t("Este equipo no puede crear este video. La nota no cambió.");
  }

  async function create(): Promise<void> {
    if (isWorking || busy || !isChanged || drag || stroke) return;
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
    if (!canCompress || event.ctrlKey || event.metaKey || event.altKey) return null;
    switch (event.key.toLowerCase()) {
      case "s": return split;
      case "delete": case "backspace": return removeSelected;
      default: return null;
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    // Nothing else can change what the pointer is moving or drawing.
    if ((drag || stroke) && event.key !== "Escape") return event.preventDefault();
    if (event.key === "Tab") return keepFocusInside(dialog, event);
    const run = (action: () => void) => { event.preventDefault(); action(); };
    if (event.key === "Escape" && drag) return run(() => { drag = null; });
    if (event.key === "Escape" && stroke) return run(cancelStroke);
    if (event.key === "Escape" && tool === "pick" && !isWorking && !result) return run(() => { tool = previousTool; });
    if (event.key === "Escape") return run(cancel);
    const noteAction = activeShortcuts.actionFor(event);
    if (((event.ctrlKey || event.metaKey) && event.key === "Enter") || noteAction === "save") return run(confirm);
    if (isWorking || result) return;
    if (noteAction === "undo") return run(undo);
    if (noteAction === "redo") return run(redo);
    if ((event.target as HTMLElement).matches('select, textarea, input:not([type="range"])')) return;
    const id = activeShortcuts.actionFor(event, "annotator")?.slice("tool.".length) as AnnotateToolId | undefined;
    if (canCompress && id && TOOLS.includes(id)) return run(() => selectTool(id));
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
    {#if canCompress && !result}
      <DrawTools tools={TOOLS} {tool} bind:color bind:weight {t} shortcuts={activeShortcuts} disabled={isWorking || segment.removed} onTool={selectTool} onDone={() => dialog.focus()} />
      {#if edit.crop}<button disabled={isWorking} onclick={() => change({ crop: null })}>{t("Quitar recorte")}</button>{/if}
    {:else}
      <span>{result ? t("Resultado") : t("Editar video")}</span>
    {/if}
    <div class="finish">
      <button disabled={busy} onclick={cancel}>{result ? t("Volver") : t("Cancelar")}</button>
      {#if result}
        <button class="apply" disabled={busy} onclick={confirm}>{t("Reemplazar")}</button>
      {:else}
        <button class="apply" disabled={isWorking || !isChanged} onclick={confirm}>{t("Crear video")}</button>
      {/if}
    </div>
  </div>
  <div class="view" bind:clientWidth={viewWidth} bind:clientHeight={viewHeight}>
    <!-- svelte-ignore a11y_media_has_caption -->
    {#if result}
      <video src={result.url} controls></video>
    {:else}
      <video src={sourceUrl} playsinline bind:this={player} onloadeddata={onReady} onseeked={drawOverlay} onresize={onResize} onplay={() => { isPlaying = true; follow(); }} onpause={onPause} class:hidden={isResized}></video>
      <canvas
        class="overlay"
        class:still={!canCompress || segment.removed}
        class:erase={tool === "erase"}
        class:text={tool === "text"}
        bind:this={overlay}
        onmousedown={(event) => event.preventDefault()}
        onpointerdown={onDrawDown}
        onpointermove={onDrawMove}
        onpointerup={onDrawUp}
        onpointercancel={cancelStroke}
      ></canvas>
      {#if draft}
        <TextBox layer={draft.layer} text={draft.text} origin={place} scale={place.scale} {t} {onText} onCommit={commitText} onCancel={cancelText} />
      {/if}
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
          <span class="segment" class:removed={piece.removed} class:current={i === index} style:left={`${(piece.start / duration) * 100}%`} style:width={`${((piece.end - piece.start) / duration) * 100}%`}></span>
        {/each}
        <input type="range" min="0" max={duration} step="0.05" value={current} aria-label={t("Línea de tiempo")} aria-valuetext={positionText(index, segment)} oninput={(e) => seek(e.currentTarget.valueAsNumber)} />
        {#if canCompress}
          <div class="lanes" bind:this={lanesBox}>
            {#each marks as mark, i (mark.id)}
              {@const range = { n: i + 1, start: formatTime(mark.start), end: formatTime(mark.end) }}
              <div class="mark" class:on={mark.id === selectedId} style:left={`${(mark.start / duration) * 100}%`} style:width={`${((mark.end - mark.start) / duration) * 100}%`} style:top={`${(lanes.get(mark.id) ?? 0) * LANE_PIXELS}px`}>
                <button
                  class="body"
                  aria-label={t("Marca {n}: de {start} a {end}", range)}
                  aria-pressed={mark.id === selectedId}
                  title={t("Arrastra para moverla")}
                  onpointerdown={(e) => onMarkDown(e, mark, "whole")}
                  onpointermove={onMarkMove}
                  onpointerup={onMarkUp}
                  onpointercancel={() => { drag = null; }}
                  onlostpointercapture={() => { drag = null; }}
                  onclick={() => { selectedId = mark.id; }}
                  onkeydown={(e) => onMarkKey(e, mark, "whole")}
                ><Icon name={iconOf(mark)} small />{i + 1}</button>
                {#each EDGES as part (part)}
                  <button
                    class="edge {part}"
                    aria-label={part === "start" ? t("Cuándo aparece la marca {n}: {start}", range) : t("Cuándo desaparece la marca {n}: {end}", range)}
                    title={part === "start" ? t("Arrastra para elegir cuándo aparece") : t("Arrastra para elegir cuándo desaparece")}
                    onpointerdown={(e) => onMarkDown(e, mark, part)}
                    onpointermove={onMarkMove}
                    onpointerup={onMarkUp}
                    onpointercancel={() => { drag = null; }}
                    onlostpointercapture={() => { drag = null; }}
                    onkeydown={(e) => onMarkKey(e, mark, part)}
                  ></button>
                {/each}
              </div>
            {/each}
          </div>
        {/if}
        <span class="cursor" style:left={`${(current / duration) * 100}%`}></span>
      </div>
      {#if canCompress && !selected}
        <div class="row">{segment.removed ? t("Este trozo está quitado: recupéralo para dibujar en él.") : t("Dibuja sobre el video. Cada dibujo sale en la línea de tiempo, donde eliges cuándo aparece y desaparece.")}</div>
      {:else if selected}
        {@const mark = selected}
        <div class="row">
          <span>{t("Marca {n}: de {start} a {end}", { n: marks.indexOf(mark) + 1, start: formatTime(mark.start), end: formatTime(mark.end) })}</span>
          <span class="sep"></span>
          <button disabled={current > mark.end - MIN_SECONDS} onclick={() => replaceMark({ ...mark, start: current })}>{t("Aparece aquí")}</button>
          <button disabled={current < mark.start + MIN_SECONDS} onclick={() => replaceMark({ ...mark, end: current })}>{t("Desaparece aquí")}</button>
          <span class="sep"></span>
          <IconButton icon="trash" label={t("Quitar marca")} onclick={() => removeMark(mark.id)}>{t("Quitar marca")}</IconButton>
        </div>
      {/if}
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
    /* Dragging a mark or drawing must not select the text around. */
    -webkit-user-select: none;
    user-select: none;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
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
  .hidden { visibility: hidden; }
  .overlay { cursor: crosshair; touch-action: none; }
  .overlay.erase { cursor: pointer; }
  .overlay.text { cursor: text; }
  .overlay.still { cursor: default; }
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
  .timeline { position: relative; }
  .segment {
    position: absolute;
    top: 6px;
    height: 30px;
    background: var(--cn-bg-selected);
    border: 1px solid var(--cn-line-focus);
    border-radius: var(--cn-radius-ctl);
  }
  .segment.current { border-color: var(--cn-accent); }
  .segment.removed { opacity: 0.45; background: repeating-linear-gradient(45deg, var(--cn-bg) 0 5px, var(--cn-line) 5px 10px); }
  /* The whole track is the slider; the cursor line replaces its thumb to reach the marks too. */
  .timeline input { position: relative; display: block; width: 100%; height: 44px; margin: 0; appearance: none; background: none; cursor: pointer; outline: none; }
  .timeline input::-webkit-slider-runnable-track { height: 100%; background: none; }
  .timeline input::-webkit-slider-thumb { width: 3px; height: 100%; appearance: none; background: none; border: 0; }
  .timeline input::-moz-range-track { height: 100%; background: none; }
  .timeline input::-moz-range-thumb { width: 3px; height: 100%; background: none; border: 0; }
  .cursor { position: absolute; inset-block: 0; width: 3px; margin-left: -1.5px; background: var(--cn-accent); border-radius: 2px; pointer-events: none; }
  /* Always the same height, so the video does not move while drawing; half a row shows that there are more. */
  .lanes { position: relative; height: 90px; overflow: hidden auto; scrollbar-width: none; }
  .mark { position: absolute; height: 22px; background: var(--cn-bg-selected); border: 1px solid var(--cn-accent); border-radius: var(--cn-radius-ctl); }
  .mark.on { background: color-mix(in srgb, var(--cn-accent) 35%, var(--cn-bg)); }
  .mark button { position: absolute; inset-block: 0; height: auto; padding: 0; border-radius: 0; touch-action: none; }
  .mark .body { inset-inline: 0; display: flex; align-items: center; justify-content: center; gap: 4px; overflow: hidden; color: var(--cn-fg); cursor: grab; }
  .mark .body:active { cursor: grabbing; }
  /* Wider than what it shows, and partly outside, so a short mark can still be grabbed. */
  .mark .edge { width: 12px; cursor: ew-resize; }
  .mark .edge.start { left: -6px; }
  .mark .edge.end { right: -6px; }
  .mark .edge::after { position: absolute; inset-block: 3px; left: 4px; width: 4px; content: ""; background: var(--cn-accent); border-radius: 2px; }
  .timeline:has(input:focus-visible) { outline: 1px solid var(--cn-line-focus); outline-offset: 2px; border-radius: var(--cn-radius-ctl); }
  progress { width: 100%; accent-color: var(--cn-accent); }
  output { min-width: 5em; color: var(--cn-fg); font-variant-numeric: tabular-nums; }
  .error { margin: 0; color: var(--cn-danger); }
</style>
