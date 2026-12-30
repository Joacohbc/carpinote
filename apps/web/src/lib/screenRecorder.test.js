import { describe, expect, it, vi } from "vitest";
import { canRecordScreen, recordScreen } from "@/lib/screenRecorder.ts";
import { createMemoryStorage } from "@/lib/storage.ts";
import { createWebHost } from "@/lib/webHost.ts";

class FakeTrack extends EventTarget {
  stop = vi.fn();
}

function fakeEnv({ supported = ["video/webm"], failure = null, ...overrides } = {}) {
  const image = new FakeTrack();
  const sound = new FakeTrack();
  const stream = { getTracks: () => [image, sound], getVideoTracks: () => [image] };
  const recorders = [];
  class Recorder extends EventTarget {
    static isTypeSupported = (type) => supported.includes(type);
    state = "inactive";

    constructor(_stream, { mimeType }) {
      super();
      this.mimeType = mimeType;
      recorders.push(this);
    }

    start() { this.state = "recording"; }

    stop() {
      this.state = "inactive";
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["end"]) }));
      this.dispatchEvent(new Event("stop"));
    }
  }
  const getDisplayMedia = vi.fn(async () => {
    if (failure) throw failure;
    return stream;
  });
  return { env: { isSecureContext: true, navigator: { mediaDevices: { getDisplayMedia } }, MediaRecorder: Recorder, ...overrides }, image, sound, recorders, getDisplayMedia };
}

describe("canRecordScreen", () => {
  it("needs a secure context, the browser functions and a format that it can write", () => {
    expect(canRecordScreen(fakeEnv().env)).toBe(true);
    for (const env of [fakeEnv({ isSecureContext: false }), fakeEnv({ navigator: {} }), fakeEnv({ MediaRecorder: undefined }), fakeEnv({ supported: [] })]) {
      expect(canRecordScreen(env.env)).toBe(false);
    }
  });

  it("decides whether the host offers it", () => {
    const hostWith = (env) => createWebHost({ env, storage: createMemoryStorage() });
    expect(hostWith(fakeEnv().env).system.recordScreen).toBeTypeOf("function");
    expect(hostWith({ navigator: {} }).system.recordScreen).toBeUndefined();
  });
});

describe("recordScreen", () => {
  it("returns the recorded file and releases the screen", async () => {
    const { env, image, sound, getDisplayMedia } = fakeEnv();
    const recording = await recordScreen(env);
    const { extension, blob } = await recording.stop();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
    expect([extension, blob.type, await blob.text()]).toEqual(["webm", "video/webm", "end"]);
    expect([image.stop, sound.stop].every((stop) => stop.mock.calls.length > 0)).toBe(true);
  });

  it("prefers the MP4 that plays everywhere", async () => {
    const { env } = fakeEnv({ supported: ["video/webm", "video/mp4;codecs=avc1.42E01E,mp4a.40.2"] });
    expect((await (await recordScreen(env)).stop()).extension).toBe("mp4");
  });

  it("ends when the image ends, even if the sound goes on", async () => {
    const { env, image, recorders } = fakeEnv();
    const recording = await recordScreen(env);
    image.dispatchEvent(new Event("ended"));
    await recording.ended;
    expect(recorders[0].state).toBe("inactive");
    expect((await recording.stop()).blob.size).toBe(3);
  });

  it("forgets a cancelled recording", async () => {
    const { env, image } = fakeEnv();
    const recording = await recordScreen(env);
    recording.cancel();
    expect(image.stop).toHaveBeenCalled();
    expect(await recording.stop()).toBeNull();
  });

  it("returns null when the user does not allow it and reports anything else", async () => {
    expect(await recordScreen(fakeEnv({ failure: new DOMException("no", "NotAllowedError") }).env)).toBeNull();
    await expect(recordScreen(fakeEnv({ failure: new DOMException("busy", "NotReadableError") }).env)).rejects.toThrow("busy");
  });

  it("releases the screen when the recorder cannot start", async () => {
    const { env, image } = fakeEnv();
    env.MediaRecorder = class { static isTypeSupported = () => true; constructor() { throw new Error("unsupported"); } };
    await expect(recordScreen(env)).rejects.toThrow("unsupported");
    expect(image.stop).toHaveBeenCalled();
  });
});
