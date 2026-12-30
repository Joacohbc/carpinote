// Trims and compresses videos with the codecs of the browser. Every result is checked before it can replace a video.
import {
  BlobSource,
  BufferTarget,
  Conversion,
  EncodedPacketSink,
  Input,
  MovOutputFormat,
  Mp4OutputFormat,
  MP4,
  Output,
  Quality,
  QTFF,
  VideoSampleSink,
  WEBM,
  WebMOutputFormat,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import type { ConversionOptions, InputVideoTrack, VideoCodec } from "mediabunny";
import { extensionOf, mimeFor } from "@/assets/media.ts";
import { QUALITY_FACTORS } from "@/video/source.ts";
import type { TimeRange, VideoQuality } from "@/video/source.ts";

/**
 * How much the whole video may move to keep its sound without encoding it. A block of sound lasts up to
 * 128 ms at 8 kHz; sound and image move together, so they stay in sync.
 */
const SHIFT_TOLERANCE_SECONDS = 0.15;
/** Containers round the times to thousandths. */
const ROUNDING_SECONDS = 0.002;
/** Packets and frames do not end exactly at the requested time. */
const DURATION_TOLERANCE_SECONDS = 0.5;
/** Below 128 kb/s a small H.264 video gets the level 1b, which Chrome refuses to play. */
const MIN_BITRATE = 200_000;

/** A saving smaller than this is not worth the lost quality. */
const MIN_SAVING = 0.05;

export type VideoFailure = "unreadable" | "unsupported" | "invalid" | "notSmaller";

export class VideoError extends Error {
  readonly reason: VideoFailure;

  constructor(reason: VideoFailure) {
    super(reason);
    this.reason = reason;
  }
}

export interface ConvertOptions {
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

export const openInput = (blob: Blob) => new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM] });

export function outputFormat(name: string) {
  const extension = extensionOf(name);
  if (extension === "webm") return new WebMOutputFormat();
  return extension === "mov" ? new MovOutputFormat() : new Mp4OutputFormat();
}

async function firstVideoTrack(input: Input): Promise<InputVideoTrack> {
  const track = await input.getPrimaryVideoTrack().catch(() => null);
  if (!track) throw new VideoError("unreadable");
  return track;
}

interface Size {
  width: number;
  height: number;
}

/** Codec to write the image of the video again, or null when this engine cannot do it. */
async function codecFor(track: InputVideoTrack, name: string, size: Size | null = null): Promise<VideoCodec | null> {
  const [source, width, height, canDecode] = await Promise.all([track.getCodec(), track.getCodedWidth(), track.getCodedHeight(), track.canDecode()]);
  if (!canDecode) return null;
  const mp4: VideoCodec[] = ["avc", "hevc", "vp9", "av1"];
  // WebKitGTK ignores the bitrate of VP9 and leaves a blurry image, so WebM prefers VP8.
  const candidates: VideoCodec[] = extensionOf(name) === "webm" ? ["vp8", "vp9", "av1"] : [...(source ? [source] : []), ...mp4.filter((codec) => codec !== source)];
  return getFirstEncodableVideoCodec(candidates, size ?? { width, height });
}

/**
 * A fraction of the bitrate of the source, or all of it to keep the quality. The image is never scaled:
 * WebKitGTK writes videos that nothing can play when it has to resize them. `size` is only for a cropped one.
 */
export async function encodingOf(track: InputVideoTrack, name: string, quality: VideoQuality, size: Size | null = null): Promise<{ codec: VideoCodec; quality: Quality } | null> {
  const codec = await codecFor(track, name, size);
  if (!codec) return null;
  const { averageBitrate } = await track.computePacketStats();
  return { codec, quality: new Quality({ bitrate: Math.max(MIN_BITRATE, Math.round(averageBitrate * QUALITY_FACTORS[quality])) }) };
}

async function run(blob: Blob, name: string, options: Pick<ConversionOptions, "trim" | "video" | "copy">, { signal, onProgress }: ConvertOptions): Promise<Blob> {
  const input = openInput(blob);
  const target = new BufferTarget();
  try {
    // The tags of the source can hold its location, or a cover that shows the removed part.
    const conversion = await Conversion.init({ input, output: new Output({ format: outputFormat(name), target }), showWarnings: false, tags: {}, ...options });
    // A discarded track would silently leave the video without its sound or its image.
    if (!conversion.isValid || conversion.discardedTracks.length) throw new VideoError("unsupported");
    if (onProgress) conversion.onProgress = onProgress;
    const cancel = () => { void conversion.cancel(); };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
    return new Blob([target.buffer as ArrayBuffer], { type: mimeFor(name) });
  } finally {
    input.dispose();
  }
}

interface VideoCheck {
  tracks: number;
  isEncoded?: boolean;
  isTrimmed?: boolean;
}

