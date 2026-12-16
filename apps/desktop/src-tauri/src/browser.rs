//! Open only a validated HTTP(S) read link, with arguments passed without a shell.
fn viewer_url(value: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(value).map_err(|error| error.to_string())?;
    let identity = url.path().strip_prefix("/notebook/").unwrap_or("");
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
        || identity.len() != 64 || !identity.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Invalid live-view URL.".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_live_viewer(url: String) -> Result<(), String> {
    let url = viewer_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let program = if cfg!(target_os = "macos") { "open" }
            else if cfg!(target_os = "windows") { "explorer.exe" } else { "xdg-open" };
        let status = std::process::Command::new(program).arg(url.as_str())
            .status().map_err(|error| error.to_string())?;
        if status.success() { Ok(()) } else { Err("Cannot open the default browser.".into()) }
    }).await.map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
fn write_text(pasteboard: &objc2_app_kit::NSPasteboard, text: &str) -> bool {
    pasteboard.clearContents();
    // SAFETY: an immutable string constant exported by AppKit.
    let kind = unsafe { objc2_app_kit::NSPasteboardTypeString };
    pasteboard.setString_forType(&objc2_foundation::NSString::from_str(text), kind)
}

/// WKWebView rejects `navigator.clipboard` in the sharing dialog, so macOS writes
/// the read link natively. Elsewhere the error makes the app use the web API.
#[tauri::command]
pub fn copy_viewer_link(url: String) -> Result<(), String> {
    let url = viewer_url(&url)?;
    #[cfg(target_os = "macos")]
    if write_text(&objc2_app_kit::NSPasteboard::generalPasteboard(), url.as_str()) { return Ok(()); }
    #[cfg(not(target_os = "macos"))]
    let _ = url;
    Err("Cannot write to the clipboard.".into())
}

/// Links in text boxes: only https and mailto, without credentials.
fn external_url(value: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(value).map_err(|error| error.to_string())?;
    let valid = match url.scheme() {
        "https" => url.host_str().is_some() && url.username().is_empty() && url.password().is_none(),
        "mailto" => !url.path().is_empty(),
        _ => false,
    };
    if !valid || value.len() > 2000 { return Err("Only https and mailto links can be opened.".into()); }
    Ok(url)
}

#[tauri::command]
pub async fn open_link(url: String) -> Result<(), String> {
    let url = external_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        // The URL is one argument of `open`, never interpreted by a shell.
        let status = std::process::Command::new("open").arg(url.as_str())
            .status().map_err(|error| error.to_string())?;
        if status.success() { Ok(()) } else { Err("Cannot open the link.".into()) }
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{external_url, viewer_url};
    #[test]
    fn text_box_links_open_only_https_and_mailto() {
        assert!(external_url("https://example.org/skript?x=1#a").is_ok());
        assert!(external_url("mailto:dozent@example.org").is_ok());
        for url in ["http://example.org", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.org", "tel:123", "mailto:"] {
            assert!(external_url(url).is_err(), "{url}");
        }
    }

    /// Uses a private pasteboard; the user's clipboard stays untouched.
    #[cfg(target_os = "macos")]
    #[test]
    fn writes_text_to_a_pasteboard() {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        assert!(super::write_text(&pasteboard, "https://example.org/notebook/a"));
        assert!(super::write_text(&pasteboard, "https://example.org/notebook/b"));
        let text = pasteboard.stringForType(unsafe { NSPasteboardTypeString }).unwrap();
        assert_eq!(text.to_string(), "https://example.org/notebook/b");
    }

    #[test]
    fn opens_only_http_read_links_and_rejects_other_schemes_or_commands() {
        assert!(viewer_url(&format!("http://127.0.0.1:8000/notebook/{}", "a".repeat(64))).is_ok());
        for url in ["file:///etc/passwd", "https://example.com/", "javascript:alert(1)", "http://example.com/notebook/a;open"] {
            assert!(viewer_url(url).is_err());
        }
    }
}
