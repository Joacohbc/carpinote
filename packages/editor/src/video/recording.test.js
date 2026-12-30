// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { initCore } from "@/core.ts";
import NoteEditor from "@/NoteEditor.svelte";
import { createMemoryHost } from "@/testing/memoryHost.ts";

const convert = vi.hoisted(() => ({ seekableVideo: vi.fn(), describeVideo: vi.fn(), convertVideo: vi.fn(), VideoError: Error }));
vi.mock("@/video/convert.ts", () => convert);

vi.mock("@/excalidraw/render.ts", () => ({ mountScene: vi.fn(async () => ({ destroy() {} })), exportStoredScene: vi.fn(), sceneFromMermaid: vi.fn() }));

const wasm = readFileSync(join(import.meta.dirname, "../../../core-wasm/pkg/carpinote_core_wasm_bg.wasm"));
// 2026-12-29 15:07 in the time zone of the computer.
const clock = () => new Date(2026, 11, 29, 15, 7).getTime();
const mounted = new Set();

beforeAll(async () => {
  await initCore(wasm);
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  convert.seekableVideo.mockReset().mockResolvedValue(new Blob([new Uint8Array(6)]));
});

afterEach(() => {
  for (const component of mounted) unmount(component);
  mounted.clear();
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

function fakeRecording(file = { extension: "webm", blob: new Blob([new Uint8Array(5)]) }) {
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  return { ended, end, stop: vi.fn(async () => { end(); return file; }), cancel: vi.fn(() => end()) };
}

async function openNote(options = {}) {
  const host = createMemoryHost({ features: { nativeConfirm: true }, ...options });
  const target = document.body.appendChild(document.createElement("div"));
  const component = mount(NoteEditor, { target, props: { host, clock } });
  mounted.add(component);
  await waitFor(() => target.querySelector(".doc p"), "editor");
  return { host, target, component, chip: () => target.querySelector(".doc .nchip") };
}

async function startRecording(recording = fakeRecording(), options = {}) {
  const note = await openNote({ recordScreen: async () => recording, ...options });
  (await waitFor(() => button(note.target, "Grabar la pantalla"), "action")).click();
  const bar = await waitFor(() => note.target.querySelector(".recording"), "recording bar");
  return { ...note, recording, bar };
}

it("hides the action when the host cannot record", async () => {
  const { target } = await openNote();
  expect(button(target, "Grabar la pantalla")).toBeUndefined();
});

it("shows the action when the system answers that it can", async () => {
  let answer;
  const options = { recordScreen: vi.fn(), canRecordScreen: () => new Promise((resolve) => { answer = resolve; }) };
  const { target } = await openNote(options);
  expect(button(target, "Grabar la pantalla")).toBeUndefined();
  answer(true);
  await waitFor(() => button(target, "Grabar la pantalla"), "action");
  const { target: other } = await openNote({ ...options, canRecordScreen: async () => { throw new Error("no portal"); } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
  expect(button(other, "Grabar la pantalla")).toBeUndefined();
});

it("inserts the version of the recording that can be searched, as a video", async () => {
  const { target, bar, chip, component } = await startRecording();
  expect(component.isDirty()).toBe(true);
  expect(button(target, "Grabar la pantalla").disabled).toBe(true);
  button(bar, "Detener e insertar").click();
  await waitFor(chip, "video chip");
  expect(chip().dataset).toMatchObject({ media: "video", asset: "grabacion-20261229-1507.webm", size: "6" });
  await waitFor(() => !button(target, "Grabar la pantalla").disabled, "action available again");
});

it("inserts it when the user stops sharing from the browser", async () => {
  const { recording, chip } = await startRecording();
  recording.end();
  await waitFor(chip, "video chip");
  expect(recording.stop).toHaveBeenCalledTimes(1);
});

it("keeps the original recording when it cannot be written again", async () => {
  convert.seekableVideo.mockRejectedValue(new Error("unreadable"));
  const { bar, chip } = await startRecording();
  button(bar, "Detener e insertar").click();
  await waitFor(chip, "video chip");
  expect(chip().dataset.size).toBe("5");
});

it("does not lose a recording that could not be inserted", async () => {
  const { host, target, bar, chip, recording } = await startRecording();
  const stage = host.bytes.stageAsset;
  host.bytes.stageAsset = async () => { throw new Error("disk full"); };
  button(bar, "Detener e insertar").click();
  const insert = await waitFor(() => button(target, "Insertar"), "insert again");
  expect(host.calls.notices).toContain("No se pudo insertar la grabación");
  host.bytes.stageAsset = stage;
  await waitFor(() => !insert.disabled, "ready");
  insert.click();
  await waitFor(chip, "video chip");
  expect(recording.stop).toHaveBeenCalledTimes(1);
});

it("discards only after asking", async () => {
  const { host, bar, recording, component, chip } = await startRecording();
  host.setConfirm(false);
  button(bar, "Descartar").click();
  await waitFor(() => host.calls.confirms.length === 1, "question");
  expect(recording.cancel).not.toHaveBeenCalled();
  host.setConfirm(true);
  button(bar, "Descartar").click();
  await waitFor(() => recording.cancel.mock.calls.length === 1, "cancelled recording");
  expect(component.isDirty()).toBe(false);
  expect(chip()).toBeNull();
});

it("does not bring back a recording discarded while it was being prepared", async () => {
  let prepare;
  convert.seekableVideo.mockReturnValue(new Promise((resolve) => { prepare = resolve; }));
  const { target, bar, recording, component, chip } = await startRecording(fakeRecording(), { features: { nativeConfirm: false } });
  button(bar, "Descartar").click();
  const dialog = await waitFor(() => target.querySelector('[role="alertdialog"]'), "question");
  recording.end();
  await waitFor(() => convert.seekableVideo.mock.calls.length === 1, "preparation");
  button(dialog, "Descartar").click();
  await waitFor(() => !component.isDirty(), "discarded recording");
  prepare(new Blob(["late"]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect([chip(), component.isDirty()]).toEqual([null, false]);
});

it("stays in view over another editor and waits until it closes", async () => {
  const { target, bar, recording, chip } = await startRecording();
  button(target, "Dibujar un diagrama").click();
  await waitFor(() => bar.classList.contains("over"), "bar over the editor");
  recording.end();
  const insert = await waitFor(() => button(bar, "Insertar"), "ready recording");
  await waitFor(() => !button(bar, "Descartar").disabled, "end of the preparation");
  expect([insert.disabled, chip()]).toEqual([true, null]);
});

it("stops recording when the note closes", async () => {
  const { component, recording } = await startRecording();
  mounted.delete(component);
  unmount(component);
  expect(recording.cancel).toHaveBeenCalledTimes(1);
});

it("cancels a recording that starts after the note closed", async () => {
  let allow;
  const recording = fakeRecording();
  const { target, component } = await openNote({ recordScreen: () => new Promise((resolve) => { allow = resolve; }) });
  (await waitFor(() => button(target, "Grabar la pantalla"), "action")).click();
  mounted.delete(component);
  unmount(component);
  allow(recording);
  await waitFor(() => recording.cancel.mock.calls.length === 1, "cancelled recording");
});

it.each([
  ["denied", async () => null, "No se inició la grabación"],
  ["broken", async () => { throw new Error("no device"); }, "No se pudo grabar la pantalla"],
])("leaves the note as it was when recording is %s", async (_name, recordScreen, message) => {
  const { host, target, component } = await openNote({ recordScreen });
  (await waitFor(() => button(target, "Grabar la pantalla"), "action")).click();
  await waitFor(() => host.calls.notices.includes(message), "notice");
  expect([target.querySelector(".recording"), component.isDirty()]).toEqual([null, false]);
});

it("says that nothing was recorded", async () => {
  const { host, bar, component } = await startRecording(fakeRecording(null));
  button(bar, "Detener e insertar").click();
  await waitFor(() => host.calls.notices.includes("La grabación está vacía"), "notice");
  expect(component.isDirty()).toBe(false);
});
