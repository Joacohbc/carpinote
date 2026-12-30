// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { initCore } from "@/core.ts";
import NoteEditor from "@/NoteEditor.svelte";
import { createFakeHistory, createMemoryHost } from "@/testing/memoryHost.ts";

const compose = vi.hoisted(() => ({ createVideo: vi.fn(), drawMark: vi.fn() }));
vi.mock("@/video/compose.ts", () => compose);
const convert = vi.hoisted(() => ({
  describeVideo: vi.fn(),
  VideoError: class extends Error {
    constructor(reason) {
      super(reason);
      this.reason = reason;
    }
  },
}));
vi.mock("@/video/convert.ts", () => convert);
const excalidraw = vi.hoisted(() => ({ mountScene: vi.fn(), exportStoredScene: vi.fn(), sceneFromMermaid: vi.fn() }));
vi.mock("@/excalidraw/render.ts", () => excalidraw);

const wasm = readFileSync(join(import.meta.dirname, "../../../core-wasm/pkg/carpinote_core_wasm_bg.wasm"));
let opened = null;

beforeAll(async () => {
  await initCore(wasm);
  // Loading it for the first time can take longer than the tests wait.
  await import("@/video/index.ts");
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  HTMLMediaElement.prototype.pause = () => {};
});

beforeEach(() => {
  convert.describeVideo.mockReset().mockResolvedValue({ duration: 8, canCompress: true });
  compose.createVideo.mockReset().mockImplementation(async (_blob, _name, { segments }) => ({ blob: new Blob([new Uint8Array(4)]), start: segments.find(({ removed }) => !removed).start }));
});

afterEach(() => {
  if (opened) unmount(opened.component);
  opened = null;
  document.body.replaceChildren();
});

