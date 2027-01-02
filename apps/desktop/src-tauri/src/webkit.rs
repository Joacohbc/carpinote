//! Prepares WebKitGTK: how it paints and where it finds the codecs.
//!
//! Without the GPU every system shows the window, but a full repaint
//! is slow; with it, some NVIDIA drivers leave the window blank, so it is opt-in.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

use crate::resources::default_config_root;

const GPU_VARIABLE: &str = "CARPINOTE_GPU_COMPOSITING";
const WEBKIT_VARIABLE: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";

const PLUGINS_VARIABLE: &str = "GST_PLUGIN_SYSTEM_PATH_1_0";
const REGISTRY_VARIABLE: &str = "GST_REGISTRY_1_0";
/// Where Debian, Fedora and Arch keep the plugins of GStreamer.
const PLUGIN_DIRS: [&str; 3] = [
    "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
    "/usr/lib64/gstreamer-1.0",
    "/usr/lib/gstreamer-1.0",
];

/// The AppImage has GStreamer without plugins and its launcher hides those of the system, so no video
/// or sound could be played and WebKit closed the page. None outside of an AppImage.
fn system_plugins(app: Option<&OsStr>, dirs: &[&str]) -> Option<OsString> {
    app.filter(|app| !app.is_empty())?;
    let found: Vec<PathBuf> = dirs
        .iter()
        .map(PathBuf::from)
        .filter(|dir| dir.is_dir())
        .collect();
    if found.is_empty() {
        return None;
    }
    std::env::join_paths(found).ok()
}

/// `CARPINOTE_GPU_COMPOSITING` wins over the preference: it is the way back from a blank window.
fn is_gpu_enabled(variable: Option<&OsStr>, config_root: Option<&Path>) -> bool {
    match variable.and_then(OsStr::to_str) {
        Some("1") => true,
        Some("0") => false,
        _ => config_root.is_some_and(is_gpu_preferred),
    }
}

fn is_gpu_preferred(config_root: &Path) -> bool {
    fs::read(config_root.join("preferences.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|preferences| preferences["gpuCompositing"] == "on")
}

/// Must run at startup, before there are other threads and before GTK or WebKit start.
pub fn configure() {
    let config_root = default_config_root().ok();
    let is_enabled = is_gpu_enabled(
        std::env::var_os(GPU_VARIABLE).as_deref(),
        config_root.as_deref(),
    );
    let plugins = system_plugins(std::env::var_os("APPDIR").as_deref(), &PLUGIN_DIRS);
    // SAFETY: called at startup before any threads or GTK/WebKit initialization.
    unsafe {
        if is_enabled {
            // It may be inherited from the program that opened carpinote.
            std::env::remove_var(WEBKIT_VARIABLE);
        } else if std::env::var_os(WEBKIT_VARIABLE).is_none() {
            std::env::set_var(WEBKIT_VARIABLE, "1");
        }
        if let Some(plugins) = plugins {
            std::env::set_var(PLUGINS_VARIABLE, plugins);
            // Its GStreamer can be another version, which must not rewrite the list of the system.
            if let Some(cache) = dirs::cache_dir() {
                std::env::set_var(REGISTRY_VARIABLE, cache.join("carpinote/gstreamer.bin"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_preferences(name: &str, text: Option<&str>, check: impl Fn(&Path)) {
        let root =
            std::env::temp_dir().join(format!("carpinote-webkit-{}-{name}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        if let Some(text) = text {
            fs::write(root.join("preferences.json"), text).unwrap();
        }
        check(&root);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_appimage_uses_the_codecs_of_the_system() {
        let root = std::env::temp_dir().join(format!("carpinote-plugins-{}", std::process::id()));
        let (first, second) = (root.join("a"), root.join("b"));
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        let missing = root.join("missing");
        let dirs = [&first, &missing, &second].map(|dir| dir.to_str().unwrap());
        let app = Some(OsStr::new("/tmp/.mount_a"));
        let expected = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(system_plugins(app, &dirs), Some(expected));
        assert_eq!(system_plugins(app, &dirs[1..2]), None);
        assert_eq!(system_plugins(None, &dirs), None);
        assert_eq!(system_plugins(Some(OsStr::new("")), &dirs), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn gpu_is_used_only_when_the_preference_asks_for_it() {
        for (name, text, expected) in [
            ("on", Some(r#"{"gpuCompositing":"on"}"#), true),
            ("other", Some(r#"{"gpuCompositing":true}"#), false),
            ("unset", Some(r#"{"language":"es"}"#), false),
            ("list", Some("[]"), false),
            ("broken", Some("{"), false),
            ("missing", None, false),
        ] {
            with_preferences(name, text, |root| {
                assert_eq!(is_gpu_enabled(None, Some(root)), expected, "{name}");
            });
        }
        assert!(!is_gpu_enabled(None, None));
    }

    #[test]
    fn the_variable_wins_over_the_preference() {
        with_preferences("variable", Some(r#"{"gpuCompositing":"on"}"#), |root| {
            assert!(!is_gpu_enabled(Some(OsStr::new("0")), Some(root)));
            assert!(is_gpu_enabled(Some(OsStr::new("")), Some(root)));
        });
        assert!(is_gpu_enabled(Some(OsStr::new("1")), None));
    }
}
