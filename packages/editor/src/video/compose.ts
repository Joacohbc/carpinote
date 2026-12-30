// Creates the edited video: joins the segments that stay, draws their marks and crops the image.
import { BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, Output, PCM_AUDIO_CODECS, VideoSample, VideoSampleSink, VideoSampleSource } from "mediabunny";
import type { InputAudioTrack, InputVideoTrack } from "mediabunny";
import { mimeFor } from "@/assets/media.ts";
import { pixelate } from "@/annotate/edits.ts";
import { drawLayers } from "@/annotate/layers.ts";
import { VideoError, checkVideo, convertVideo, encodingOf, isWorthIt, openInput, outputFormat, reading } from "@/video/convert.ts";
import { belongsTo, cutSamples, frameTiming, imageEnd, markSlices, placed } from "@/video/joints.ts";
import { keptParts, secondsOf } from "@/video/timeline.ts";
import type { ConvertOptions, ConvertedVideo } from "@/video/convert.ts";
import type { Placed, Timing } from "@/video/joints.ts";
import type { TimeRange } from "@/video/source.ts";
import type { Area, Mark, Segment, VideoEdit } from "@/video/timeline.ts";

const canvasOf = (width: number, height: number): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { width, height });

/** Draws a mark over the image that `canvas` already has. */
export function drawMark(canvas: HTMLCanvasElement, { layers, edits }: Pick<Mark, "layers" | "edits">): void {
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.save();
  for (const edit of edits) if (edit.type === "pixelate") pixelate(canvas, edit);
  context.restore();
  drawLayers(context, layers);
}

// H.264 needs even sides.
const even = (size: number): number => size - (size % 2);
const evenly = async (size: Promise<number>): Promise<number> => even(await size);

/** Paints each frame with the size that it has on screen. */
function framePainter(width: number, height: number, crop: Area | null) {
  const whole = canvasOf(width, height);
  const cropped = crop && canvasOf(crop.w, crop.h);
  return (sample: VideoSample, marks: readonly Mark[], timing: Timing): VideoSample => {
    const context = whole.getContext("2d") as CanvasRenderingContext2D;
    context.clearRect(0, 0, width, height);
    // A recorded window can change its size, so each frame fits in the first one.
    sample.drawWithFit(context, { fit: "contain" });
    for (const mark of marks) drawMark(whole, mark);
    if (crop && cropped) {
      const context = cropped.getContext("2d") as CanvasRenderingContext2D;
      context.clearRect(0, 0, crop.w, crop.h);
      context.drawImage(whole, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    }
    return new VideoSample(cropped ?? whole, timing);
  };
}

type Paint = ReturnType<typeof framePainter> | null;

async function writeImage(track: InputVideoTrack, source: VideoSampleSource, parts: readonly Placed<Segment>[], marks: readonly Mark[], paint: Paint, { signal, onProgress }: ConvertOptions, seconds: number): Promise<void> {
  const sink = new VideoSampleSink(track);
  for (const part of parts) {
    const until = await imageEndOf(track, part);
    for await (const sample of sink.samples(part.start, until)) {
      try {
        signal?.throwIfAborted();
        const timing = frameTiming(part, sample, until);
        if (paint) {
          const from = Math.max(part.start, sample.timestamp);
          for (const slice of markSlices({ start: from, end: from + timing.duration }, marks)) {
            const frame = paint(sample, slice.marks, { timestamp: timing.timestamp + slice.start - from, duration: slice.end - slice.start });
            try {
              await source.add(frame);
            } finally {
              frame.close();
            }
          }
        } else {
          sample.setTimestamp(timing.timestamp);
          sample.setDuration(timing.duration);
          await source.add(sample);
        }
        onProgress?.(Math.min(1, timing.timestamp / seconds));
      } finally {
        sample.close();
      }
    }
  }
  source.close();
}

const imageEndOf = async (track: InputVideoTrack, range: TimeRange): Promise<number> => imageEnd(range, await new EncodedPacketSink(track).getPacket(range.end - 1e-4));

/** The sound is copied, because not every engine can write the one of an MP4. */
async function* soundOf(track: InputAudioTrack, codec: string, parts: readonly Placed<Segment>[]) {
  const sink = new EncodedPacketSink(track);
  const isUncompressed = (PCM_AUDIO_CODECS as readonly string[]).includes(codec);
  const sampleRate = await track.getSampleRate();
  for (const part of parts) {
    const first = await sink.getPacket(part.start) ?? await sink.getFirstPacket();
    if (!first) return;
    for await (const packet of sink.packets(first)) {
      if (packet.timestamp >= part.end) break;
      const place = (time: number) => Math.max(0, part.offset + time - part.start);
      if (isUncompressed) {
        const cut = cutSamples(part, packet, packet.data.length, sampleRate);
        if (cut) yield packet.clone({ data: packet.data.slice(cut.from, cut.to), timestamp: place(cut.timestamp), duration: cut.duration });
      } else if (belongsTo(part, packet, part === parts.at(-1))) yield packet.clone({ timestamp: place(packet.timestamp) });
    }
  }
}

async function joinParts(blob: Blob, name: string, { segments, marks, crop: wanted, quality }: VideoEdit, options: ConvertOptions): Promise<Blob> {
  const input = openInput(blob);
  const target = new BufferTarget();
  const output = new Output({ format: outputFormat(name), target });
  try {
    const [images, sounds] = await Promise.all([input.getVideoTracks(), input.getAudioTracks()]);
    // A second image would silently disappear.
    if (images.length !== 1) throw new VideoError("unsupported");
    const [track] = images;
    const [width, height, rotation, flip] = await Promise.all([evenly(track.getDisplayWidth()), evenly(track.getDisplayHeight()), track.getRotation(), track.getFlip()]);
    const crop = wanted && { ...wanted, w: even(Math.min(wanted.w, width - wanted.x)), h: even(Math.min(wanted.h, height - wanted.y)) };
    const encoding = await encodingOf(track, name, quality, crop && { width: crop.w, height: crop.h });
    if (!encoding) throw new VideoError("unsupported");
    const parts = placed(keptParts(segments));
    const isPainted = Boolean(crop) || rotation !== 0 || flip || marks.length > 0;
    const paint = isPainted ? framePainter(width, height, crop) : null;
    const image = new VideoSampleSource({ ...encoding, sizeChangeBehavior: "contain" });
    output.addVideoTrack(image);
    const audible: (() => Promise<void>)[] = [];
    for (const sound of sounds) {
      const [codec, decoderConfig] = await Promise.all([sound.getCodec(), sound.getDecoderConfig()]);
      if (!codec || !decoderConfig) throw new VideoError("unsupported");
      const packets = soundOf(sound, codec, parts);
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
    await Promise.all([writeImage(track, image, parts, marks, paint, options, seconds), ...audible.map((write) => write())]);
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
  const [{ start, end }] = parts;
  if (parts.length === 1 && !edit.marks.length && !edit.crop) {
    const range = { start, end: await reading(blob, (track) => imageEndOf(track, { start, end }), options.signal) };
    return convertVideo(blob, name, { range, quality: edit.quality }, options);
  }
  const result = await joinParts(blob, name, edit, options);
  options.signal?.throwIfAborted();
  const isOnlyCut = !edit.crop && !edit.marks.length;
  const total = edit.segments.at(-1)?.end ?? end;
  if (isOnlyCut && !isWorthIt(blob, result, secondsOf(edit.segments) / total, edit.quality)) throw new VideoError("notSmaller");
  return { blob: result, start };
}
