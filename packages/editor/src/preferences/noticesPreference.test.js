// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import PreferencesDialog from "@/preferences/PreferencesDialog.svelte";
import { createPreferences } from "@/preferences/preferences.ts";

let close = () => {};
afterEach(() => close());

function open(props) {
  const component = mount(PreferencesDialog, { target: document.body, props: { preferences: createPreferences(), ...props } });
  flushSync();
  close = () => unmount(component);
}
const button = () => document.querySelector("#cn-pref-notices");
const notices = () => document.querySelector(".notices");
async function press() {
  button().click();
  await new Promise((resolve) => setTimeout(resolve));
  flushSync();
}

it("offers the licenses only where the host has them", () => {
  open({});
  expect(button()).toBeNull();
});

it("shows the licenses as text and hides them again", async () => {
  open({ readNotices: async () => "zip 2 (MIT)\n<b>name</b>" });
  await press();
  expect(notices().textContent).toBe("zip 2 (MIT)\n<b>name</b>");
  expect(notices().children).toHaveLength(0);
  expect(button().getAttribute("aria-expanded")).toBe("true");
  await press();
  expect(notices()).toBeNull();
});

it("says why it could not read the licenses and allows trying again", async () => {
  open({ readNotices: vi.fn().mockRejectedValueOnce(new Error("sin archivo")).mockResolvedValueOnce("zip") });
  await press();
  expect(document.body.textContent).toContain("No se pudieron leer las licencias: sin archivo");
  await press();
  expect(document.body.textContent).not.toContain("sin archivo");
  expect(notices().textContent).toBe("zip");
});
