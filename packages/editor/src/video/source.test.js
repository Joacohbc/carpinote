import { expect, it } from "vitest";
import { formatTime, isEditableVideo, movedRange } from "@/video/source.ts";

it("only offers to edit the videos that the tools can read", () => {
  for (const name of ["a.mp4", "a.M4V", "a.mov", "a.webm"]) expect(isEditableVideo({ media: "video", name }), name).toBe(true);
  for (const item of [{ media: "video", name: "a.ogv" }, { media: "audio", name: "a.mp4" }, { media: "image", name: "a.png" }, null, undefined]) {
    expect(isEditableVideo(item)).toBe(false);
  }
});

it("moves one end without crossing the other or leaving the video", () => {
  const range = { start: 2, end: 5 };
  expect(movedRange(range, { start: 3 }, 8)).toEqual({ start: 3, end: 5 });
  expect(movedRange(range, { start: 9 }, 8)).toEqual({ start: 4.9, end: 5 });
  expect(movedRange(range, { start: -1 }, 8)).toEqual({ start: 0, end: 5 });
  expect(movedRange(range, { end: 1 }, 8)).toEqual({ start: 2, end: 2.1 });
  expect(movedRange(range, { end: 99 }, 8)).toEqual({ start: 2, end: 8 });
  expect(movedRange({ start: 0, end: 0.05 }, { end: 0 }, 0.05)).toEqual({ start: 0, end: 0.05 });
});

it("writes times with hours only when there are any", () => {
  expect([0, 9.96, 65.25, 3723.4, Number.NaN].map(formatTime)).toEqual(["0:00.0", "0:10.0", "1:05.3", "1:02:03.4", "0:00.0"]);
});
