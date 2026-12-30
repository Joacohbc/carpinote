import { expect, it } from "vitest";
import { formatTime, isEditableVideo } from "@/video/source.ts";

it("only offers to edit the videos that the tools can read", () => {
  for (const name of ["a.mp4", "a.M4V", "a.mov", "a.webm"]) expect(isEditableVideo({ media: "video", name }), name).toBe(true);
  for (const item of [{ media: "video", name: "a.ogv" }, { media: "audio", name: "a.mp4" }, { media: "image", name: "a.png" }, null, undefined]) {
    expect(isEditableVideo(item)).toBe(false);
  }
});

it("writes times with hours only when there are any", () => {
  expect([0, 9.96, 65.25, 3723.4, Number.NaN].map(formatTime)).toEqual(["0:00.0", "0:10.0", "1:05.3", "1:02:03.4", "0:00.0"]);
});
