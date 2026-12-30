import { expect, it } from "vitest";
import { changesVideo, cropOf, isUsableCrop, keepOneSide, keptParts, lanesOf, marksAt, newMarkRange, nextKept, secondsOf, segmentAt, shiftedMark, splitAt, toggleRemoved, untouched } from "@/video/timeline.ts";

const piece = (start, end, removed = false) => ({ start, end, removed });
const mark = (id, start, end) => ({ id, start, end, layers: [], edits: [] });
const three = [piece(0, 2), piece(2, 5, true), piece(5, 8)];

it("cuts the piece under the cursor, never into one too short to see", () => {
  const { segments } = untouched(8);
  expect(splitAt(segments, 3)).toEqual([piece(0, 3), piece(3, 8)]);
  for (const time of [0, 0.05, 7.95, 8]) expect(splitAt(segments, time)).toBe(segments);
  expect([0, 2, 4.9, 5, 8, 9].map((time) => segmentAt(three, time))).toEqual([0, 1, 1, 2, 2, 2]);
});

it("removes and restores pieces, but never the last one", () => {
  expect(toggleRemoved(three, 1)[1].removed).toBe(false);
  const one = toggleRemoved(three, 0);
  expect(secondsOf(one)).toBe(3);
  expect(toggleRemoved(one, 2)).toBe(one);
});

it("keeps one side of the cursor", () => {
  const { segments } = untouched(8);
  expect(keepOneSide(segments, 3, "after")).toEqual([piece(0, 3, true), piece(3, 8)]);
  expect(keepOneSide(segments, 3, "before")).toEqual([piece(0, 3), piece(3, 8, true)]);
  // Next to a cut, it uses that cut; at the ends there is nothing to remove.
  expect(keepOneSide(three, 5.04, "after")).toEqual([piece(0, 2, true), piece(2, 5, true), piece(5, 8)]);
  expect(keepOneSide(segments, 0, "after")).toBe(segments);
  expect(keepOneSide(three.with(0, piece(0, 2, true)), 5, "after")).toEqual([piece(0, 2, true), piece(2, 5, true), piece(5, 8)]);
  // Moving the start or the end back outwards leaves no hole.
  const steps = (times, side) => keptParts(times.reduce((all, time) => keepOneSide(all, time, side), segments));
  expect(steps([2, 4, 1], "after")).toEqual([piece(1, 8)]);
  expect(steps([6, 4, 7], "before")).toEqual([piece(0, 7)]);
  const once = keepOneSide(segments, 3, "after");
  expect(keepOneSide(once, 3, "after")).toBe(once);
  // Starting inside a removed piece brings that part back.
  expect(keepOneSide(three, 4, "after")).toEqual([piece(0, 2, true), piece(2, 4, true), piece(4, 5), piece(5, 8)]);
});

it("joins what no removal separates", () => {
  expect(keptParts(three)).toEqual([piece(0, 2), piece(5, 8)]);
  expect(keptParts([piece(0, 2), piece(2, 5), piece(5, 8)])).toEqual([piece(0, 8)]);
});

it("shows a new mark from the cursor, and only while it lasts", () => {
  expect(newMarkRange(2, 8)).toEqual({ start: 2, end: 5 });
  expect(newMarkRange(7, 8)).toEqual({ start: 7, end: 8 });
  expect(newMarkRange(8, 8)).toEqual({ start: 7.9, end: 8 });
  expect(newMarkRange(0, 0.05)).toEqual({ start: 0, end: 0.05 });
  expect([1.9, 2, 4.9, 5].map((time) => marksAt([mark(1, 2, 5)], time).length)).toEqual([0, 1, 1, 0]);
});

it("moves a mark or one of its ends without leaving the video or turning it around", () => {
  const range = (part, seconds) => { const { start, end } = shiftedMark(mark(1, 2, 5), part, seconds, 8); return [start, end]; };
  expect([range("start", 1), range("start", -9), range("start", 9)]).toEqual([[3, 5], [0, 5], [4.9, 5]]);
  expect([range("end", 1), range("end", 9), range("end", -9)]).toEqual([[2, 6], [2, 8], [2, 2.1]]);
  expect([range("whole", 1), range("whole", 9), range("whole", -9)]).toEqual([[3, 6], [5, 8], [0, 3]]);
});

it("puts the marks that share some time in different rows", () => {
  expect([...lanesOf([mark(1, 0, 4), mark(2, 3, 5), mark(3, 4, 6)])]).toEqual([[1, 0], [2, 1], [3, 0]]);
});

it("plays over what was removed", () => {
  expect([0, 1.9, 2, 3, 5, 7].map((time) => nextKept(three, time))).toEqual([0, 1.9, 5, 5, 5, 7]);
  expect(nextKept(three, 8)).toBeNull();
});

it("knows when there is something to create", () => {
  const edit = untouched(8);
  expect(changesVideo({ ...edit, segments: splitAt(edit.segments, 3) })).toBe(false);
  for (const change of [{ quality: "low" }, { crop: { x: 0, y: 0, w: 64, h: 64 } }, { segments: three }, { marks: [mark(1, 0, 3)] }]) {
    expect(changesVideo({ ...edit, ...change })).toBe(true);
  }
});

it("adds up the crops and leaves even sides", () => {
  expect(cropOf([])).toBeNull();
  expect(cropOf([{ type: "crop", x: 10, y: 20, w: 301, h: 200 }, { type: "crop", x: 5, y: 5, w: 101, h: 99 }])).toEqual({ x: 15, y: 25, w: 100, h: 98 });
  expect([null, { x: 0, y: 0, w: 32, h: 32 }, { x: 0, y: 0, w: 30, h: 200 }].map(isUsableCrop)).toEqual([true, true, false]);
});
