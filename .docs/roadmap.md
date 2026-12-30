# Roadmap

Única lista de trabajo pendiente. Lo terminado se borra en el mismo commit que lo cierra y lo que pasa a ser verdad se documenta en el `.docs/` que le corresponde.

Cada punto se trabaja con la [skill `cn-task`](../.agents/skills/cn-task/SKILL.md).

## Decisiones abiertas

| Decisión | Bloquea |
| --- | --- |
| Convertir imágenes a WebP/AVIF al insertarlas (opcional): lo que más achica una nota. | — |
| Firmar los builds de macOS y Windows después de v1. | — |

## Visión

- v1: editor en web (vista y edición), escritorio y capy con el mismo código; historial solo en los hosts nativos (el web conserva `history.bundle` intacto como bytes opacos); copiar imagen, anotar imágenes e historial por adjunto.

## Backlog

Los puntos son independientes. Corren en paralelo solo si tocan archivos distintos; si no, se hacen en secuencia.

### Funciones nuevas (después de v1)

#### Mejoras post-v1 no prioritarias

N12 y N14 son mejoras para después de v1, no prioritarias ahora.

- **N12 — Notas de ejemplo (`.carpi`).** Incluir notas de ejemplo listas para abrir (en el repositorio, la versión web y/o desde la pantalla inicial) que muestren bloques, formato, tablas redimensionables, enlaces, código, chips de imágenes/archivos/pegados y capacidades del formato para descubrir qué se puede hacer con carpinote.
- **N14 — Grabar la pantalla en el escritorio.** El host web ya lo hace ([D50](architecture.md#6-decisiones)). Falta probar `getDisplayMedia` con una pantalla real en WebKitGTK (Wayland y X11), WebView2 y WKWebView, y elegir cómo codificar donde `MediaRecorder` no sirve. En cada sistema donde funcione, `DesktopHost` aporta `system.recordScreen`; en los demás la acción sigue oculta.
