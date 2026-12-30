import { describe, expect, it, vi } from "vitest";
import { canRecordScreen, recordScreen } from "@/video/screenRecorder.ts";

const frames = vi.hoisted(() => ({ recordFrames: vi.fn() }));
vi.mock("@/video/index.ts", () => frames);

class FakeTrack extends EventTarget {
  stop = vi.fn();
}

function fakeEnv({ supported = ["video/webm"], failure = null, hasSound = true, ...overrides } = {}) {
  const image = new FakeTrack();
  const sound = new FakeTrack();
  const stream = { getTracks: () => [image, sound], getVideoTracks: () => [image], getAudioTracks: () => (hasSound ? [sound] : []) };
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

const webKitGtk = (options) => {
  const fake = fakeEnv(options);
  fake.env.navigator.userAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15";
  fake.env.VideoEncoder = class {};
  return fake;
};

/** A document whose video gives its first image, or never does. */
const documentWith = (hasImage) => ({
  createElement: () => Object.assign(new EventTarget(), {
    videoWidth: 801,
    videoHeight: 600,
    async play() { if (hasImage) this.dispatchEvent(new Event("loadeddata")); },
  }),
});

describe("canRecordScreen", () => {
  it("needs a secure context, the browser functions and a format that it can write", () => {
    expect(canRecordScreen(fakeEnv().env)).toBe(true);
    for (const env of [fakeEnv({ isSecureContext: false }), fakeEnv({ navigator: {} }), fakeEnv({ MediaRecorder: undefined }), fakeEnv({ supported: [] })]) {
      expect(canRecordScreen(env.env)).toBe(false);
    }
  });

  it("needs WebCodecs instead of a MediaRecorder in WebKitGTK", () => {
    const { env } = webKitGtk();
    expect(canRecordScreen(env)).toBe(true);
    expect(canRecordScreen({ ...env, VideoEncoder: undefined })).toBe(false);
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

  it("starts the graphics process of WebKit in macOS before asking, or the app would close", async () => {
    const steps = [];
    const context = { fillRect: () => {}, getImageData: () => steps.push("canvas") };
    const document = { createElement: () => ({ getContext: () => context }) };
    const record = async (userAgent) => {
      steps.length = 0;
      const { env, getDisplayMedia } = fakeEnv({ document });
      env.navigator.userAgent = userAgent;
      getDisplayMedia.mockImplementation(async () => {
        steps.push("screen");
        throw new DOMException("", "NotAllowedError");
      });
      await recordScreen(env);
      return [...steps];
    };
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
    expect(await record(`${mac} AppleWebKit/605.1.15 (KHTML, like Gecko)`)).toEqual(["canvas", "screen"]);
    expect(await record(`${mac} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36`)).toEqual(["screen"]);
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

  it("does not ask for a sound codec without sound", async () => {
    const supported = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1.42E01E"];
    const { env, recorders } = fakeEnv({ supported, hasSound: false });
    await recordScreen(env);
    expect(recorders[0].mimeType).toBe("video/mp4;codecs=avc1.42E01E");
  });

  it("fails at the start when the shared screen gives no image", async () => {
    vi.useFakeTimers();
    try {
      const { env, image, recorders } = fakeEnv({ document: documentWith(false) });
      const result = expect(recordScreen(env)).rejects.toThrow("no image");
      await vi.advanceTimersByTimeAsync(5000);
      await result;
      expect([image.stop.mock.calls.length, recorders.length]).toEqual([1, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("encodes the image itself in WebKitGTK", async () => {
    const file = { extension: "mp4", blob: new Blob(["video"]) };
    let end;
    const recorder = { ended: new Promise((resolve) => { end = resolve; }), stop: vi.fn(() => end()), file: async () => file };
    frames.recordFrames.mockResolvedValue(recorder);
    const { env, image, recorders } = webKitGtk({ document: documentWith(true) });
    const recording = await recordScreen(env);
    expect(frames.recordFrames).toHaveBeenCalledWith(image, { width: 801, height: 600 });
    expect(await recording.stop()).toBe(file);
    expect([recorders.length, image.stop.mock.calls.length > 0]).toEqual([0, true]);
  });

  it("understands how WebKitGTK reports a closed picker", async () => {
    const failure = new DOMException("Invalid constraint", "OverconstrainedError");
    expect(await recordScreen(webKitGtk({ failure }).env)).toBeNull();
    await expect(recordScreen(fakeEnv({ failure }).env)).rejects.toThrow("Invalid constraint");
  });

  it("ends when the user stopped sharing while the recorder was prepared", async () => {
    const { env, image, recorders } = fakeEnv();
    image.readyState = "ended";
    const recording = await recordScreen(env);
    await recording.ended;
    expect(recorders[0].state).toBe("inactive");
  });
});
