//! Whether this system can share its screen with the webview, and the permission to do it.

use tauri::webview::{PermissionKind, PermissionResponse};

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
pub fn is_shareable() -> bool {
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

/// WebView2 has the picker of Chromium. WKWebView is not tried yet.
#[cfg(not(target_os = "linux"))]
pub fn is_shareable() -> bool {
    cfg!(windows)
}

#[cfg(test)]
mod tests {
    use super::*;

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
