// The edit of a video before it is created: its timeline, cut into segments, and what is drawn on each one.
import { MIN_SECONDS } from "@/video/source.ts";
import type { ImageEdit } from "@/annotate/edits.ts";
import type { Layer } from "@/annotate/layers.ts";
import type { TimeRange, VideoQuality } from "@/video/source.ts";

/** Drawn over every frame of a segment, in pixels of the whole image. */
export interface Marks {
  layers: readonly Layer[];
  edits: readonly ImageEdit[];
}

export interface Segment extends TimeRange {
  removed: boolean;
  marks: Marks | null;
}

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VideoEdit {
  segments: readonly Segment[];
  /** The only area of the image that stays, or null to keep it whole. */
  crop: Area | null;
  quality: VideoQuality;
}

/** Encoders refuse an image smaller than this. */
const MIN_CROP_SIDE = 32;

export const untouched = (duration: number): VideoEdit => ({ segments: [{ start: 0, end: duration, removed: false, marks: null }], crop: null, quality: "original" });

export function segmentAt(segments: readonly Segment[], time: number): number {
  const index = segments.findIndex(({ end }) => time < end);
  return index < 0 ? segments.length - 1 : index;
}

/** Cuts the timeline. Nothing changes when a segment would be too short to see. */
export function splitAt(segments: readonly Segment[], time: number): readonly Segment[] {
  const index = segmentAt(segments, time);
  const segment = segments[index];
  if (time - segment.start < MIN_SECONDS || segment.end - time < MIN_SECONDS) return segments;
  return segments.toSpliced(index, 1, { ...segment, end: time }, { ...segment, start: time });
}

/** Removes a segment or brings it back. At least one always stays. */
export function toggleRemoved(segments: readonly Segment[], index: number): readonly Segment[] {
  const segment = segments[index];
  const isOnlyOne = !segment.removed && segments.every(({ removed }, i) => removed || i === index);
  return isOnlyOne ? segments : segments.with(index, { ...segment, removed: !segment.removed });
}

/** Removes everything before or after `time`, and keeps what touches it. */
export function keepOneSide(segments: readonly Segment[], time: number, side: "before" | "after"): readonly Segment[] {
  const cut = splitAt(segments, time);
  const edges = cut.slice(1).map(({ start }) => start);
  // A cut too close to another one uses that one.
  const edge = edges.find((at) => Math.abs(at - time) < MIN_SECONDS);
  if (edge === undefined) return segments;
  const isKept = ({ start, end }: Segment) => (side === "after" ? start >= edge : end <= edge);
  // What was removed next to the edge comes back, so moving it outwards leaves no hole behind.
  const kept = cut.filter(isKept);
  const nearest = side === "after" ? kept.findIndex(({ removed }) => !removed) : kept.length - 1 - kept.findLastIndex(({ removed }) => !removed);
  const hasKept = kept.some(({ removed }) => !removed);
  const restored = new Set(!hasKept ? kept : side === "after" ? kept.slice(0, nearest) : kept.slice(kept.length - nearest));
  const next = cut.map((segment) => ({ ...segment, removed: !isKept(segment) || (segment.removed && !restored.has(segment)) }));
  return next.length === segments.length && next.every(({ removed }, i) => removed === segments[i].removed) ? segments : next;
}

/** What stays, in order, joining the neighbors that no cut or mark separates. */
export function keptParts(segments: readonly Segment[]): Segment[] {
  const parts: Segment[] = [];
  for (const segment of segments) {
    if (segment.removed) continue;
    const last = parts.at(-1);
    if (last && last.end === segment.start && last.marks === segment.marks) parts[parts.length - 1] = { ...last, end: segment.end };
    else parts.push(segment);
  }
  return parts;
}

export const secondsOf = (segments: readonly Segment[]): number => segments.reduce((total, { start, end, removed }) => total + (removed ? 0 : end - start), 0);

/** Where playback goes on from `time`: there, at the next segment that stays, or null at the end. */
export function nextKept(segments: readonly Segment[], time: number): number | null {
  const next = segments.find(({ end, removed }) => !removed && end - time > 0.01);
  return next ? Math.max(time, next.start) : null;
}

/** Cuts alone change nothing: only what is removed, drawn, cropped or compressed does. */
export function changesVideo({ segments, crop, quality }: VideoEdit): boolean {
  return Boolean(crop) || quality !== "original" || segments.some(({ removed, marks }) => removed || marks);
}

/** Area left by the crops made one over another, with the even sides that video needs, or null without any. */
export function cropOf(edits: readonly ImageEdit[]): Area | null {
  const crops = edits.filter((edit) => edit.type === "crop");
  if (!crops.length) return null;
  const area = crops.reduce((outer, { x, y, w, h }) => ({ x: outer.x + x, y: outer.y + y, w, h }), { x: 0, y: 0, w: 0, h: 0 });
  return { ...area, w: area.w - (area.w % 2), h: area.h - (area.h % 2) };
}

export const isUsableCrop = (area: Area | null): boolean => !area || Math.min(area.w, area.h) >= MIN_CROP_SIDE;
