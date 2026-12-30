// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { initCore } from "@/core.ts";
import NoteEditor from "@/NoteEditor.svelte";
import { createFakeHistory, createMemoryHost } from "@/testing/memoryHost.ts";

const convert = vi.hoisted(() => ({
  convertVideo: vi.fn(),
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
  convert.convertVideo.mockReset().mockImplementation(async (_blob, _name, { range: { start } }) => ({ blob: new Blob([new Uint8Array(4)]), start }));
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
  const [start, end] = editor.querySelectorAll('input[type="range"]');
  const move = (input, seconds) => { input.value = String(seconds); input.dispatchEvent(new Event("input", { bubbles: true })); flushSync(); };
  return { ...note, editor, moveStart: (seconds) => move(start, seconds), moveEnd: (seconds) => move(end, seconds) };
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
  expect(convert.convertVideo.mock.calls[0][2]).toEqual({ range: { start: 2, end: 5 }, quality: "original" });
  expect(chipOf(note.target).dataset.staged).toBe(staged);
  replace.click();
  await waitFor(() => chipOf(note.target).dataset.staged !== staged, "new video");
  expect(chipOf(note.target).dataset).toMatchObject({ media: "video", asset: "clip.mp4", size: "4" });
  note.target.querySelector('button[title="Deshacer (Ctrl+Z)"]').click();
  await waitFor(() => chipOf(note.target).dataset.staged === staged, "original video");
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
  convert.convertVideo.mockRejectedValue(new Error("no codec"));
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
  expect(convert.convertVideo.mock.calls[0][2]).toEqual({ range: { start: 0, end: 8 }, quality: "low" });
  expect(note.editor.textContent).toContain("Antes: 1 KB · Ahora: 1 KB");
});

it("says that a video would not get smaller", async () => {
  convert.convertVideo.mockRejectedValue(new convert.VideoError("notSmaller"));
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
});

it("says where the video starts when it could not cut at the chosen time", async () => {
  convert.convertVideo.mockResolvedValue({ blob: new Blob(["x"]), start: 1 });
  const note = await openEditor();
  note.moveStart(2);
  await createResult(note);
  expect(note.editor.textContent).toContain("empieza en 0:01.0");
});

it("cancels the work with Escape without leaving the editor", async () => {
  let signal;
  convert.convertVideo.mockImplementation((_blob, _name, _range, options) => new Promise((_resolve, reject) => {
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
