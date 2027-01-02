# Producto

Qué es carpinote, quién lo usa y qué flujos cubre. Lo que falta construir está en [roadmap.md](roadmap.md).

## 1. Propósito

carpinote es un editor de notas `.carpi`: texto con formato, tablas, imágenes, video, audio e historial de versiones en un solo archivo. Corre igual en tres lugares, con una sola base de código:

- **Escritorio:** app Tauri v2 para Linux, macOS y Windows.
- **Web sin servidor:** sitio estático o un único `carpinote.html`; todo el formato se procesa en el navegador con WASM.
- **Dentro de capy:** capy (terminal para agentes de IA y editor) usa el mismo editor como panel de notas.

## 2. Actores

| Actor | Qué hace |
| --- | --- |
| Autor | Única persona que usa la app: crea, edita y guarda sus notas. No hay cuentas, servidor ni colaboración. |
| Host | El entorno donde corre el editor (web, escritorio o capy). Mueve bytes y ofrece portapapeles, diálogos y acciones propias ([architecture.md §3](architecture.md#3-notehost)). |
| Agente de IA | Lee la nota exportada como Markdown (`note.md` o el prompt que arma capy). Solo escribe notas a través de un host, en Markdown ([architecture.md D55](architecture.md#6-decisiones)). |

## 3. Flujos

1. **Abrir:** el autor elige un `.carpi`; el core lo valida y el editor muestra el documento. Si la versión del archivo es mayor que la soportada, se abre en solo lectura ([format.md §4](format.md#4-reglas-de-compatibilidad)).
2. **Editar:** escribir, pegar, insertar adjuntos. En los hosts nativos, cada pausa o acción estructural genera un checkpoint en el historial; el build web es solo vista y edición.
3. **Guardar:** el core empaqueta el zip y el host lo escribe de forma atómica (escritorio) o con File System Access / descarga (web). El build web conserva `history.bundle` byte a byte como bytes opacos.
4. **Historial (solo hosts nativos):** ir a un checkpoint, rehacer y restaurar una sola imagen sin cambiar el texto.

## 4. Principios

- **Liviano:** la escritura no espera a WASM ni a librerías pesadas; lo pesado se carga al usarlo.
- **Offline:** después de cargar no hace ninguna petición de red.
- **Archivo abierto:** un `.carpi` es un zip legible con cualquier herramienta; `note.md` se entiende sin la app.
- **Sin pérdida de datos:** una versión vieja nunca borra lo que agregó una nueva; el build web no interpreta ni recorta el historial.
