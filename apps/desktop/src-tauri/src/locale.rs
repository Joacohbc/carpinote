//! Native chrome strings (macOS menu and dialog filters). Both Spanish and English live in this
//! table; the UI can pass its locale, and commands default to the system locale when omitted.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Locale {
    Es,
    En,
}

impl Locale {
    pub fn from_tag(tag: &str) -> Self {
        if tag.trim().to_ascii_lowercase().starts_with("es") {
            Locale::Es
        } else {
            Locale::En
        }
    }

    pub fn system() -> Self {
        for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
            if let Ok(value) = std::env::var(key) {
                if !value.trim().is_empty() {
                    return Self::from_tag(&value);
                }
            }
        }
        Locale::En
    }

    pub fn open_filter(self) -> &'static str {
        match self {
            Locale::Es => "Notas de carpinote",
            Locale::En => "carpinote notes",
        }
    }

    pub fn zip_filter(self) -> &'static str {
        match self {
            Locale::Es => "Archivos ZIP",
            Locale::En => "ZIP archives",
        }
    }

    pub fn media_filter(self) -> &'static str {
        match self {
            Locale::Es => "Imágenes, video y audio",
            Locale::En => "Images, video and audio",
        }
    }

    pub fn record_screen(
        self,
        monitor: &str,
        width: u32,
        height: u32,
        has_sound: bool,
    ) -> RecordScreenStrings {
        let monitor = format!("{monitor} ({width} × {height})");
        let monitor = monitor.trim();
        match self {
            Locale::Es => {
                let sound = if has_sound {
                    "con el sonido del sistema y sin micrófono"
                } else {
                    "sin sonido"
                };
                RecordScreenStrings {
                    title: "Grabar la pantalla",
                    message: format!("Se grabará todo el monitor {monitor}, {sound}. Se verá cualquier ventana o notificación que aparezca en él."),
                    accept: "Grabar",
                    cancel: "Cancelar",
                }
            }
            Locale::En => {
                let sound = if has_sound {
                    "with the system sound and no microphone"
                } else {
                    "without sound"
                };
                RecordScreenStrings {
                    title: "Record the screen",
                    message: format!("The whole monitor {monitor} will be recorded, {sound}. Any window or notification that appears on it will be visible."),
                    accept: "Record",
                    cancel: "Cancel",
                }
            }
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn menu(self) -> MenuStrings {
        match self {
            Locale::Es => MenuStrings {
                new_note: "Nueva nota",
                open: "Abrir…",
                save: "Guardar",
                save_as: "Guardar como…",
                file: "Archivo",
                edit: "Editar",
                window: "Ventana",
            },
            Locale::En => MenuStrings {
                new_note: "New Note",
                open: "Open…",
                save: "Save",
                save_as: "Save As…",
                file: "File",
                edit: "Edit",
                window: "Window",
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordScreenStrings {
    pub title: &'static str,
    pub message: String,
    pub accept: &'static str,
    pub cancel: &'static str,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuStrings {
    pub new_note: &'static str,
    pub open: &'static str,
    pub save: &'static str,
    pub save_as: &'static str,
    pub file: &'static str,
    pub edit: &'static str,
    pub window: &'static str,
}

pub fn resolve(locale: Option<&str>) -> Locale {
    match locale {
        Some(tag) => Locale::from_tag(tag),
        None => Locale::system(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_will_be_recorded_before_recording() {
        let es = Locale::Es.record_screen("HDMI-1", 1920, 1080, true);
        assert!(es.message.contains("HDMI-1 (1920 × 1080)"));
        assert!(es.message.contains("con el sonido del sistema"));
        let en = Locale::En.record_screen("", 800, 600, false);
        assert!(en
            .message
            .contains("monitor (800 × 600) will be recorded, without sound"));
    }

    #[test]
    fn locale_table_has_spanish_and_english_chrome_strings() {
        assert_eq!(Locale::from_tag("es-AR"), Locale::Es);
        assert_eq!(Locale::from_tag("EN-us"), Locale::En);
        assert_ne!(Locale::Es.open_filter(), Locale::En.open_filter());
        assert_ne!(Locale::Es.media_filter(), Locale::En.media_filter());
        let es = Locale::Es.menu();
        let en = Locale::En.menu();
        assert_eq!(es.new_note, "Nueva nota");
        assert_eq!(en.new_note, "New Note");
        assert_ne!(es.save, en.save);
        assert_ne!(es.file, en.file);
    }
}
