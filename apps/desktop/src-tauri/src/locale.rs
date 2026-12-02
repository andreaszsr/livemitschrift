//! The user's preferred languages for the UI. WKWebView reports languages
//! based on the app bundle's localizations, so the system list is read here.
//!
//! Errors returned to the UI use codes ("LM:<code>[:<number>]") that the
//! frontend translates; see `apps/desktop/src/messages.ts`.

/// BCP 47 tags in the user's order, such as "de-DE" or "en-GB".
#[tauri::command]
pub fn preferred_languages() -> Vec<String> {
    // The automated smoke tests find controls by their German names; the
    // manual "live" mode of a test build keeps the real system languages.
    if cfg!(feature = "storage-smoke-test") && std::env::var("LIVEMITSCHRIFT_STORAGE_SMOKE_MODE").is_ok_and(|mode| mode != "live") {
        return vec!["de".into()];
    }
    system_languages()
}

#[cfg(target_os = "macos")]
fn system_languages() -> Vec<String> {
    objc2_foundation::NSLocale::preferredLanguages().iter().map(|language| language.to_string()).take(20).collect()
}

#[cfg(not(target_os = "macos"))]
fn system_languages() -> Vec<String> {
    Vec::new()
}
