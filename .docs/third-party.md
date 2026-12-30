# Terceros

Qué trabajo hace cada biblioteca, qué contenido ajeno se distribuye y con qué licencia. Las versiones y licencias de **todo** lo que llega al usuario, incluidas las dependencias indirectas, están en los avisos que genera el build ([§4](#4-avisos-de-licencias)); aquí solo están las bibliotecas que el proyecto usa de forma directa.

## 1. Bibliotecas por tarea

Una fila por trabajo que carpinote delega. Quedan fuera el framework, las herramientas de compilación, prueba y lint, y las dependencias de dependencias, salvo que impongan una condición.

| Tarea | Biblioteca | Versión | Licencia | Dónde se usa | Condiciones |
| --- | --- | --- | --- | --- | --- |
| Leer y escribir el zip `.carpi` | `zip` | 2.6.1 | MIT | `crates/carpinote-core` | Solo la función `deflate`: compila a `wasm32` sin C ([D7](architecture.md#6-decisiones)) |
| Leer y escribir el JSON de la nota | `serde`, `serde_json` | 1.0.230, 1.0.157 | MIT OR Apache-2.0 | `crates/carpinote-core` | `raw_value` conserva `meta.json` tal cual |
| Historial git sin `git` | `gix-hash`, `gix-object`, `gix-pack`, `gix-zlib` | 0.29.0, 0.67.0, 0.78.0, 0.4.1 | MIT OR Apache-2.0 | `crates/carpinote-history` | Versiones exactas; Rust 1.95 o posterior; nunca en el build web ([D6](architecture.md#6-decisiones)) |
| Usar el core desde JavaScript | `wasm-bindgen`, `js-sys` | 0.2.130, 0.3.107 | MIT OR Apache-2.0 | `crates/carpinote-wasm` | `wasm-bindgen-cli` tiene que ser de la misma versión |
| Ventana, menús e IPC de escritorio | `tauri`, `@tauri-apps/api` | 2.13.0 | Apache-2.0 OR MIT | `apps/desktop` | En Linux usa WebKitGTK; en Windows, WebView2 |
| Diálogos de abrir y guardar | `tauri-plugin-dialog` | 2.9.0 | Apache-2.0 OR MIT | `apps/desktop/src-tauri` | Solo se llama desde Rust |
| Portapapeles de escritorio | `tauri-plugin-clipboard-manager` | 2.5.0 | Apache-2.0 OR MIT | `apps/desktop/src-tauri` | Solo se llama desde Rust |
| Carpetas de datos y configuración | `dirs` | 7.0.0 | MIT OR Apache-2.0 | `apps/desktop/src-tauri` | — |
| Espacio libre en disco | `fs4` | 1.1.1 | MIT OR Apache-2.0 | `apps/desktop/src-tauri` | — |
| Inodos libres en Unix | `libc` | 0.2.192 | MIT OR Apache-2.0 | `apps/desktop/src-tauri` | Solo Unix |
| Memoria libre | `sysinfo` | 0.40.5 | MIT | `apps/desktop/src-tauri` | Solo la función `system` |
| Lista de fuentes instaladas | `fontdb` | 0.24.0 | MIT | `apps/desktop/src-tauri/src/fonts.rs` | — |
| Papelera del sistema | `trash` | 5.4.2 | MIT | `apps/desktop/src-tauri` | — |
| Leer y dibujar diagramas Mermaid | `@mermaid-js/mermaid-base` y `@mermaid-js/diagram-*` | 13.0.0 | MIT | `packages/editor/src/mermaid` | Se carga al usarlo; incluye código adaptado de `@braintree/sanitize-url` y `mermaid-ascii` |
| Editor de diagramas | `@excalidraw/excalidraw` | 0.18.1 | MIT | `packages/editor/src/excalidraw` | Se carga al usarlo; `excalidrawOffline` lo modifica al compilar ([D31](architecture.md#6-decisiones)) |
| Lo exige Excalidraw | `react`, `react-dom` | 19.3.1 | MIT | `packages/editor/src/excalidraw/render.ts` | Ningún otro código los usa |
| Convertir Mermaid en figuras de Excalidraw | `@excalidraw/mermaid-to-excalidraw` | 3.6.0 | MIT | `packages/editor/src/excalidraw/mermaidShapes.ts` | Se carga al usarlo ([D35](architecture.md#6-decisiones)) |
| Editar videos y grabar la pantalla en Linux | `mediabunny` | 1.66.8 | MPL-2.0 | `packages/editor/src/video/` | Se carga al usarlo; se distribuye sin modificar y su código fuente está en [su repositorio](https://github.com/Vanilagy/mediabunny) ([D49](architecture.md#6-decisiones)) |

## 2. Código que viene de capy

capy es el proyecto del mismo autor y la implementación de referencia del formato y del editor. capy no tiene archivo `LICENSE`; el mismo autor relicencia en carpinote el código que se trae de ahí bajo MIT, la licencia de este repo (`LICENSE`). Todo lo copiado de capy queda bajo MIT por esa relicencia y se registra aquí en el mismo cambio.

| Origen en capy | Destino en carpinote |
| --- | --- |
| `crates/capy-note` (`archive.rs`, `history.rs`, `lib.rs`) | `crates/carpinote-core` (archivo y límites) y `crates/carpinote-history` (semántica del historial, commit, meta y trailers) |
| `app/src/notes/doc.js` (commit `17da574`) | `packages/editor/src/document/` (`runs.ts`, `segments.ts`, `blocks.ts`, `docJson.ts`, `markdown.ts`, `assetPlan.ts`, `fileNames.ts`, `formatLimits.ts`, `links.ts` e `imageSize.ts`) |
| `app/src/notes/dom.js` (commit `17da574`) | `packages/editor/src/editor/dom.ts` |
| `app/src/notes/editing.js` (commit `17da574`) | `packages/editor/src/editor/editing.ts` |
| `app/src/notes/NotePanel.svelte` (commit `17da574`) | `packages/editor/src/NoteEditor.svelte` y componentes `Editor`, `Toolbar`, `Subbar`, `ChipView`, `HistoryPanel`, `WarningsDialog`; controladores `editor/*.js` |
| `app/src/notes/notes.test.js` (commit `17da574`) | `packages/editor/src/document/notes.test.js` (adaptado a límites del core y a `@/`) |
| `app/src/viewers/tableWidths.js` y `tableWidths.test.js` | `packages/editor/src/document/tableWidths.ts` y `tableWidths.test.js` |
| `app/src/viewers/tableDom.js` y `tableDom.test.js` | `packages/editor/src/editor/tableDom.ts` y `tableDom.test.js` |
| `app/src/lib/i18n.js` y las claves de notas de `app/src/lib/locales/en.js` | `packages/editor/src/i18n.ts` y `locales/en.ts` |
| `app/src/lib/Icon.svelte` (geometría Lucide-style de los íconos usados) | `packages/editor/src/ui/Icon.svelte` y `ui/icons.ts` |
| `app/src/theme.css` (tokens de color, tipografía y forma) | `packages/editor/src/theme.css` con prefijo `--cn-*` |

Desde el PR #22 de capy (2026-12-21) capy consume el core, el historial y `packages/editor` de este repo (en la revisión que fija se llaman `capynote-*`) por ruta relativa a un checkout hermano, con la revisión fijada por SHA en su `.capynote-rev`; el editor duplicado de `app/src/notes` se eliminó y los bugs se arreglan solo en `packages/editor`.

## 3. Contenido que se distribuye

| Contenido | Origen | Licencia | Dónde vive |
| --- | --- | --- | --- |
| Iconos de la interfaz | `lucide-static` 1.96.0, sin cambios en las figuras; © Lucide Contributors, y algunos de Feather, © Cole Bemis | ISC y MIT | `packages/editor/src/icons/*.svg`, con su `LICENSE` |
| Iconos de sitios | `simple-icons` 16.41.0, sin cambios | CC0-1.0 | `packages/editor/src/icons/sites/*.svg` |
| Excalifont | Excalidraw, © 2024 Excalidraw | OFL-1.1, según [su página](https://plus.excalidraw.com/excalifont); el archivo no la declara | Dentro de `@excalidraw/excalidraw` |
| Virgil | [excalidraw/virgil](https://github.com/excalidraw/virgil), © 2021 Ellinor Rapp; el archivo declara © 2011 Your Own Font Foundry | OFL-1.1 | Dentro de `@excalidraw/excalidraw` |
| Nunito | © 2014 The Nunito Project Authors | OFL-1.1 | Dentro de `@excalidraw/excalidraw` |
| Lilita One | © 2011 Juan Montoreano | OFL-1.1 | Dentro de `@excalidraw/excalidraw` |
| Assistant | © 2020 The Assistant Project Authors; © 2010 The Source Sans Pro Authors | OFL-1.1 | Dentro de `@excalidraw/excalidraw` |
| Cascadia Code | © Microsoft | OFL-1.1 | Dentro de `@excalidraw/excalidraw` |
| Comic Shanns | © 2018 Shannon Miwa | MIT | Dentro de `@excalidraw/excalidraw` |

- Ni `lucide-static` ni `simple-icons` son dependencias: solo se usaron para extraer las figuras. Son propios los iconos `restore`, `pixelate`, `number`, `rowAdd`, `rowRemove`, `columnAdd` y `columnRemove`.
- Algunos logos de `simple-icons` tienen licencia propia en su `data/simple-icons.json`: se comprueba al agregar un sitio. Rust quedó fuera por eso (CC-BY-SA-4.0). Los logotipos siguen siendo marcas de sus titulares.
- Las fuentes que usa un dibujo quedan incrustadas en su SVG.
- **No se distribuyen** Xiaolai SC (12,7 MB; el texto chino, japonés y coreano usa la fuente del sistema) ni Liberation Sans (la versión 1.05 del paquete es GPL-2.0 con excepciones). Un test del build comprueba las dos ([D31](architecture.md#6-decisiones)).
- El programa de Windows enlaza el cargador estático de WebView2 (© Microsoft Corporation, BSD-3-Clause), que viene dentro de `webview2-com-sys`.
- El AppImage lleva además las bibliotecas del sistema que copia la herramienta de Tauri (WebKitGTK, GTK), con sus archivos `copyright` en `usr/share/doc`.

## 4. Avisos de licencias

Cada build deja `THIRD_PARTY_NOTICES.txt` con el nombre, la versión, la licencia y el texto de todo lo que lleva esa app, y se lee en Preferencias → General → «Licencias de terceros» ([D48](architecture.md#6-decisiones)). Lo arma `thirdPartyNotices` (`packages/editor/vite/notices.js`) con tres fuentes:

| Fuente | Qué aporta | Cómo se actualiza |
| --- | --- | --- |
| `build.license` de Vite | Los paquetes npm que quedan en el bundle, y los archivos `NOTICE` o `THIRD_PARTY_NOTICES` que traigan | Sola, en cada build |
| `third-party/rust-web.json` y `third-party/rust-desktop.json` | Los crates del WASM y del programa de escritorio en los tres sistemas | `pnpm notices` |
| `third-party/content.json` y `third-party/texts/` | Contenido copiado, la biblioteca estándar de Rust y los textos que un paquete no trae | A mano |

- **Al cambiar `Cargo.lock` o un `Cargo.toml`** hay que correr `pnpm notices` y versionar el resultado: guarda una huella de esos archivos y una prueba falla si no coincide. Necesita `cargo-about` 0.9.3 en el contenedor ([dev-environment.md §2](dev-environment.md#2-contenedor)) y no usa la red, para que el resultado no dependa del día.
- **Un paquete o un crate sin licencia o sin texto detiene el build** y dice cuál es: se agrega a `content.json` con el texto de su repositorio. `cargo-about` da una plantilla con `<year>` cuando no reconoce el archivo de un crate; `generate.mjs` la cambia por el archivo real y una prueba comprueba que no quede ninguna.
- **Una licencia de Rust que no está en `third-party/about.toml` detiene `pnpm notices`** hasta que alguien la revise.
