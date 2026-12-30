// Desktop webview entry point: mounts the shared editor with DesktopHost and the editor's i18n.
import { invoke } from "@tauri-apps/api/core";
import { canRecordScreen, getLang, t as editorT } from "carpinote-editor";
import { createDesktopHost } from "@/desktopHost.ts";
import { applySystemLang, createDesktopApp } from "@/app.ts";

applySystemLang();

async function isScreenShareable(): Promise<boolean> {
  return canRecordScreen(globalThis) && await invoke("screen_shareable").catch(() => false) === true;
}

async function start(target: HTMLElement): Promise<void> {
  const host = createDesktopHost({
    translate: (text, params) => editorT(text, params),
    lang: getLang(),
    canRecordScreen: await isScreenShareable(),
  });
  await createDesktopApp({ host, target }).start();
}

const target = document.getElementById("app");
if (target) void start(target);
