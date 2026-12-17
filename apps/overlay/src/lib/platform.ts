// What the app runs on. Windows shows its pages with WebView2, Linux with WebKitGTK.

export const ON_LINUX = navigator.userAgent.includes('Linux')

/** Development only: the page is open in a browser, without the app around it (see `dev/fixture`). */
export const IN_BROWSER = import.meta.env.DEV && typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)

/** For the styles: WebKitGTK draws some controls its own way. */
export function markPlatform() {
  document.documentElement.toggleAttribute('data-linux', ON_LINUX)
}
