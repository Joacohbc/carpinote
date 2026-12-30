// What the editor needs to know about videos before it loads the video tools.
import { extensionOf } from "@/assets/media.ts";
import type { ChipInfo } from "@/assets/media.ts";

const EDITABLE_EXTENSIONS = ["mp4", "m4v", "mov", "webm"];

/** Shortest video that can be left after trimming, in seconds. */
export const MIN_SECONDS = 0.1;

/** Part of the bitrate of the source that each quality keeps. */
export const QUALITY_FACTORS = { original: 1, high: 0.6, medium: 0.35, low: 0.15 } as const;

export type VideoQuality = keyof typeof QUALITY_FACTORS;

export function isEditableVideo(item: Partial<Pick<ChipInfo, "media" | "name">> | null | undefined): boolean {
  return item?.media === "video" && EDITABLE_EXTENSIONS.includes(extensionOf(item.name));
}

export interface TimeRange {
  start: number;
  end: number;
}

/** Moves one end of the range without crossing the other or leaving the video. */
export function movedRange(range: TimeRange, change: Partial<TimeRange>, duration: number): TimeRange {
  const start = change.start === undefined ? range.start : Math.min(Math.max(0, change.start), Math.max(0, range.end - MIN_SECONDS));
  const end = change.end === undefined ? range.end : Math.max(Math.min(duration, change.end), Math.min(duration, start + MIN_SECONDS));
  return { start, end };
}

/** `1:02:03.4`, with hours only when there are any. */
export function formatTime(seconds: number): string {
  const tenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
  const hours = Math.floor(tenths / 36000);
  const minutes = Math.floor(tenths / 600) % 60;
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
