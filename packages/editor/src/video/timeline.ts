// The edit of a video before it is created: its timeline, cut into segments, and what is drawn on each one.
import { MIN_SECONDS } from "@/video/source.ts";
import type { ImageEdit } from "@/annotate/edits.ts";
import type { Layer } from "@/annotate/layers.ts";
import type { TimeRange, VideoQuality } from "@/video/source.ts";

/** Drawn over the frames while it lasts, in pixels of the whole image and seconds of the source. */
export interface Mark extends TimeRange {
  id: number;
  layers: readonly Layer[];
  edits: readonly ImageEdit[];
}

export interface Segment extends TimeRange {
  removed: boolean;
}

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VideoEdit {
  segments: readonly Segment[];
  marks: readonly Mark[];
  /** The only area of the image that stays, or null to keep it whole. */
  crop: Area | null;
  quality: VideoQuality;
}

/** Encoders refuse an image smaller than this. */
const MIN_CROP_SIDE = 32;
/** How long a new mark lasts until its ends are moved. */
const MARK_SECONDS = 3;

export const untouched = (duration: number): VideoEdit => ({ segments: [{ start: 0, end: duration, removed: false }], marks: [], crop: null, quality: "original" });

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

/** What stays, in order, joining the neighbors. */
export function keptParts(segments: readonly Segment[]): Segment[] {
  const parts: Segment[] = [];
  for (const segment of segments) {
    if (segment.removed) continue;
    const last = parts.at(-1);
    if (last && last.end === segment.start) parts[parts.length - 1] = { ...last, end: segment.end };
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

/** Cuts alone change nothing: only what is removed, marked, cropped or compressed does. */
export function changesVideo({ segments, marks, crop, quality }: VideoEdit): boolean {
  return Boolean(crop) || quality !== "original" || marks.length > 0 || segments.some(({ removed }) => removed);
}

/** Area left by the crops made one over another, with the even sides that video needs, or null without any. */
export function cropOf(edits: readonly ImageEdit[]): Area | null {
  const crops = edits.filter((edit) => edit.type === "crop");
  if (!crops.length) return null;
  const area = crops.reduce((outer, { x, y, w, h }) => ({ x: outer.x + x, y: outer.y + y, w, h }), { x: 0, y: 0, w: 0, h: 0 });
  return { ...area, w: area.w - (area.w % 2), h: area.h - (area.h % 2) };
}

export const isUsableCrop = (area: Area | null): boolean => !area || Math.min(area.w, area.h) >= MIN_CROP_SIDE;

export const marksAt = (marks: readonly Mark[], time: number): Mark[] => marks.filter(({ start, end }) => time >= start && time < end);

/** A new mark starts at the cursor, or as late as it can to be seen. */
export function newMarkRange(time: number, duration: number): TimeRange {
  const start = Math.max(0, Math.min(time, duration - MIN_SECONDS));
  return { start, end: Math.min(duration, start + MARK_SECONDS) };
}

export type MarkPart = "start" | "end" | "whole";

/** Moves a mark, or only when it appears or disappears, without leaving the video. */
export function shiftedMark(mark: Mark, part: MarkPart, seconds: number, duration: number): Mark {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  if (part === "start") return { ...mark, start: clamp(mark.start + seconds, 0, mark.end - MIN_SECONDS) };
  if (part === "end") return { ...mark, end: clamp(mark.end + seconds, mark.start + MIN_SECONDS, duration) };
  const by = clamp(seconds, -mark.start, duration - mark.end);
  return { ...mark, start: mark.start + by, end: mark.end + by };
}

/** Row of each mark, so the ones that share some time do not cover each other. */
export function lanesOf(marks: readonly Mark[]): Map<number, number> {
  const ends: number[] = [];
  const lanes = new Map<number, number>();
  for (const { id, start, end } of marks.toSorted((a, b) => a.start - b.start || a.id - b.id)) {
    const free = ends.findIndex((last) => last <= start);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = end;
    lanes.set(id, lane);
  }
  return lanes;
}
