// Runs the real library in Node, which has no codecs: like an engine that can only copy the video.
// The encoded path needs a browser and is covered by the offline test of the web app.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BlobSource, BufferTarget, Conversion, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output } from "mediabunny";
import { describe, expect, it } from "vitest";
import { createVideo } from "@/video/compose.ts";
import { convertVideo, describeVideo, seekableVideo } from "@/video/convert.ts";

const fixture = (name) => new Blob([readFileSync(join(import.meta.dirname, "../testing/fixtures", name))], { type: "video/mp4" });
const trim = (blob, range, options) => convertVideo(blob, "clip.mp4", { range, quality: "original" }, options);

/** Three seconds at 10 frames per second with a key frame every second, and sound. */
const clip = () => fixture("clip.mp4");

/** One second of image and three of sound. */
const longSound = () => fixture("long-sound.mp4");

async function contentOf(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const tracks = await input.getTracks();
  const video = await input.getPrimaryVideoTrack();
  let frames = 0;
  for await (const packet of new EncodedPacketSink(video).packets()) if (packet) frames += 1;
  return { types: tracks.map(({ type }) => type).sort(), frames, seconds: await video.computeDuration() };
}

describe("convertVideo without encoders", () => {
  it("copies the image and the sound from a key frame", async () => {
    const { blob, start } = await trim(clip(), { start: 1, end: 2 });
    const { types, frames, seconds } = await contentOf(blob);
    expect(start).toBe(1);
    expect(types).toEqual(["audio", "video"]);
    expect(frames).toBeLessThanOrEqual(11);
    expect(seconds).toBeCloseTo(1, 0);
    expect(blob.type).toBe("video/mp4");
  });

  it("starts at the previous key frame, says so and hides nothing before it", async () => {
    const { blob, start } = await trim(clip(), { start: 1.5, end: 3 });
    expect(start).toBe(1);
    expect((await contentOf(blob)).frames).toBe(20);
  });

  it("copies from a cut inside a key frame, but not from a frame that follows it", async () => {
    // Each frame lasts a tenth of a second.
    const inside = await trim(clip(), { start: 1.05, end: 2 });
    expect(inside.start).toBe(1.05);
    expect((await contentOf(inside.blob)).seconds).toBeCloseTo(0.95, 1);
    expect((await trim(clip(), { start: 1.12, end: 2 })).start).toBe(1);
  });

  it("shortens with the timeline, and refuses what needs an encoder", async () => {
    const piece = (start, end, removed = false) => ({ start, end, removed });
    const edit = { marks: [], crop: null, quality: "original" };
    const { blob, start } = await createVideo(clip(), "clip.mp4", { ...edit, segments: [piece(0, 1, true), piece(1, 1.5), piece(1.5, 2), piece(2, 3, true)] });
    expect(start).toBe(1);
    expect((await contentOf(blob)).seconds).toBeCloseTo(1, 0);
    await expect(createVideo(clip(), "clip.mp4", { ...edit, segments: [piece(0, 1), piece(1, 2, true), piece(2, 3)] })).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("does not change the source", async () => {
    const source = clip();
    const before = await source.arrayBuffer();
    await trim(source, { start: 0, end: 1 });
    expect(new Uint8Array(await source.arrayBuffer())).toEqual(new Uint8Array(before));
  });

  it("refuses to compress instead of returning the same video", async () => {
    await expect(convertVideo(clip(), "clip.mp4", { range: { start: 0, end: 3 }, quality: "low" })).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("stops when it was cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(trim(clip(), { start: 0, end: 1 }, { signal: controller.signal })).rejects.toThrow();
  });

  it("stops while it is still reading the video", async () => {
    const controller = new AbortController();
    const result = trim(clip(), { start: 0, end: 1 }, { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("sound that lasts longer than the image", () => {
  const secondsOf = async (blob) => (await describeVideo(blob, "clip.mp4")).duration;

  it("counts in the length and stays when the video is written again", async () => {
    expect(await secondsOf(longSound())).toBeCloseTo(3, 0);
    const { blob } = await trim(longSound(), { start: 0, end: await secondsOf(longSound()) });
    expect(await secondsOf(blob)).toBeCloseTo(3, 0);
    expect(await secondsOf(await seekableVideo(longSound(), "clip.mp4"))).toBeCloseTo(3, 0);
  });
});

describe("what a cut must not leave in the file", () => {
  const open = (blob) => new Input({ source: new BlobSource(blob), formats: [MP4] });
  const firstTimes = async (blob) => Promise.all((await open(blob).getTracks()).map((track) => track.getFirstTimestamp()));

  it("keeps no block of sound that has something of what was removed", async () => {
    const soundIn = async (blob) => {
      const blocks = [];
      for await (const { timestamp, duration, data } of new EncodedPacketSink(await open(blob).getPrimaryAudioTrack()).packets()) blocks.push({ timestamp, duration, data: Buffer.from(data).toString("hex") });
      return blocks;
    };
    const inside = (await soundIn(clip())).filter(({ timestamp, duration }) => timestamp >= 1 && timestamp + duration <= 2);
    const { blob } = await trim(clip(), { start: 1, end: 2 });
    const kept = await soundIn(blob);
    expect(kept.length).toBeGreaterThan(10);
    expect(kept.map(({ data }) => data)).toEqual(inside.map(({ data }) => data));
    // In sync with the image.
    expect(kept[0].timestamp).toBeCloseTo(inside[0].timestamp - 1, 2);
  });

  it("removes the tags, which can hold the location or a cover", async () => {
    const target = new BufferTarget();
    const tags = { comment: "secret place", images: [{ data: new TextEncoder().encode("secret cover"), mimeType: "image/jpeg", kind: "coverFront" }] };
    const conversion = await Conversion.init({ input: open(clip()), output: new Output({ format: new Mp4OutputFormat(), target }), tags });
    await conversion.execute();
    const source = new Blob([target.buffer]);
    expect(await source.text()).toContain("secret place");
    expect(await source.text()).toContain("secret cover");
    const { blob } = await trim(source, { start: 1, end: 2 });
    expect(await blob.text()).not.toContain("secret");
  });

  it("does not trust a frame that the file marks as a key frame by mistake", async () => {
    const bytes = new Uint8Array(await clip().arrayBuffer());
    const table = Buffer.from(bytes.buffer).indexOf("stss") + 12;
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(table + 4)).toBe(11);
    view.setUint32(table + 4, 16);
    const { blob, start } = await trim(new Blob([bytes]), { start: 1.5, end: 2.5 });
    expect(start).toBe(0);
    expect(Math.min(...await firstTimes(blob))).toBeGreaterThan(-0.002);
  });

  it("refuses a second image that can only start earlier", async () => {
    const track = await open(clip()).getPrimaryVideoTrack();
    const decoderConfig = await track.getDecoderConfig();
    const packets = [];
    for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet);
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const sources = [new EncodedVideoPacketSource("avc"), new EncodedVideoPacketSource("avc")];
    for (const source of sources) output.addVideoTrack(source);
    await output.start();
    // The second one lasts the same with a single key frame.
    const slow = packets.slice(0, 10).map((packet, i) => packet.clone({ timestamp: i * 0.3, duration: 0.3 }));
    const write = async (source, list) => {
      for (const packet of list) await source.add(packet, { decoderConfig });
      source.close();
    };
    await Promise.all([write(sources[0], packets), write(sources[1], slow)]);
    await output.finalize();
    await expect(trim(new Blob([target.buffer]), { start: 2, end: 3 })).rejects.toMatchObject({ reason: "invalid" });
  });
});

describe("unreadable videos", () => {
  it.each([["cut", () => clip().slice(0, 400)], ["empty", () => new Blob([])], ["text", () => new Blob(["not a video"])]])("reports a %s file", async (_name, make) => {
    await expect(describeVideo(make(), "clip.mp4")).rejects.toMatchObject({ reason: "unreadable" });
    await expect(trim(make(), { start: 0, end: 1 })).rejects.toMatchObject({ reason: "unreadable" });
  });

  it("measures the length of a good one", async () => {
    const { duration, canCompress } = await describeVideo(clip(), "clip.mp4");
    expect(duration).toBeCloseTo(3, 1);
    expect(canCompress).toBe(false);
  });
});
