import { expect, it } from "vitest";
import { changesVideo, cropOf, isUsableCrop, keepOneSide, keptParts, nextKept, secondsOf, segmentAt, splitAt, toggleRemoved, untouched } from "@/video/timeline.ts";

const piece = (start, end, removed = false, marks = null) => ({ start, end, removed, marks });
const three = [piece(0, 2), piece(2, 5, true), piece(5, 8)];

it("cuts the piece under the cursor, never into one too short to see", () => {
  const { segments } = untouched(8);
  expect(splitAt(segments, 3)).toEqual([piece(0, 3), piece(3, 8)]);
  for (const time of [0, 0.05, 7.95, 8]) expect(splitAt(segments, time)).toBe(segments);
  expect([0, 2, 4.9, 5, 8, 9].map((time) => segmentAt(three, time))).toEqual([0, 1, 1, 2, 2, 2]);
});

it("keeps the marks in both pieces when it cuts a marked one", () => {
  const marks = { layers: [], edits: [] };
  expect(splitAt([piece(0, 8, false, marks)], 3).map((segment) => segment.marks)).toEqual([marks, marks]);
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

it("joins what no removal or mark separates", () => {
  const marks = { layers: [], edits: [] };
  expect(keptParts(three)).toEqual([piece(0, 2), piece(5, 8)]);
  expect(keptParts([piece(0, 2), piece(2, 5), piece(5, 8, false, marks)])).toEqual([piece(0, 5), piece(5, 8, false, marks)]);
});

it("plays over what was removed", () => {
  expect([0, 1.9, 2, 3, 5, 7].map((time) => nextKept(three, time))).toEqual([0, 1.9, 5, 5, 5, 7]);
  expect(nextKept(three, 8)).toBeNull();
});

it("knows when there is something to create", () => {
  const edit = untouched(8);
  expect(changesVideo({ ...edit, segments: splitAt(edit.segments, 3) })).toBe(false);
  for (const change of [{ quality: "low" }, { crop: { x: 0, y: 0, w: 64, h: 64 } }, { segments: three }, { segments: [piece(0, 8, false, { layers: [], edits: [] })] }]) {
    expect(changesVideo({ ...edit, ...change })).toBe(true);
  }
});

it("adds up the crops and leaves even sides", () => {
  expect(cropOf([])).toBeNull();
  expect(cropOf([{ type: "crop", x: 10, y: 20, w: 301, h: 200 }, { type: "crop", x: 5, y: 5, w: 101, h: 99 }])).toEqual({ x: 15, y: 25, w: 100, h: 98 });
  expect([null, { x: 0, y: 0, w: 32, h: 32 }, { x: 0, y: 0, w: 30, h: 200 }].map(isUsableCrop)).toEqual([true, true, false]);
});