async function waitFor(predicate, message) {
  for (let i = 0; i < 100; i += 1) {
    flushSync();
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${message}`);
}

const button = (node, label) => [...node.querySelectorAll("button")].find((b) => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
const piece = (start, end, removed = false) => ({ start, end, removed });
const chipOf = (target) => target.querySelector(".doc .nchip");

async function insertVideo(name = "clip.mp4", options = {}) {
  const host = createMemoryHost(options);
  host.queuePick([{ name, bytes: new Uint8Array(9) }]);
  const target = document.body.appendChild(document.createElement("div"));
  const component = mount(NoteEditor, { target, props: { host } });
  opened = { component };
  await waitFor(() => target.querySelector(".doc"), "editor");
  target.querySelector('button[title="Insertar imagen (también pegar o arrastrar)"]').click();
  const chip = await waitFor(() => chipOf(target), "chip");
  chip.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 }));
  const subbar = await waitFor(() => target.querySelector(".subbar"), "subbar");
  return { host, target, component, subbar };
}

async function openEditor(options) {
  const note = await insertVideo("clip.mp4", options);
  button(note.subbar, "Editar video").click();
  const editor = await waitFor(() => note.target.querySelector(".video-editor"), "video editor");
  const timeline = editor.querySelector('input[type="range"]');
  const seek = (seconds) => { timeline.value = String(seconds); timeline.dispatchEvent(new Event("input", { bubbles: true })); flushSync(); };
  const press = (label) => { button(editor, label).click(); flushSync(); };
  return { ...note, editor, seek, press, moveStart: (seconds) => { seek(seconds); press("Empezar aquí"); }, moveEnd: (seconds) => { seek(seconds); press("Terminar aquí"); } };
}

async function createResult({ editor }) {
  button(editor, "Crear video").click();
  return waitFor(() => button(editor, "Reemplazar"), "result");
}

it("replaces the video in one undoable step and keeps it a video", async () => {
  const note = await openEditor();
  expect(button(note.editor, "Crear video").disabled).toBe(true);
  const { staged } = chipOf(note.target).dataset;
  note.moveStart(2);
  note.moveEnd(5);
  const replace = await createResult(note);
  expect(compose.createVideo.mock.calls[0][2]).toEqual({ segments: [piece(0, 2, true), piece(2, 5), piece(5, 8, true)], marks: [], crop: null, quality: "original" });
  expect(chipOf(note.target).dataset.staged).toBe(staged);
  replace.click();
  await waitFor(() => chipOf(note.target).dataset.staged !== staged, "new video");
  expect(chipOf(note.target).dataset).toMatchObject({ media: "video", asset: "clip.mp4", size: "4" });
  note.target.querySelector('button[title="Deshacer (Ctrl+Z)"]').click();
  await waitFor(() => chipOf(note.target).dataset.staged === staged, "original video");
});

it("cuts a piece out of the middle, and undoes and redoes each step", async () => {
  const note = await openEditor();
  const create = button(note.editor, "Crear video");
  for (const seconds of [2, 5]) { note.seek(seconds); note.press("Cortar aquí"); }
  // Cuts alone change nothing.
  expect(create.disabled).toBe(true);
  note.seek(3);
  note.press("Quitar trozo");
  expect(note.editor.textContent).toContain("Duración: 0:05.0");
  expect(note.editor.querySelectorAll(".segment.removed")).toHaveLength(1);
  note.press("Deshacer");
  expect(create.disabled).toBe(true);
  note.press("Rehacer");
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2].segments).toEqual([piece(0, 2), piece(2, 5, true), piece(5, 8)]);
});

const IMAGE = { width: 640, height: 480 };

/** Without a layout the image is centered on the corner, at its own size. */
function pointer(canvas, type, [x, y]) {
  canvas.setPointerCapture = () => {};
  canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x - IMAGE.width / 2, clientY: y - IMAGE.height / 2 }));
}

function draw(note, tool, from, to) {
  const video = note.editor.querySelector("video");
  if (!video.videoWidth) {
    for (const [name, value] of [["videoWidth", IMAGE.width], ["videoHeight", IMAGE.height]]) Object.defineProperty(video, name, { value });
    video.dispatchEvent(new Event("loadeddata"));
    flushSync();
  }
  [...note.editor.querySelectorAll(".tool")].find(({ title }) => title.startsWith(tool)).click();
  flushSync();
  const canvas = note.editor.querySelector(".overlay");
  for (const [type, point] of [["pointerdown", from], ["pointermove", to], ["pointerup", to]]) pointer(canvas, type, point);
  flushSync();
}

const bars = (note) => [...note.editor.querySelectorAll(".mark .body")].map((bar) => bar.getAttribute("aria-label"));

it("draws on the video itself, each thing with its own time", async () => {
  const note = await openEditor();
  note.seek(2);
  draw(note, "Flecha", [10, 20], [110, 120]);
  draw(note, "Pixelar", [10, 20], [110, 120]);
  // The strokes that follow each other are one drawing.
  draw(note, "Lápiz", [10, 20], [110, 120]);
  draw(note, "Lápiz", [50, 20], [90, 120]);
  draw(note, "Numerar", [50, 20], [50, 20]);
  expect(bars(note)).toHaveLength(4);
  await createResult(note);
  const { marks } = compose.createVideo.mock.calls[0][2];
  expect(marks.map(({ layers, edits }) => [...layers, ...edits].map(({ type }) => type))).toEqual([["arrow"], ["pixelate"], ["pen", "pen"], ["number"]]);
  expect(marks[0]).toMatchObject({ start: 2, end: 5, layers: [{ x1: 10, y1: 20, x2: 110, y2: 120, width: 3 }] });
});

const key = (node, name, options) => { node.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options })); flushSync(); };

it("gives a pen stroke drawn at another time its own mark", async () => {
  const note = await openEditor();
  for (const seconds of [2, 4]) { note.seek(seconds); draw(note, "Lápiz", [10, 20], [110, 120]); }
  expect(bars(note)).toEqual(["Marca 1: de 0:02.0 a 0:05.0", "Marca 2: de 0:04.0 a 0:07.0"]);
});

it("takes the time where the playback stopped", async () => {
  const note = await openEditor();
  const video = note.editor.querySelector("video");
  Object.defineProperty(video, "currentTime", { value: 3.25, writable: true });
  video.dispatchEvent(new Event("pause"));
  flushSync();
  note.press("Empezar aquí");
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2].segments).toEqual([piece(0, 3.25, true), piece(3.25, 8)]);
});

it("lets nothing change what is being dragged, and Escape gives it up", async () => {
  const note = await openEditor();
  note.seek(2);
  draw(note, "Flecha", [10, 20], [110, 120]);
  const bar = note.editor.querySelector(".mark .body");
  Object.defineProperty(note.editor.querySelector(".lanes"), "clientWidth", { value: 800 });
  bar.setPointerCapture = () => {};
  for (const [type, clientX] of [["pointerdown", 100], ["pointermove", 200]]) bar.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX }));
  flushSync();
  key(note.editor, "z", { ctrlKey: true });
  key(note.editor, "s", { ctrlKey: true });
  expect(bars(note)).toEqual(["Marca 1: de 0:03.0 a 0:06.0"]);
  expect(compose.createVideo).not.toHaveBeenCalled();
  key(note.editor, "Escape");
  expect(bars(note)).toEqual(["Marca 1: de 0:02.0 a 0:05.0"]);
});

it("removes with a key the drawing just made, and after a cut, the piece", async () => {
  const note = await openEditor();
  note.seek(4);
  draw(note, "Flecha", [10, 20], [110, 120]);
  key(note.editor, "Delete");
  expect(bars(note)).toEqual([]);
  draw(note, "Flecha", [10, 20], [110, 120]);
  key(note.editor, "s");
  key(note.editor, "Delete");
  expect(bars(note)).toHaveLength(1);
  expect(note.editor.querySelectorAll(".segment.removed")).toHaveLength(1);
});

it("types on the video, and an empty text leaves nothing", async () => {
  const note = await openEditor();
  const type = (text) => {
    draw(note, "Texto", [100, 100], [100, 100]);
    const input = note.editor.querySelector("textarea");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    flushSync();
    expect(note.editor.querySelector("textarea")).toBeNull();
  };
  type("");
  expect(bars(note)).toEqual([]);
  const write = (text) => {
    draw(note, "Texto", [200, 100], [200, 100]);
    const input = note.editor.querySelector("textarea");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input;
  };
  key(write("No"), "Escape");
  expect(bars(note)).toEqual([]);
  // Leaving the field keeps the text, once.
  write("Sí").dispatchEvent(new FocusEvent("blur"));
  flushSync();
  expect(bars(note)).toHaveLength(1);
  note.press("Deshacer");
  expect(bars(note)).toEqual([]);
  type("Hola");
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2].marks).toMatchObject([{ layers: [{ type: "text", text: "Hola" }] }]);
});

it("plays with a click that draws nothing", async () => {
  const note = await openEditor();
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  draw(note, "Flecha", [100, 100], [100, 100]);
  expect(play).toHaveBeenCalledTimes(1);
  draw(note, "Flecha", [100, 100], [200, 100]);
  expect(play).toHaveBeenCalledTimes(1);
  play.mockRestore();
});

it("crops by dragging, and removes the crop", async () => {
  const note = await openEditor();
  draw(note, "Recortar", [0, 0], [10, 10]);
  expect(note.editor.querySelector('[role="alert"]').textContent).toContain("demasiado pequeña");
  draw(note, "Recortar", [0, 0], [301, 200]);
  expect(button(note.editor, "Crear video").disabled).toBe(false);
  note.press("Quitar recorte");
  expect(button(note.editor, "Crear video").disabled).toBe(true);
  note.press("Deshacer");
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2].crop).toEqual({ x: 0, y: 0, w: 300, h: 200 });
});

it("gives each mark its own time, which its bar changes", async () => {
  const note = await openEditor();
  for (const seconds of [2, 3]) { note.seek(seconds); draw(note, "Línea", [10, 20], [110, 120]); }
  expect(bars(note)).toEqual(["Marca 1: de 0:02.0 a 0:05.0", "Marca 2: de 0:03.0 a 0:06.0"]);
  const [first] = note.editor.querySelectorAll(".mark");
  const [start, end] = first.querySelectorAll(".edge");
  // The width of the timeline is 800 pixels for 8 seconds.
  Object.defineProperty(note.editor.querySelector(".lanes"), "clientWidth", { value: 800 });
  const drag = (node, pixels) => {
    node.setPointerCapture = () => {};
    for (const [type, clientX] of [["pointerdown", 100], ["pointermove", 100 + pixels / 2], ["pointermove", 100 + pixels], ["pointerup", 100 + pixels]]) node.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    flushSync();
  };
  drag(start, -100);
  drag(end, 200);
  expect(bars(note)[0]).toBe("Marca 1: de 0:01.0 a 0:07.0");
  drag(first.querySelector(".body"), 50);
  expect(bars(note)[0]).toBe("Marca 1: de 0:01.5 a 0:07.5");
  // Each drag is one step.
  note.press("Deshacer");
  expect(bars(note)[0]).toBe("Marca 1: de 0:01.0 a 0:07.0");
  end.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  flushSync();
  expect(bars(note)[0]).toBe("Marca 1: de 0:01.0 a 0:06.9");
  note.seek(4);
  note.press("Desaparece aquí");
  expect(bars(note)[0]).toBe("Marca 1: de 0:01.0 a 0:04.0");
  note.press("Quitar marca");
  expect(bars(note)).toEqual(["Marca 1: de 0:03.0 a 0:06.0"]);
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2].marks).toMatchObject([{ start: 3, end: 6, layers: [{ type: "pen" }] }]);
});

it("works from the keyboard", async () => {
  const note = await openEditor();
  const key = (name, options) => { note.editor.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options })); flushSync(); };
  note.seek(4);
  key("s");
  expect(note.editor.querySelectorAll(".segment")).toHaveLength(2);
  key("Delete");
  expect(note.editor.querySelectorAll(".segment.removed")).toHaveLength(1);
  expect(button(note.editor, "Recuperar trozo")).toBeDefined();
  key("z", { ctrlKey: true });
  expect(note.editor.querySelectorAll(".segment.removed")).toHaveLength(0);
  key("t");
  expect(note.editor.querySelector('.tool[aria-pressed="true"]').title).toBe("Texto (T)");
  key("ArrowLeft");
  expect(note.editor.querySelector("output").textContent).toBe("0:03.9");
});

it("records the change as a version of that attachment", async () => {
  const history = createFakeHistory({ commits: [], current: null, total: 0 });
  const note = await openEditor({ history, features: { history: true } });
  note.moveStart(2);
  (await createResult(note)).click();
  await waitFor(() => history.calls.checkpoint.some(({ message }) => message === "Editar video #1"), "checkpoint");
  expect(history.calls.checkpoint.at(-1).trailers).toEqual([{ key: "Asset", value: chipOf(note.target).dataset.nodeId }]);
});

it("leaves the note as it was when the video cannot be created", async () => {
  compose.createVideo.mockRejectedValue(new Error("no codec"));
  const note = await openEditor();
  const { staged } = chipOf(note.target).dataset;
  note.moveStart(2);
  button(note.editor, "Crear video").click();
  const alert = await waitFor(() => note.editor.querySelector('[role="alert"]'), "error");
  expect(alert.textContent).toContain("no puede crear");
  expect(chipOf(note.target).dataset.staged).toBe(staged);
  expect(note.host.calls.staged).toHaveLength(1);
});

it("compresses the whole video and shows both sizes before replacing it", async () => {
  const note = await openEditor();
  const quality = note.editor.querySelector("select");
  expect([...quality.options].map(({ value }) => value)).toEqual(["original", "high", "medium", "low"]);
  quality.value = "low";
  quality.dispatchEvent(new Event("change", { bubbles: true }));
  flushSync();
  await createResult(note);
  expect(compose.createVideo.mock.calls[0][2]).toEqual({ segments: [piece(0, 8)], marks: [], crop: null, quality: "low" });
  expect(note.editor.textContent).toContain("Antes: 1 KB · Ahora: 1 KB");
});

it("says that a video would not get smaller", async () => {
  compose.createVideo.mockRejectedValue(new convert.VideoError("notSmaller"));
  const note = await openEditor();
  note.moveStart(1);
  button(note.editor, "Crear video").click();
  const alert = await waitFor(() => note.editor.querySelector('[role="alert"]'), "error");
  expect(alert.textContent).toContain("ya está muy comprimido");
});

it("does not offer to compress where it is not possible", async () => {
  convert.describeVideo.mockResolvedValue({ duration: 8, canCompress: false });
  const note = await openEditor();
  expect(note.editor.querySelector("select")).toBeNull();
  for (const label of ["Cortar aquí", "Quitar trozo"]) expect(button(note.editor, label), label).toBeUndefined();
  expect(note.editor.querySelector(".tool")).toBeNull();
  note.moveStart(2);
  expect(button(note.editor, "Crear video").disabled).toBe(false);
});

it("says where the video starts when it could not cut at the chosen time", async () => {
  compose.createVideo.mockResolvedValue({ blob: new Blob(["x"]), start: 1 });
  const note = await openEditor();
  note.moveStart(2);
  await createResult(note);
  expect(note.editor.textContent).toContain("empieza en 0:01.0");
});

it("cancels the work with Escape without leaving the editor", async () => {
  let signal;
  compose.createVideo.mockImplementation((_blob, _name, _range, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener("abort", () => reject(new Error("cancelled")));
  }));
  const note = await openEditor();
  note.moveStart(2);
  const create = button(note.editor, "Crear video");
  create.focus();
  create.click();
  await waitFor(() => note.editor.querySelector("progress") && note.editor.contains(document.activeElement), "progress with the focus inside");
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await waitFor(() => !button(note.editor, "Crear video").disabled, "ready again");
  expect(signal.aborted).toBe(true);
  expect(note.editor.querySelector('[role="alert"]')).toBeNull();
});

it("asks before discarding a chosen part and counts it as unsaved work", async () => {
  const note = await openEditor({ confirmResult: false, features: { nativeConfirm: true } });
  note.moveStart(2);
  expect(note.component.isDirty()).toBe(true);
  button(note.editor, "Cancelar").click();
  await waitFor(() => note.host.calls.confirms.some(({ kind }) => kind === "discardVideo"), "confirmation");
  expect(note.target.querySelector(".video-editor")).not.toBeNull();
});

it("warns about a video that cannot be read", async () => {
  convert.describeVideo.mockRejectedValue(new Error("unreadable"));
  const note = await insertVideo();
  button(note.subbar, "Editar video").click();
  await waitFor(() => note.host.calls.notices.includes("No se pudo abrir el video"), "notice");
  expect(note.target.querySelector(".video-editor")).toBeNull();
});

it("opens from the preview card of the video", async () => {
  const note = await insertVideo();
  vi.spyOn(chipOf(note.target), "matches").mockReturnValue(true);
  chipOf(note.target).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  const card = await waitFor(() => note.target.querySelector(".preview"), "preview");
  expect(button(card, "Abrir")).toBeDefined();
  button(card, "Editar video").click();
  await waitFor(() => note.target.querySelector(".video-editor"), "video editor");
});

it("does not open over another editor that opened meanwhile", async () => {
  let describe;
  convert.describeVideo.mockReturnValue(new Promise((resolve) => { describe = resolve; }));
  const note = await insertVideo();
  button(note.subbar, "Editar video").click();
  button(note.target, "Dibujar un diagrama").click();
  describe({ duration: 8, canCompress: true });
  await waitFor(() => note.target.querySelector(".video-editor"), "video editor");
  expect(excalidraw.mountScene).not.toHaveBeenCalled();
});

it("does not offer it for a format that it cannot read", async () => {
  const { subbar } = await insertVideo("clip.ogv");
  expect(button(subbar, "Editar video")).toBeUndefined();
});
