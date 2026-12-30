// Records a video track with WebCodecs, for the engines whose MediaRecorder does not work.
import { BufferTarget, MediaStreamVideoTrackSource, Mp4OutputFormat, Output, Quality, WebMOutputFormat, getFirstEncodableVideoCodec } from "mediabunny";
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
  const target = new BufferTarget();
  const output = new Output({ format: codec === "avc" ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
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
  return {
    ended,
    stop() {
      // Finishes at once: the host stops sharing the screen as soon as `ended` resolves.
      written ??= output.finalize();
      written.then(end, end);
    },
    async file() {
      await (written ??= output.finalize());
      const bytes = target.buffer;
      return bytes?.byteLength ? { extension, blob: new Blob([bytes], { type: mimeFor(`recording.${extension}`) }) } : null;
    },
  };
}
