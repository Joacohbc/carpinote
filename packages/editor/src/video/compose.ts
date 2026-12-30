// Creates the edited video: joins the segments that stay, draws their marks and crops the image.
import { EncodedAudioPacketSource, EncodedPacketSink, Output, BufferTarget, VideoSample, VideoSampleSink, VideoSampleSource } from "mediabunny";
import type { InputAudioTrack, InputVideoTrack } from "mediabunny";
import { mimeFor } from "@/assets/media.ts";
import { pixelate } from "@/annotate/edits.ts";
import { drawLayers } from "@/annotate/layers.ts";
import { VideoError, checkVideo, convertVideo, encodingOf, isWorthIt, openInput, outputFormat } from "@/video/convert.ts";
import { keptParts, secondsOf } from "@/video/timeline.ts";
import type { ConvertOptions, ConvertedVideo } from "@/video/convert.ts";
import type { Area, Marks, Segment, VideoEdit } from "@/video/timeline.ts";

const canvasOf = (width: number, height: number): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { width, height });

/** Draws the marks over the image that `canvas` already has. */
export function drawMarks(canvas: HTMLCanvasElement, { layers, edits }: Marks): void {
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.save();
  for (const edit of edits) if (edit.type === "pixelate") pixelate(canvas, edit);
  context.restore();
  drawLayers(context, layers);
}

/** Paints each frame with the size that it has on screen. */
function framePainter(width: number, height: number, crop: Area | null) {
  const whole = canvasOf(width, height);
  const cropped = crop && canvasOf(crop.w, crop.h);
  return (sample: VideoSample, marks: Marks | null, timing: { timestamp: number; duration: number }): VideoSample => {
    sample.draw(whole.getContext("2d") as CanvasRenderingContext2D, 0, 0, width, height);
    if (marks) drawMarks(whole, marks);
    if (crop && cropped) (cropped.getContext("2d") as CanvasRenderingContext2D).drawImage(whole, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    return new VideoSample(cropped ?? whole, timing);
  };
}

type Placed = Segment & { offset: number };

/** Each part with the time where it goes in the new video. */
function placed(parts: readonly Segment[]): Placed[] {
  let offset = 0;
  return parts.map((part) => {
    const result = { ...part, offset };
    offset += part.end - part.start;
    return result;
  });
}

type Paint = ReturnType<typeof framePainter> | null;

async function writeImage(track: InputVideoTrack, source: VideoSampleSource, parts: readonly Placed[], paint: Paint, { signal, onProgress }: ConvertOptions, seconds: number): Promise<void> {
  const sink = new VideoSampleSink(track);
  for (const { start, end, offset, marks } of parts) {
    for await (const sample of sink.samples(start, end)) {
      try {
        signal?.throwIfAborted();
        const from = Math.max(start, sample.timestamp);
        const timing = { timestamp: offset + from - start, duration: Math.max(0, Math.min(end, sample.timestamp + sample.duration) - from) };
        const frame = paint ? paint(sample, marks, timing) : sample;
        if (frame === sample) {
          sample.setTimestamp(timing.timestamp);
          sample.setDuration(timing.duration);
        }
        try {
          await source.add(frame);
        } finally {
          if (frame !== sample) frame.close();
        }
        onProgress?.(Math.min(1, timing.timestamp / seconds));
      } finally {
        sample.close();
      }
    }
  }
  source.close();
}

/** The sound is copied, because not every engine can write the one of an MP4. */
async function* soundOf(track: InputAudioTrack, parts: readonly Placed[]) {
  const sink = new EncodedPacketSink(track);
  for (const { start, end, offset } of parts) {
    const first = await sink.getPacket(start) ?? await sink.getFirstPacket();
    if (!first) return;
    for await (const packet of sink.packets(first)) {
      // Each packet goes with the part that has most of it, so none is repeated or lost.
      const middle = packet.timestamp + packet.duration / 2;
      if (middle >= end) break;
      if (middle >= start) yield packet.clone({ timestamp: Math.max(0, offset + packet.timestamp - start) });
    }
  }
}

async function joinParts(blob: Blob, name: string, { segments, crop, quality }: VideoEdit, options: ConvertOptions): Promise<Blob> {
  const input = openInput(blob);
  const target = new BufferTarget();
  const output = new Output({ format: outputFormat(name), target });
  try {
    const [images, sounds] = await Promise.all([input.getVideoTracks(), input.getAudioTracks()]);
    // A second image would silently disappear.
    if (images.length !== 1) throw new VideoError("unsupported");
    const [track] = images;
    const [width, height, rotation, flip] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), track.getRotation(), track.getFlip()]);
    const encoding = await encodingOf(track, name, quality, crop && { width: crop.w, height: crop.h });
    if (!encoding) throw new VideoError("unsupported");
    const parts = placed(keptParts(segments));
    const isPainted = Boolean(crop) || rotation !== 0 || flip || parts.some(({ marks }) => marks);
    // H.264 needs even sides.
    const paint = isPainted ? framePainter(width - (width % 2), height - (height % 2), crop) : null;
    const image = new VideoSampleSource(encoding);
    output.addVideoTrack(image);
    const audible: (() => Promise<void>)[] = [];
    for (const sound of sounds) {
      const [codec, decoderConfig] = await Promise.all([sound.getCodec(), sound.getDecoderConfig()]);
      if (!codec || !decoderConfig) throw new VideoError("unsupported");
      const packets = soundOf(sound, parts);
      const first = await packets.next();
      // The parts that stay can be all after the end of the sound.
      if (first.done) continue;
      const source = new EncodedAudioPacketSource(codec);
      output.addAudioTrack(source);
      audible.push(async () => {
        await source.add(first.value, { decoderConfig });
        for await (const packet of packets) {
          options.signal?.throwIfAborted();
          await source.add(packet);
        }
        source.close();
      });
    }
    await output.start();
    const seconds = secondsOf(segments);
    await Promise.all([writeImage(track, image, parts, paint, options, seconds), ...audible.map((write) => write())]);
    await output.finalize();
    const result = new Blob([target.buffer as ArrayBuffer], { type: mimeFor(name) });
    await checkVideo(result, seconds, { tracks: 1 + audible.length, isEncoded: true, isTrimmed: true });
    return result;
  } catch (cause) {
    await output.cancel().catch(() => {});
    options.signal?.throwIfAborted();
    throw cause;
  } finally {
    input.dispose();
  }
}

/** One part without marks needs no encoder when it starts at a key frame, so it takes the shorter way. */
export async function createVideo(blob: Blob, name: string, edit: VideoEdit, options: ConvertOptions = {}): Promise<ConvertedVideo> {
  const parts = keptParts(edit.segments);
  const [{ start, end, marks }] = parts;
  if (parts.length === 1 && !marks && !edit.crop) return convertVideo(blob, name, { range: { start, end }, quality: edit.quality }, options);
  const result = await joinParts(blob, name, edit, options);
  options.signal?.throwIfAborted();
  const isOnlyCut = !edit.crop && parts.every((part) => !part.marks);
  const total = edit.segments.at(-1)?.end ?? end;
  if (isOnlyCut && !isWorthIt(blob, result, secondsOf(edit.segments) / total, edit.quality)) throw new VideoError("notSmaller");
  return { blob: result, start };
}