/** Some engines produce files that they cannot play, so an encoded result must also decode. */
export async function checkVideo(result: Blob, seconds: number, { tracks: expected, isEncoded = false, isTrimmed = false }: VideoCheck): Promise<void> {
  const after = openInput(result);
  try {
    const [tracks, duration] = await Promise.all([after.getTracks(), after.computeDuration()]);
    if (tracks.length !== expected || Math.abs(duration - seconds) > DURATION_TOLERANCE_SECONDS) throw new VideoError("invalid");
    if (isTrimmed) {
      const starts = await Promise.all(tracks.map((track) => track.getFirstTimestamp()));
      // Players skip what comes before zero, but it would still be in the file.
      if (starts.some((start) => start < -ROUNDING_SECONDS)) throw new VideoError("invalid");
    }
    if (!isEncoded) return;
    const track = await firstVideoTrack(after);
    const sample = await new VideoSampleSink(track).getSample((await track.computeDuration()) / 2);
    if (!sample) throw new VideoError("invalid");
    sample.close();
  } catch (cause) {
    throw cause instanceof VideoError ? cause : new VideoError("invalid");
  } finally {
    after.dispose();
  }
}

async function countTracks(blob: Blob): Promise<number> {
  const input = openInput(blob);
  try {
    return (await input.getTracks()).length;
  } finally {
    input.dispose();
  }
}

/** Whether a compressed video saves enough over the same `share` of its source. */
export function isWorthIt(source: Blob, result: Blob, share: number, quality: VideoQuality): boolean {
  return quality === "original" || result.size <= source.size * share * (1 - MIN_SAVING);
}

export interface VideoDescription {
  /** In seconds, with the sound when it lasts longer; also for recordings whose header does not declare it. */
  duration: number;
  canCompress: boolean;
}

/** Runs `work` on the video track; whatever fails while reading it means that the file is not readable. */
export async function reading<T>(blob: Blob, work: (track: InputVideoTrack, input: Input) => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const input = openInput(blob);
  let cancel = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => { cancel = () => reject(new Error("cancelled")); });
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([firstVideoTrack(input).then((track) => work(track, input)), cancelled]);
  } catch (cause) {
    signal?.throwIfAborted();
    throw cause instanceof VideoError ? cause : new VideoError("unreadable");
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}

export function describeVideo(blob: Blob, name: string): Promise<VideoDescription> {
  return reading(blob, async (track, input) => {
    const duration = await input.computeDuration();
    if (!(duration > 0)) throw new VideoError("unreadable");
    return { duration, canCompress: Boolean(await codecFor(track, name)) };
  });
}

export interface VideoRequest {
  range: TimeRange;
  quality: VideoQuality;
}

export interface ConvertedVideo {
  blob: Blob;
  /** Where the video really starts: one that cannot be encoded again only starts at a key frame. */
  start: number;
}

function planFor(blob: Blob, name: string, { range, quality }: VideoRequest, signal?: AbortSignal) {
  return reading(blob, async (track, input) => {
    const sink = new EncodedPacketSink(track);
    const [key, shown] = await Promise.all([sink.getKeyPacket(range.start, { verifyKeyPackets: true }), sink.getPacket(range.start)]);
    // Any frame between the key one and the cut is part of what was removed.
    const isAtKeyFrame = !key || key.timestamp === shown?.timestamp;
    const mustEncode = quality !== "original" || !isAtKeyFrame;
    const encoding = mustEncode ? await encodingOf(track, name, quality) : null;
    return { encoding, keyFrame: Math.max(0, key?.timestamp ?? 0), isAtKeyFrame, duration: await input.computeDuration() };
  }, signal);
}

/**
 * Keeps the requested part at the requested quality. The image is only encoded again to compress it or
 * when the cut is not at a key frame, because copying would leave the removed part hidden in the file.
 */
export async function convertVideo(blob: Blob, name: string, request: VideoRequest, options: ConvertOptions = {}): Promise<ConvertedVideo> {
  const { range, quality } = request;
  const { encoding, keyFrame, isAtKeyFrame, duration } = await planFor(blob, name, request, options.signal);
  options.signal?.throwIfAborted();
  if (quality !== "original" && !encoding) throw new VideoError("unsupported");
  const start = encoding || isAtKeyFrame ? range.start : keyFrame;
  const isCut = start > 0 || range.end < duration;
  const result = await run(blob, name, {
    trim: { start, end: range.end },
    // Only the image is ever encoded again: not every engine can write the sound of an MP4.
    // A track that can only start earlier is discarded, and then the whole video is refused.
    // By default a copied sound brings some of what was before the cut, to decode better.
    copy: { mode: encoding ? "preferred" : "forced", boundaryPolicy: isCut ? "shrink" : "expand", shiftTolerance: SHIFT_TOLERANCE_SECONDS, boundaryTolerance: SHIFT_TOLERANCE_SECONDS },
    ...(encoding ? { video: { ...encoding, forceTranscode: true } } : {}),
  }, options);
  options.signal?.throwIfAborted();
  await checkVideo(result, range.end - start, { tracks: await countTracks(blob), isEncoded: Boolean(encoding), isTrimmed: isCut });
  options.signal?.throwIfAborted();
  if (!isWorthIt(blob, result, (range.end - start) / duration, quality)) throw new VideoError("notSmaller");
  return { blob: result, start };
}

/** Browsers write recordings without their length or an index; writing them again adds both. */
export async function seekableVideo(blob: Blob, name: string): Promise<Blob> {
  const { duration } = await describeVideo(blob, name);
  const result = await run(blob, name, { copy: { mode: "forced", shiftTolerance: Infinity } }, {});
  await checkVideo(result, duration, { tracks: await countTracks(blob) });
  return result;
}
