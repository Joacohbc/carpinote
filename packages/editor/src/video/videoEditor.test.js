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
/** Happy DOM has no canvas to draw on, so the tests apply the drawing themselves. */
const annotator = vi.hoisted(() => ({ props: null }));
vi.mock("@/annotate/Annotator.svelte", () => ({ default: (_anchor, props) => { annotator.props = props; } }));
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

async function addMark(note, seconds) {
  const video = note.editor.querySelector("video");
  for (const [name, value] of [["videoWidth", 640], ["videoHeight", 480], ["readyState", 4], ["seeking", false]]) Object.defineProperty(video, name, { value, configurable: true });
  annotator.props = null;
  note.seek(seconds);
  note.press("Marcar");
  const { onApply, tools } = await waitFor(() => annotator.props, "annotator");
  expect(tools).toContain("line");
  onApply({ layers: [{ type: "pen" }], edits: [] }, true);
  flushSync();
}

it("gives each mark its own time, which its bar changes", async () => {
  const note = await openEditor();
  await addMark(note, 2);
  await addMark(note, 3);
  const bars = () => [...note.editor.querySelectorAll(".mark .body")].map((bar) => bar.getAttribute("aria-label"));
  expect(bars()).toEqual(["Marca 1: de 0:02.0 a 0:05.0", "Marca 2: de 0:03.0 a 0:06.0"]);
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
  expect(bars()[0]).toBe("Marca 1: de 0:01.0 a 0:07.0");
  drag(first.querySelector(".body"), 50);
  expect(bars()[0]).toBe("Marca 1: de 0:01.5 a 0:07.5");
  // Each drag is one step.
  note.press("Deshacer");
  expect(bars()[0]).toBe("Marca 1: de 0:01.0 a 0:07.0");
  end.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  flushSync();
  expect(bars()[0]).toBe("Marca 1: de 0:01.0 a 0:06.9");
  note.seek(4);
  note.press("Desaparece aquí");
  expect(bars()[0]).toBe("Marca 1: de 0:01.0 a 0:04.0");
  note.press("Quitar marca");
  expect(bars()).toEqual(["Marca 1: de 0:03.0 a 0:06.0"]);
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
  for (const label of ["Cortar aquí", "Quitar trozo", "Marcar", "Recortar imagen"]) expect(button(note.editor, label), label).toBeUndefined();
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
