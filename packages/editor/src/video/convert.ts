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

/** How far a cut can be from the requested time before the video has to be encoded again. */
const CUT_TOLERANCE_SECONDS = 0.05;
/**
 * How much the whole video may move to keep its sound without encoding it. A block of sound lasts up to
 * 128 ms at 8 kHz; sound and image move together, so they stay in sync.
 */
const SHIFT_TOLERANCE_SECONDS = 0.15;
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

const openInput = (blob: Blob) => new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM] });

function outputFormat(name: string) {
  const extension = extensionOf(name);
  if (extension === "webm") return new WebMOutputFormat();
  return extension === "mov" ? new MovOutputFormat() : new Mp4OutputFormat();
}

async function firstVideoTrack(input: Input): Promise<InputVideoTrack> {
  const track = await input.getPrimaryVideoTrack().catch(() => null);
  if (!track) throw new VideoError("unreadable");
  return track;
}

/** Codec to write the image of the video again, or null when this engine cannot do it. */
async function codecFor(track: InputVideoTrack, name: string): Promise<VideoCodec | null> {
  const [source, width, height, canDecode] = await Promise.all([track.getCodec(), track.getCodedWidth(), track.getCodedHeight(), track.canDecode()]);
  if (!canDecode) return null;
  const mp4: VideoCodec[] = ["avc", "hevc", "vp9", "av1"];
  // WebKitGTK ignores the bitrate of VP9 and leaves a blurry image, so WebM prefers VP8.
  const candidates: VideoCodec[] = extensionOf(name) === "webm" ? ["vp8", "vp9", "av1"] : [...(source ? [source] : []), ...mp4.filter((codec) => codec !== source)];
  return getFirstEncodableVideoCodec(candidates, { width, height });
}

/**
 * A fraction of the bitrate of the source, or all of it to keep the quality. The size of the image never
 * changes: WebKitGTK writes videos that nothing can play when it has to resize them.
 */
async function encodingOf(track: InputVideoTrack, name: string, quality: VideoQuality): Promise<{ codec: VideoCodec; quality: Quality } | null> {
  const codec = await codecFor(track, name);
  if (!codec) return null;
  const { averageBitrate } = await track.computePacketStats();
  return { codec, quality: new Quality({ bitrate: Math.max(MIN_BITRATE, Math.round(averageBitrate * QUALITY_FACTORS[quality])) }) };
}

async function run(blob: Blob, name: string, options: Pick<ConversionOptions, "trim" | "video" | "copy">, { signal, onProgress }: ConvertOptions): Promise<Blob> {
  const input = openInput(blob);
  const target = new BufferTarget();
  try {
    const conversion = await Conversion.init({ input, output: new Output({ format: outputFormat(name), target }), showWarnings: false, ...options });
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

/** Some engines produce files that they cannot play, so an encoded result must also decode. */
async function check(source: Blob, result: Blob, seconds: number, isEncoded: boolean): Promise<void> {
  const before = openInput(source);
  const after = openInput(result);
  try {
    const [sourceTracks, tracks, duration] = await Promise.all([before.getTracks(), after.getTracks(), after.computeDuration()]);
    if (tracks.length !== sourceTracks.length || Math.abs(duration - seconds) > DURATION_TOLERANCE_SECONDS) throw new VideoError("invalid");
    if (!isEncoded) return;
    const sample = await new VideoSampleSink(await firstVideoTrack(after)).getSample(duration / 2);
    if (!sample) throw new VideoError("invalid");
    sample.close();
  } catch (cause) {
    throw cause instanceof VideoError ? cause : new VideoError("invalid");
  } finally {
    before.dispose();
    after.dispose();
  }
}

export interface VideoDescription {
  /** In seconds, also for recordings whose header does not declare it. */
  duration: number;
  canCompress: boolean;
}

/** Runs `work` on the video track; whatever fails while reading it means that the file is not readable. */
async function reading<T>(blob: Blob, work: (track: InputVideoTrack) => Promise<T>): Promise<T> {
  const input = openInput(blob);
  try {
    return await work(await firstVideoTrack(input));
  } catch (cause) {
    throw cause instanceof VideoError ? cause : new VideoError("unreadable");
  } finally {
    input.dispose();
  }
}

export function describeVideo(blob: Blob, name: string): Promise<VideoDescription> {
  return reading(blob, async (track) => {
    const duration = await track.computeDuration();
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

function planFor(blob: Blob, name: string, { range, quality }: VideoRequest) {
  return reading(blob, async (track) => {
    const key = await new EncodedPacketSink(track).getKeyPacket(range.start);
    const isAtKeyFrame = !key || Math.abs(range.start - key.timestamp) <= CUT_TOLERANCE_SECONDS;
    const mustEncode = quality !== "original" || !isAtKeyFrame;
    const encoding = mustEncode ? await encodingOf(track, name, quality) : null;
    return { encoding, keyFrame: Math.max(0, key?.timestamp ?? 0), isAtKeyFrame, duration: await track.computeDuration() };
  });
}

/**
 * Keeps the requested part at the requested quality. The image is only encoded again to compress it or
 * when the cut is not at a key frame, because copying would leave the removed part hidden in the file.
 */
export async function convertVideo(blob: Blob, name: string, request: VideoRequest, options: ConvertOptions = {}): Promise<ConvertedVideo> {
  const { range, quality } = request;
  const { encoding, keyFrame, isAtKeyFrame, duration } = await planFor(blob, name, request);
  options.signal?.throwIfAborted();
  if (quality !== "original" && !encoding) throw new VideoError("unsupported");
  const start = encoding ? range.start : keyFrame;
  const result = await run(blob, name, {
    trim: { start, end: range.end },
    // Only the image is ever encoded again: not every engine can write the sound of an MP4.
    copy: { mode: encoding ? "preferred" : "forced", shiftTolerance: SHIFT_TOLERANCE_SECONDS },
    ...(encoding ? { video: { ...encoding, forceTranscode: true } } : {}),
  }, options);
  options.signal?.throwIfAborted();
  await check(blob, result, range.end - start, Boolean(encoding));
  options.signal?.throwIfAborted();
  const sizeOfPart = blob.size * ((range.end - start) / duration);
  if (quality !== "original" && result.size > sizeOfPart * (1 - MIN_SAVING)) throw new VideoError("notSmaller");
  return { blob: result, start: isAtKeyFrame ? range.start : start };
}
