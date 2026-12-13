import { app, BrowserWindow, powerMonitor, session, shell } from 'electron'
import { join } from 'node:path'
import { registerIpc } from './ipc'

const isDev = !app.isPackaged

/**
 * The renderer's meta policy is the baseline. A real header is added for the
 * packaged app because `frame-ancestors` is ignored in a meta tag.
 */
const PACKAGED_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ')

type Host = ReturnType<typeof registerIpc>
let host: Host | null = null

function createWindow(agentHost: Host): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Cairnode',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    backgroundColor: '#faf9f6',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })

  win.on('ready-to-show', () => win.show())

  // A detached Bash group must not outlive the window that started it.
  win.on('closed', () => agentHost.abortAll('window_closed'))

  // Never let the app navigate itself away from the local renderer.
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault()
  })

  // There is no webview in this app; refuse to attach one even if a future
  // renderer bug or a compromised dependency tries.
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())

  // External links open in the user's browser, never in-app. Parse rather than
  // prefix-match so `https://` is the real scheme, and allow only https.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url)
      if (target.protocol === 'https:') void shell.openExternal(target.toString())
    } catch {
      // A malformed URL gets no handler at all.
    }
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (isDev && devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

void app.whenReady().then(() => {
  host = registerIpc()

  if (!isDev) {
    // Add a header policy so `frame-ancestors` is actually enforced; the meta
    // tag in index.html remains the baseline for development.
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [PACKAGED_CSP],
        },
      })
    })
  }

  // A suspended machine stops network reads; end the turn instead of letting
  // it look alive until the socket eventually times out.
  powerMonitor.on('suspend', () => host?.abortAll('suspend'))

  createWindow(host)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && host) createWindow(host)
  })
})

app.on('before-quit', () => host?.abortAll('quit'))

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
