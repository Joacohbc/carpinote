// The encoder is a fake one: Node has no codecs. Its real use needs WebKitGTK with a screen.
import { beforeEach, expect, it, vi } from "vitest";
import { recordFrames } from "@/video/frameRecorder.ts";

const fake = vi.hoisted(() => ({ codec: "avc", finalize: null, source: null, fail: null, write: null }));
vi.mock("mediabunny", () => ({
  AppendOnlyStreamTarget: class { constructor(stream) { this.stream = stream; } },
  MediaStreamVideoTrackSource: class {
    constructor(_track, config) {
      fake.source = config;
      this.errorPromise = new Promise((_resolve, reject) => { fake.fail = reject; });
    }
  },
  Mp4OutputFormat: class {},
  WebMOutputFormat: class {},
  Quality: class {},
  Output: class {
    constructor({ target }) {
      const writer = target.stream.getWriter();
      fake.write = (text) => writer.write(new TextEncoder().encode(text));
      this.finalize = () => fake.finalize();
    }
    addVideoTrack() {}
    async start() {}
  },
  getFirstEncodableVideoCodec: async () => fake.codec,
}));

beforeEach(() => Object.assign(fake, { codec: "avc", finalize: vi.fn(async () => {}) }));

it("returns what was written, finishing only once", async () => {
  const recorder = await recordFrames({}, { width: 800, height: 600 });
  await fake.write("one ");
  await fake.write("two");
  recorder.stop();
  recorder.stop();
  await recorder.ended;
  const { extension, blob } = await recorder.file();
  expect([extension, blob.type, await blob.text()]).toEqual(["mp4", "video/mp4", "one two"]);
  expect(fake.finalize).toHaveBeenCalledTimes(1);
});

it("keeps what was recorded when the encoder fails", async () => {
  fake.finalize = async () => { throw new Error("encoder"); };
  const recorder = await recordFrames({}, { width: 800, height: 600 });
  await fake.write("twenty minutes");
  fake.fail(new Error("encoder"));
  await recorder.ended;
  expect(await (await recorder.file()).blob.text()).toBe("twenty minutes");
});

it("returns null when nothing was written", async () => {
  fake.finalize = async () => { throw new Error("encoder"); };
  expect(await (await recordFrames({}, { width: 800, height: 600 })).file()).toBeNull();
});

it("rounds the odd sizes that H.264 refuses and leaves the others alone", async () => {
  await recordFrames({}, { width: 801, height: 601 });
  expect(fake.source.transform).toEqual({ width: 800, height: 600 });
  await recordFrames({}, { width: 800, height: 600 });
  expect(fake.source.transform).toBeUndefined();
});

it("writes WebM without H.264 and fails without any encoder", async () => {
  fake.codec = "vp8";
  const recorder = await recordFrames({}, { width: 800, height: 600 });
  await fake.write("x");
  expect((await recorder.file()).extension).toBe("webm");
  fake.codec = null;
  await expect(recordFrames({}, { width: 800, height: 600 })).rejects.toThrow("no video encoder");
});
