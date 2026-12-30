// Records the screen with the engine of the page, for the hosts that can offer it. The system or the
// browser shows its own picker and its own way to stop sharing.
import type { ScreenRecording } from "@/host.ts";

// H.264 plays everywhere; WebM is what the browsers without that encoder write best.
const TYPES_WITH_SOUND = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"];
// With a sound codec and no sound, WebKitGTK waits for it forever and writes an empty file.
const TYPES_WITHOUT_SOUND = ["video/mp4;codecs=avc1.42E01E", "video/webm;codecs=vp9", "video/webm", "video/mp4"];
const CHUNK_MS = 1000;
/** A system that shares a screen but gives no image must fail at the start, not after a long recording. */
const FIRST_IMAGE_MS = 5000;

export interface ScreenEnv {
  isSecureContext?: boolean;
  navigator?: { userAgent?: string; mediaDevices?: Partial<Pick<MediaDevices, "getDisplayMedia">> };
  MediaRecorder?: typeof MediaRecorder;
  VideoEncoder?: unknown;
  document?: Pick<Document, "createElement">;
}

interface Recorder {
  /** Resolves when it stops, also by itself. */
  ended: Promise<void>;
  stop(): void;
  file(): Promise<{ extension: string; blob: Blob } | null>;
}

/** Its `MediaRecorder` writes damaged videos, so the image is encoded with WebCodecs there. */
function isWebKitGtk({ navigator }: ScreenEnv): boolean {
  const agent = navigator?.userAgent ?? "";
  return /Linux/.test(agent) && /AppleWebKit/.test(agent) && !/Chrom(?:e|ium)|Android/.test(agent);
}

/**
 * WebKit for macOS closes the whole app when a page asks for the screen before its graphics process has
 * started. Reading a canvas back waits for that process.
 */
function wakeGraphics({ navigator, document }: ScreenEnv): void {
  const agent = navigator?.userAgent ?? "";
  if (!document || !/Macintosh/.test(agent) || /Chrom(?:e|ium)|Firefox/.test(agent)) return;
  const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 600 });
  const context = canvas.getContext("2d");
  context?.fillRect(0, 0, 600, 600);
  context?.getImageData(0, 0, 1, 1);
}

export function canRecordScreen(env: ScreenEnv): boolean {
  if (env.isSecureContext !== true || typeof env.navigator?.mediaDevices?.getDisplayMedia !== "function") return false;
  if (isWebKitGtk(env)) return typeof env.VideoEncoder === "function";
  return typeof env.MediaRecorder === "function" && TYPES_WITH_SOUND.some((type) => env.MediaRecorder?.isTypeSupported(type));
}

/** Must start inside a click. Null when the user or the system does not allow it. */
export async function recordScreen(env: ScreenEnv): Promise<ScreenRecording | null> {
  let stream: MediaStream;
  wakeGraphics(env);
  try {
    stream = await (env.navigator?.mediaDevices as Pick<MediaDevices, "getDisplayMedia">).getDisplayMedia({ video: true, audio: true });
  } catch (cause) {
    const name = (cause as { name?: unknown } | null)?.name;
    // WebKitGTK reports a picker that was closed as a constraint that nothing meets.
    if (name === "NotAllowedError" || (name === "OverconstrainedError" && isWebKitGtk(env))) return null;
    throw cause;
  }
  const release = () => { for (const track of stream.getTracks()) track.stop(); };
  try {
    const size = await firstImage(env, stream);
    const recorder = isWebKitGtk(env) ? await frameRecorder(stream, size) : streamRecorder(env, stream);
    return recordingOf(recorder, stream, release);
  } catch (cause) {
    release();
    throw cause;
  }
}

async function firstImage({ document }: ScreenEnv, stream: MediaStream): Promise<{ width: number; height: number }> {
  if (!document) return { width: 0, height: 0 };
  const video = document.createElement("video");
  video.muted = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("the shared screen gives no image")), FIRST_IMAGE_MS);
      video.addEventListener("loadeddata", () => resolve(), { once: true });
      stream.getVideoTracks()[0]?.addEventListener("ended", () => reject(new Error("the screen is no longer shared")), { once: true });
      video.srcObject = stream;
      void video.play().catch(() => {});
    });
    return { width: video.videoWidth, height: video.videoHeight };
  } finally {
    clearTimeout(timer);
    video.srcObject = null;
  }
}

async function frameRecorder(stream: MediaStream, size: { width: number; height: number }): Promise<Recorder> {
  const { recordFrames } = await import("@/video/index.ts");
  return recordFrames(stream.getVideoTracks()[0] as MediaStreamVideoTrack, size);
}

function streamRecorder(env: ScreenEnv, stream: MediaStream): Recorder {
  const Engine = env.MediaRecorder as typeof MediaRecorder;
  const types = stream.getAudioTracks().length ? TYPES_WITH_SOUND : TYPES_WITHOUT_SOUND;
  const recorder = new Engine(stream, { mimeType: types.find((type) => Engine.isTypeSupported(type)) });
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", ({ data }) => { if (data.size) chunks.push(data); });
  const ended = new Promise<void>((resolve) => { recorder.addEventListener("stop", () => resolve(), { once: true }); });
  recorder.start(CHUNK_MS);
  return {
    ended,
    stop() { if (recorder.state !== "inactive") recorder.stop(); },
    async file() {
      const type = (recorder.mimeType || "video/webm").split(";")[0];
      return chunks.length ? { extension: type === "video/mp4" ? "mp4" : "webm", blob: new Blob(chunks, { type }) } : null;
    },
  };
}

function recordingOf(recorder: Recorder, stream: MediaStream, release: () => void): ScreenRecording {
  let isCancelled = false;
  // Sound can last longer than the image, for example when the recorded window is closed.
  const image = stream.getVideoTracks()[0];
  image?.addEventListener("ended", () => recorder.stop());
  // It can also have ended while the recorder was being prepared.
  if (image?.readyState === "ended") recorder.stop();
  const ended = recorder.ended.then(release);
  return {
    ended,
    async stop() {
      recorder.stop();
      await ended;
      return isCancelled ? null : recorder.file();
    },
    cancel() {
      isCancelled = true;
      recorder.stop();
      release();
    },
  };
}
