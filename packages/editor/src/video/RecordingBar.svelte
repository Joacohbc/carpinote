<script lang="ts">
  import { formatTime } from "@/video/source.ts";
  import type { Translate } from "@/host.ts";

  interface Props {
    t: Translate;
    startedAt: number;
    /** The recording ended and is not in the note yet. */
    isReady?: boolean;
    readOnly?: boolean;
    /** Another editor covers the note: the bar stays over it and inserts later. */
    isCovered?: boolean;
    busy?: boolean;
    onInsert: () => void;
    onDiscard: () => void;
  }

  let { t, startedAt, isReady = false, readOnly = false, isCovered = false, busy = false, onInsert, onDiscard }: Props = $props();

  let now = $state(performance.now());

  $effect(() => {
    if (isReady) return;
    const timer = setInterval(() => { now = performance.now(); }, 500);
    return () => clearInterval(timer);
  });

  const elapsed = $derived(formatTime(Math.floor(Math.max(0, now - startedAt) / 1000)).replace(/\.0$/, ""));
  const keepSelection = (event: MouseEvent) => event.preventDefault();
</script>

<div class="recording" class:over={isCovered} role="group" aria-label={t("Grabación de pantalla")}>
  <span class="dot" class:live={!isReady} aria-hidden="true"></span>
  {#if isReady}
    <span role="status">{t("La grabación terminó y todavía no está en la nota.")}</span>
  {:else}
    <span role="status">{t("Grabando la pantalla")}</span>
    <span class="time">{elapsed}</span>
  {/if}
  <span class="spacer"></span>
  <button disabled={busy} onmousedown={keepSelection} onclick={onDiscard}>{t("Descartar")}</button>
  <button class="insert" disabled={busy || (isReady && (readOnly || isCovered))} title={readOnly ? t("Solo lectura") : undefined} onmousedown={keepSelection} onclick={onInsert}>{isReady ? t("Insertar") : t("Detener e insertar")}</button>
</div>

<style>
  .recording {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border-bottom: 1px solid var(--cn-line);
    font-size: 12px;
    color: var(--cn-fg);
    flex-shrink: 0;
  }
  /* Over the full-window editors (96), so that the user always sees that the screen is recorded. */
  .over {
    position: absolute;
    top: 48px;
    left: 50%;
    z-index: 97;
    transform: translateX(-50%);
    max-width: 92%;
    background: var(--cn-bg-raised);
    border: 1px solid var(--cn-line);
    border-radius: var(--cn-radius-card);
    box-shadow: var(--cn-shadow-pop);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--cn-fg-muted); }
  .dot.live { background: var(--cn-danger); }
  .time { color: var(--cn-fg-muted); font-variant-numeric: tabular-nums; }
  .spacer { flex: 1; }
  button {
    height: 24px;
    padding: 1px 8px;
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
  .insert, .insert:hover:not(:disabled) { color: var(--cn-accent-fg); background: var(--cn-accent); }
</style>
