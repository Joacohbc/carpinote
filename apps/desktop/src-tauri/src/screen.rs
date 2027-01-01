//! How this system can record its screen, and the permission to share it with the webview.

use serde::Serialize;
use tauri::webview::{PermissionKind, PermissionResponse};

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The webview asks the system, which shows its own picker.
    Webview,
    /// The `ffmpeg` of the system captures a monitor of X11.
    Ffmpeg,
    None,
}

pub fn source() -> Source {
    choose(
        is_shareable,
        x11_display().is_some(),
        crate::screen_ffmpeg::is_available,
    )
}

fn choose(is_shareable: impl Fn() -> bool, is_x11: bool, has_ffmpeg: impl Fn() -> bool) -> Source {
    if is_shareable() {
        Source::Webview
    } else if is_x11 && has_ffmpeg() {
        Source::Ffmpeg
    } else {
        Source::None
    }
}

/// The display to capture. None on Wayland, where X11 only shows the windows of old apps.
pub fn x11_display() -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    display_of(|key| std::env::var(key).ok())
}

fn display_of(var: impl Fn(&str) -> Option<String>) -> Option<String> {
    let value = |key| var(key).filter(|text| !text.is_empty());
    let is_wayland = value("WAYLAND_DISPLAY").is_some()
        || value("XDG_SESSION_TYPE").is_some_and(|kind| kind == "wayland");
    if is_wayland {
        return None;
    }
    value("DISPLAY")
}

/// On Linux the portal of the desktop shares the screen and shows its own picker, so what the user
/// decides there is the permission. Anything else keeps the answer of the webview.
pub fn permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::DisplayCapture if cfg!(target_os = "linux") => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}

/// Some desktops have no portal that shares the screen, such as Cinnamon on X11: WebKitGTK would only fail.
#[cfg(target_os = "linux")]
fn is_shareable() -> bool {
    use gio::glib::{Variant, VariantTy};
    use gio::prelude::*;

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    /// The question can start the portal, which is slow just after login. Nothing waits for it.
    const TIMEOUT_MS: i32 = 10_000;

    let ask = || -> Result<Option<u32>, gio::glib::Error> {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)?;
        let answer = bus.call_sync(
            Some(PORTAL),
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&("org.freedesktop.portal.ScreenCast", "AvailableSourceTypes").to_variant()),
            VariantTy::new("(v)").ok(),
            gio::DBusCallFlags::NONE,
            TIMEOUT_MS,
            gio::Cancellable::NONE,
        )?;
        let value: Variant = answer.child_value(0);
        Ok(value.as_variant().and_then(|types| types.get::<u32>()))
    };
    matches!(ask(), Ok(Some(types)) if types != 0)
}

/// WebView2 has the picker of Chromium, and WKWebView the one of macOS because of `Info.plist`.
#[cfg(not(target_os = "linux"))]
fn is_shareable() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_picker_of_the_system_goes_first() {
        assert_eq!(choose(|| true, true, || true), Source::Webview);
        assert_eq!(choose(|| false, true, || true), Source::Ffmpeg);
        assert_eq!(choose(|| false, true, || false), Source::None);
        assert_eq!(choose(|| false, false, || true), Source::None);
    }

    #[test]
    fn only_a_session_of_x11_has_a_display_to_capture() {
        let display = |vars: &[(&str, &str)]| {
            display_of(|key| {
                vars.iter()
                    .find(|(name, _)| *name == key)
                    .map(|(_, value)| value.to_string())
            })
        };
        assert_eq!(display(&[("DISPLAY", ":0")]), Some(":0".into()));
        assert_eq!(
            display(&[
                ("DISPLAY", ":1"),
                ("XDG_SESSION_TYPE", "x11"),
                ("WAYLAND_DISPLAY", "")
            ]),
            Some(":1".into())
        );
        assert_eq!(
            display(&[("DISPLAY", ":0"), ("XDG_SESSION_TYPE", "wayland")]),
            None
        );
        assert_eq!(
            display(&[("DISPLAY", ":0"), ("WAYLAND_DISPLAY", "wayland-0")]),
            None
        );
        assert_eq!(display(&[("DISPLAY", "")]), None);
        assert_eq!(display(&[]), None);
    }

    /// Without this key macOS does not give `getDisplayMedia` to the page.
    #[test]
    fn macos_declares_why_it_records_the_screen() {
        assert!(
            include_str!("../Info.plist").contains("<key>NSScreenCaptureUsageDescription</key>")
        );
    }

    #[test]
    fn only_sharing_the_screen_is_allowed() {
        let expected = if cfg!(target_os = "linux") {
            PermissionResponse::Allow
        } else {
            PermissionResponse::Default
        };
        assert_eq!(permission(PermissionKind::DisplayCapture), expected);
        for kind in [
            PermissionKind::Camera,
            PermissionKind::Microphone,
            PermissionKind::Geolocation,
        ] {
            assert_eq!(permission(kind), PermissionResponse::Default);
        }
    }
}
