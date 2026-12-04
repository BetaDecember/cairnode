import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'

/** Fixed so the Playwright web server can wait on a known URL. */
const DEV_PORT = 5183

/**
 * The dev server needs a WebSocket for HMR. The packaged renderer never talks
 * to the network directly, so the strict policy stays in `index.html` and the
 * dev-only source is injected here. Name the one port instead of allowing
 * every local WebSocket.
 */
function devCsp(): Plugin {
  return {
    name: 'cairnode-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        "connect-src 'self'",
        `connect-src 'self' ws://localhost:${DEV_PORT} ws://127.0.0.1:${DEV_PORT}`,
      )
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@core': resolve('src/core'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    server: { port: DEV_PORT, strictPort: true },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@core': resolve('src/core'),
      },
    },
    plugins: [devCsp(), react(), tailwindcss()],
  },
})
