import { expect, it } from "vitest";
import { belongsTo, cutSamples, frameTiming, imageEnd, placed } from "@/video/joints.ts";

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

it("gives each compressed block of sound to one part only", () => {
  const block = { timestamp: 0.99, duration: 0.04 };
  expect([part(0, 1), part(1, 2)].map((range) => belongsTo(range, block))).toEqual([false, true]);
});

it("cuts uncompressed sound at the exact sample", () => {
  const block = { timestamp: 1, duration: 0.5 };
  expect(cutSamples(part(1.2, 1.3), block, 2000, 1000)).toEqual({ from: 800, to: 1200, timestamp: 1.2, duration: 0.1 });
  expect(cutSamples(part(0, 9), block, 2000, 1000)).toMatchObject({ from: 0, to: 2000, timestamp: 1 });
  expect(cutSamples(part(2, 3), block, 2000, 1000)).toBeNull();
});
