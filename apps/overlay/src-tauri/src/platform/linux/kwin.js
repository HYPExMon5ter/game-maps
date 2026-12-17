// Runs inside KDE Plasma's window manager while Game Maps does (see kwin.rs): tells it which
// process's window is in front, and where that is.

function report() {
  const window = workspace.activeWindow
  const desktop = workspace.virtualScreenGeometry
  const at = window ? window.clientGeometry : desktop
  const area = [(at.x - desktop.x) / desktop.width, (at.y - desktop.y) / desktop.height, at.width / desktop.width, at.height / desktop.height]
  callDBus('$BUS_NAME', '/', 'com.gamemaps.Overlay', 'InFront', [window ? window.pid : 0, ...area].join(' '))
}

function watch(window) {
  window.clientGeometryChanged.connect(() => {
    if (window.active) report()
  })
}

workspace.windowList().forEach(watch)
workspace.windowAdded.connect(watch)
workspace.windowActivated.connect(report)
report()
