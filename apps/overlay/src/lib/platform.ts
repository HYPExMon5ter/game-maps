// What the app runs on. Windows shows its pages with WebView2, Linux with WebKitGTK.

export const ON_LINUX = navigator.userAgent.includes('Linux')

/** For the styles: WebKitGTK draws some controls its own way. */
export function markPlatform() {
  document.documentElement.toggleAttribute('data-linux', ON_LINUX)
}
