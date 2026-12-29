// Records the screen with the browser: it shows its own picker and its own "stop sharing" button.
import type { ScreenRecording } from "carpinote-editor";
import type { WebEnv } from "@/lib/env.ts";

// H.264 with AAC plays everywhere; WebM is what the browsers without those encoders write best.
const TYPES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"];
const CHUNK_MS = 1000;

export function canRecordScreen(env: WebEnv): boolean {
  return env.isSecureContext === true
    && typeof env.navigator?.mediaDevices?.getDisplayMedia === "function"
    && typeof env.MediaRecorder === "function"
    && TYPES.some((type) => env.MediaRecorder?.isTypeSupported(type));
}

/** Must start inside a click. Null when the user or the system does not allow it. */
export async function recordScreen(env: WebEnv): Promise<ScreenRecording | null> {
  const Recorder = env.MediaRecorder as typeof MediaRecorder;
  let stream: MediaStream;
  try {
    stream = await (env.navigator?.mediaDevices as Pick<MediaDevices, "getDisplayMedia">).getDisplayMedia({ video: true, audio: true });
  } catch (cause) {
    if ((cause as { name?: unknown } | null)?.name === "NotAllowedError") return null;
    throw cause;
  }
  const release = () => { for (const track of stream.getTracks()) track.stop(); };
  try {
    return recordingOf(new Recorder(stream, { mimeType: TYPES.find((type) => Recorder.isTypeSupported(type)) }), stream, release);
  } catch (cause) {
    release();
    throw cause;
  }
}

function recordingOf(recorder: MediaRecorder, stream: MediaStream, release: () => void): ScreenRecording {
  let chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", ({ data }) => { if (data.size) chunks.push(data); });
  // The recorder also stops by itself when the user stops sharing or the recorded window is closed.
  const ended = new Promise<void>((resolve) => {
    recorder.addEventListener("stop", () => { release(); resolve(); }, { once: true });
  });
  // Sound can last longer than the image, for example when the recorded window is closed.
  stream.getVideoTracks()[0]?.addEventListener("ended", stop);
  recorder.start(CHUNK_MS);

  function stop(): void {
    if (recorder.state !== "inactive") recorder.stop();
  }

  return {
    ended,
    async stop() {
      stop();
      await ended;
      const type = (recorder.mimeType || "video/webm").split(";")[0];
      return chunks.length ? { extension: type === "video/mp4" ? "mp4" : "webm", blob: new Blob(chunks, { type }) } : null;
    },
    cancel() {
      stop();
      release();
      chunks = [];
    },
  };
}
