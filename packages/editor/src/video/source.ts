// What the editor needs to know about videos before it loads the video tools.
import { extensionOf } from "@/assets/media.ts";
import type { ChipInfo } from "@/assets/media.ts";

const EDITABLE_EXTENSIONS = ["mp4", "m4v", "mov", "webm"];

/** Shortest piece of a video that can be cut, in seconds. */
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

/** `1:02:03.4`, with hours only when there are any. */
export function formatTime(seconds: number): string {
  const tenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
  const hours = Math.floor(tenths / 36000);
  const minutes = Math.floor(tenths / 600) % 60;
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
