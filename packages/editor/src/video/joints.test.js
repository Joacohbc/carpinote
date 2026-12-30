import { expect, it } from "vitest";
import { belongsTo, cutSamples, frameTiming, imageEnd, markSlices, placed } from "@/video/joints.ts";

const part = (start, end) => ({ start, end });

it("puts each part after the previous one", () => {
  expect(placed([part(1, 2), part(5, 8)])).toEqual([{ start: 1, end: 2, offset: 0 }, { start: 5, end: 8, offset: 1 }]);
});

it("leaves out the frame that the cut falls in, which could show what was cut out", () => {
  expect(imageEnd(part(0, 1), { timestamp: 0.97, duration: 0.04 })).toBe(0.97);
  // One that ends right there, that had been on screen for long, or that fills the whole part.
  expect(imageEnd(part(0, 1), { timestamp: 0.96, duration: 0.04 })).toBe(1);
  expect(imageEnd(part(0, 1), { timestamp: 0.5, duration: 3 })).toBe(1);
  expect(imageEnd(part(0.98, 1.1), { timestamp: 0.97, duration: 3 })).toBe(1.1);
  expect(imageEnd(part(0, 1), null)).toBe(1);
});

it("times the frames that cross the edges of a part", () => {
  const place = { start: 5, end: 8, offset: 1 };
  const near = ({ timestamp, duration }) => [timestamp, duration].map((value) => Math.round(value * 1000) / 1000);
  expect(near(frameTiming(place, { timestamp: 4.9, duration: 0.2 }, 8))).toEqual([1, 0.1]);
  expect(near(frameTiming(place, { timestamp: 6, duration: 0.5 }, 8))).toEqual([2, 0.5]);
  expect(near(frameTiming(place, { timestamp: 7.8, duration: 9 }, 8))).toEqual([3.8, 0.2]);
  // The one before a frame that was left out covers its time.
  expect(near(frameTiming(place, { timestamp: 7.9, duration: 0.05 }, 7.95))).toEqual([3.9, 0.1]);
});

it("keeps no compressed sound that touches what was removed", () => {
  const fits = (timestamp, isLastPart = false) => belongsTo(part(1, 2), { timestamp, duration: 0.04 }, isLastPart);
  expect([0.99, 1, 1.5, 1.92, 1.95, 1.99].map((time) => fits(time))).toEqual([false, true, true, true, false, false]);
  // Nothing follows the last part, so nothing is mixed with its last block.
  expect([1.95, 1.99].map((time) => fits(time, true))).toEqual([true, false]);
});

it("cuts uncompressed sound at the exact sample", () => {
  const block = { timestamp: 1, duration: 0.5 };
  expect(cutSamples(part(1.2, 1.3), block, 2000, 1000)).toEqual({ from: 800, to: 1200, timestamp: 1.2, duration: 0.1 });
  expect(cutSamples(part(0, 9), block, 2000, 1000)).toMatchObject({ from: 0, to: 2000, timestamp: 1 });
  expect(cutSamples(part(2, 3), block, 2000, 1000)).toBeNull();
});

it("splits a long frame where a mark appears and disappears", () => {
  const mark = part(2, 4);
  expect(markSlices(part(0, 10), [mark])).toEqual([{ start: 0, end: 2, marks: [] }, { start: 2, end: 4, marks: [mark] }, { start: 4, end: 10, marks: [] }]);
  const other = part(3, 20);
  expect(markSlices(part(0, 10), [mark, other]).map(({ start, marks }) => [start, marks.length])).toEqual([[0, 0], [2, 1], [3, 2], [4, 1]]);
});

it("leaves nothing uncovered between two marks that meet, whatever the rounding", () => {
  const [a, b] = [part(1, 3.1), part(3.1000000000000005, 6)];
  expect(markSlices(part(0, 10), [a, b]).map(({ start, marks }) => [start, marks])).toEqual([[0, []], [1, [a]], [3.1, [b]], [6, []]]);
  const over = part(3.0999999999999996, 6);
  expect(markSlices(part(1, 6), [a, over]).map(({ marks }) => marks.length)).toEqual([1, 1]);
});

it("covers the whole of a short frame in which a mark starts or ends", () => {
  const frame = part(1, 1.033);
  expect(markSlices(frame, [part(1.02, 3)])).toEqual([{ ...frame, marks: [part(1.02, 3)] }]);
  expect(markSlices(frame, [part(0, 1.01)])).toEqual([{ ...frame, marks: [part(0, 1.01)] }]);
  expect(markSlices(frame, [part(0, 1), part(1.033, 3)])).toEqual([{ ...frame, marks: [] }]);
});
