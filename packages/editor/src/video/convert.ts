// Trims videos with the codecs of the browser. Every result is checked before it can replace a video.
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
import type { TimeRange } from "@/video/source.ts";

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

export type VideoFailure = "unreadable" | "unsupported" | "invalid";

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

/** Encoding at the bitrate of the source keeps the quality without making the file larger. */
async function encodingOf(track: InputVideoTrack, name: string): Promise<{ codec: VideoCodec; quality: Quality } | null> {
  const [source, width, height, stats] = await Promise.all([track.getCodec(), track.getCodedWidth(), track.getCodedHeight(), track.computePacketStats()]);
  const mp4: VideoCodec[] = ["avc", "hevc", "vp9", "av1"];
  // WebKitGTK ignores the bitrate of VP9 and leaves a blurry image, so WebM prefers VP8.
  const candidates: VideoCodec[] = extensionOf(name) === "webm" ? ["vp8", "vp9", "av1"] : [...(source ? [source] : []), ...mp4.filter((codec) => codec !== source)];
  const bitrate = Math.max(MIN_BITRATE, Math.round(stats.averageBitrate));
  const codec = await getFirstEncodableVideoCodec(candidates, { width, height, quality: new Quality({ bitrate }) });
  if (!codec || !(await track.canDecode())) return null;
  return { codec, quality: new Quality({ bitrate }) };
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

/** Length in seconds, also for recordings whose header does not declare it. */
export async function videoDuration(blob: Blob): Promise<number> {
  const input = openInput(blob);
  try {
    const track = await firstVideoTrack(input);
    const seconds = await track.computeDuration();
    if (!(seconds > 0)) throw new VideoError("unreadable");
    return seconds;
  } catch (cause) {
    throw cause instanceof VideoError ? cause : new VideoError("unreadable");
  } finally {
    input.dispose();
  }
}

export interface TrimmedVideo {
  blob: Blob;
  /** Where the cut really starts: a video that cannot be encoded again only starts at a key frame. */
  start: number;
}

async function describe(blob: Blob, name: string, start: number) {
  const input = openInput(blob);
  try {
    const track = await firstVideoTrack(input);
    const key = await new EncodedPacketSink(track).getKeyPacket(start);
    const isAtKeyFrame = !key || Math.abs(start - key.timestamp) <= CUT_TOLERANCE_SECONDS;
    return { isAtKeyFrame, keyFrame: Math.max(0, key?.timestamp ?? 0), encoding: isAtKeyFrame ? null : await encodingOf(track, name) };
  } catch (cause) {
    throw cause instanceof VideoError ? cause : new VideoError("unreadable");
  } finally {
    input.dispose();
  }
}

/**
 * Keeps only the requested part. Without encoding again when it starts at a key frame; otherwise the
 * image is encoded, because copying would leave the removed part hidden inside the file.
 */
export async function trimVideo(blob: Blob, name: string, range: TimeRange, options: ConvertOptions = {}): Promise<TrimmedVideo> {
  const { keyFrame, isAtKeyFrame, encoding } = await describe(blob, name, range.start);
  options.signal?.throwIfAborted();
  const start = encoding ? range.start : keyFrame;
  const result = await run(blob, name, {
    trim: { start, end: range.end },
    // Only the image is ever encoded again: not every engine can write the sound of an MP4.
    copy: { mode: encoding ? "preferred" : "forced", shiftTolerance: SHIFT_TOLERANCE_SECONDS },
    ...(encoding ? { video: { ...encoding, forceTranscode: true } } : {}),
  }, options);
  options.signal?.throwIfAborted();
  await check(blob, result, range.end - start, Boolean(encoding));
  return { blob: result, start: isAtKeyFrame ? range.start : start };
}
