// Runs the real library in Node, which has no codecs: like an engine that can only copy the video.
// The encoded path needs a browser and is covered by the offline test of the web app.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BlobSource, EncodedPacketSink, Input, MP4 } from "mediabunny";
import { describe, expect, it } from "vitest";
import { trimVideo, videoDuration } from "@/video/convert.ts";

/** Three seconds at 10 frames per second with a key frame every second, and sound. */
const clip = () => new Blob([readFileSync(join(import.meta.dirname, "../testing/fixtures/clip.mp4"))], { type: "video/mp4" });

async function describeVideo(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const tracks = await input.getTracks();
  const video = await input.getPrimaryVideoTrack();
  let frames = 0;
  for await (const packet of new EncodedPacketSink(video).packets()) if (packet) frames += 1;
  return { types: tracks.map(({ type }) => type).sort(), frames, seconds: await video.computeDuration() };
}

describe("trimVideo without encoders", () => {
  it("copies the image and the sound from a key frame", async () => {
    const { blob, start } = await trimVideo(clip(), "clip.mp4", { start: 1, end: 2 });
    const { types, frames, seconds } = await describeVideo(blob);
    expect(start).toBe(1);
    expect(types).toEqual(["audio", "video"]);
    expect(frames).toBeLessThanOrEqual(11);
    expect(seconds).toBeCloseTo(1, 0);
    expect(blob.type).toBe("video/mp4");
  });

  it("starts at the previous key frame, says so and hides nothing before it", async () => {
    const { blob, start } = await trimVideo(clip(), "clip.mp4", { start: 1.5, end: 3 });
    expect(start).toBe(1);
    expect((await describeVideo(blob)).frames).toBe(20);
  });

  it("does not change the source", async () => {
    const source = clip();
    const before = await source.arrayBuffer();
    await trimVideo(source, "clip.mp4", { start: 0, end: 1 });
    expect(new Uint8Array(await source.arrayBuffer())).toEqual(new Uint8Array(before));
  });

  it("stops when it was cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(trimVideo(clip(), "clip.mp4", { start: 0, end: 1 }, { signal: controller.signal })).rejects.toThrow();
  });
});

describe("unreadable videos", () => {
  it.each([["cut", () => clip().slice(0, 400)], ["empty", () => new Blob([])], ["text", () => new Blob(["not a video"])]])("reports a %s file", async (_name, make) => {
    await expect(videoDuration(make())).rejects.toMatchObject({ reason: "unreadable" });
    await expect(trimVideo(make(), "clip.mp4", { start: 0, end: 1 })).rejects.toMatchObject({ reason: "unreadable" });
  });

  it("measures the length of a good one", async () => {
    expect(await videoDuration(clip())).toBeCloseTo(3, 1);
  });
});
