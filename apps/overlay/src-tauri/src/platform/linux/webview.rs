//! Hearing about WebKitGTK's processes failing.

use tauri::WebviewWindow;
use webkit2gtk::{WebProcessTerminationReason, WebViewExt as _};

use crate::platform::WebviewFailure;

/// Calls `failed` whenever the process that runs the page dies, and has the page load again.
/// Each window has its own, so it's never all of them.
pub fn watch_webview(window: &WebviewWindow, failed: impl Fn(WebviewFailure) + Send + 'static) -> tauri::Result<()> {
    let label = window.label().to_owned();
    window.with_webview(move |webview| {
        webview.inner().connect_web_process_terminated(move |view, reason| {
            // The app did that itself.
            if reason == WebProcessTerminationReason::TerminatedByApi {
                return;
            }
            log::error!("web view process failed in {label}: {reason:?}");
            failed(WebviewFailure::Page);
            view.reload();
        });
    })
}
