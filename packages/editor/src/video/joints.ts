// Where each frame and each block of sound of the source goes when the parts that stay are joined.
import { MIN_SECONDS } from "@/video/source.ts";
import type { TimeRange } from "@/video/source.ts";

export interface Timing {
  timestamp: number;
  duration: number;
}

export type Placed<T extends TimeRange> = T & { offset: number };

/** Each part with the time where it starts in the new video. */
export function placed<T extends TimeRange>(parts: readonly T[]): Placed<T>[] {
  let offset = 0;
  return parts.map((part) => {
    const result = { ...part, offset };
    offset += part.end - part.start;
    return result;
  });
}

const EPSILON = 1e-4;

/**
 * Where the image of a part ends. A cut falls inside a frame that the editor already shows as the next
 * part, so that frame must not stay: it could be what was cut out. One that had been on screen for longer,
 * as in a recording of a still screen, belongs to both.
 */
export function imageEnd({ start, end }: TimeRange, last: Timing | null): number {
  const isCut = last && last.timestamp > start + EPSILON && last.timestamp + last.duration > end + EPSILON;
  return isCut && end - last.timestamp < MIN_SECONDS ? last.timestamp : end;
}

/** Time of a frame in the new video. The last one of a part lasts until the part ends. */
export function frameTiming({ start, end, offset }: Placed<TimeRange>, frame: Timing, until: number): Timing {
  const from = Math.max(start, frame.timestamp);
  const next = frame.timestamp + frame.duration;
  return { timestamp: offset + from - start, duration: Math.max(0, (next >= until - EPSILON ? end : next) - from) };
}

/**
 * Whether a compressed block goes in the part: only when nothing of it comes from what was removed. Its data
 * also reaches the time of the next block, which a decoder mixes with whatever follows, so the last one before
 * another part needs that room too. What is left out is an instant of silence.
 */
export function belongsTo({ start, end }: TimeRange, { timestamp, duration }: Timing, isLastPart: boolean): boolean {
  return timestamp >= start - EPSILON && timestamp + duration * (isLastPart ? 1 : 2) <= end + EPSILON;
}

/** Bytes of an uncompressed block inside the part: these blocks can last long, but can be cut anywhere. */
export function cutSamples({ start, end }: TimeRange, { timestamp, duration }: Timing, bytes: number, sampleRate: number): (Timing & { from: number; to: number }) | null {
  const samples = Math.round(duration * sampleRate);
  const first = Math.max(0, Math.round((start - timestamp) * sampleRate));
  const last = Math.min(samples, Math.round((end - timestamp) * sampleRate));
  if (first >= last) return null;
  const size = bytes / samples;
  return { from: first * size, to: last * size, timestamp: timestamp + first / sampleRate, duration: (last - first) / sampleRate };
}

/**
 * Splits the time of a frame where marks appear or disappear, with the ones that each piece shows. A frame of
 * a still screen can last seconds. A mark never starts or ends just inside a frame: it covers it whole, because
 * it could be there to hide it.
 */
export function markSlices<T extends TimeRange>({ start: from, end: to }: TimeRange, marks: readonly T[]): (TimeRange & { marks: T[] })[] {
  const shown = marks.filter(({ start, end }) => start < to - EPSILON && end > from + EPSILON).map((mark) => ({
    mark,
    start: mark.start - from < MIN_SECONDS ? from : mark.start,
    end: to - mark.end < MIN_SECONDS ? to : mark.end,
  }));
  // Rounding leaves edges that should be the same a hair apart, and nothing would cover the image between them.
  const edges = [from, to, ...shown.flatMap(({ start, end }) => [start, end])].sort((a, b) => a - b).filter((edge, i, all) => !i || edge - all[i - 1] > EPSILON);
  return edges.slice(1).map((end, i) => {
    const start = edges[i];
    return { start, end, marks: shown.filter((one) => one.start <= start + EPSILON && one.end >= end - EPSILON).map(({ mark }) => mark) };
  });
}
