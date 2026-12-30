// Records a video track with WebCodecs, for the engines whose MediaRecorder does not work.
import { AppendOnlyStreamTarget, MediaStreamVideoTrackSource, Mp4OutputFormat, Output, Quality, WebMOutputFormat, getFirstEncodableVideoCodec } from "mediabunny";
import { mimeFor } from "@/assets/media.ts";

const FRAME_RATE = 30;
/** About 4 Mb/s for a 1920 x 1080 screen, enough to read its text. */
const BITS_PER_PIXEL = 0.07;
const MIN_BITRATE = 500_000;

/** H.264 only takes even sizes, and a window can have any. */
const even = (value: number) => value - (value % 2);

export async function recordFrames(track: MediaStreamVideoTrack, size: { width: number; height: number }) {
  const width = even(size.width);
  const height = even(size.height);
  const codec = await getFirstEncodableVideoCodec(["avc", "vp8"], { width, height });
  if (!codec) throw new Error("no video encoder");
  const extension = codec === "avc" ? "mp4" : "webm";
  // The file grows in order, so what was recorded survives an encoder that fails in the middle.
  const parts: Blob[] = [];
  const target = new AppendOnlyStreamTarget(new WritableStream({ write(chunk) { parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>])); } }));
  const format = codec === "avc" ? new Mp4OutputFormat({ fastStart: "fragmented" }) : new WebMOutputFormat({ appendOnly: true });
  const output = new Output({ format, target });
  const source = new MediaStreamVideoTrackSource(track, {
    codec,
    quality: new Quality({ bitrate: Math.max(MIN_BITRATE, Math.round(width * height * FRAME_RATE * BITS_PER_PIXEL)) }),
    // A window can change its size while it is recorded.
    sizeChangeBehavior: "contain",
    ...(width === size.width && height === size.height ? {} : { transform: { width, height } }),
  }, { frameRate: FRAME_RATE });
  let end = () => {};
  const ended = new Promise<void>((resolve) => { end = resolve; });
  source.errorPromise.catch(end);
  output.addVideoTrack(source);
  await output.start();
  let written: Promise<void> | null = null;
  const finish = () => (written ??= output.finalize().catch(() => {}).then(end));
  return {
    ended,
    stop() { void finish(); },
    async file() {
      await finish();
      return parts.length ? { extension, blob: new Blob(parts, { type: mimeFor(`recording.${extension}`) }) } : null;
    },
  };
}
