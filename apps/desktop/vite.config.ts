import { defineConfig } from 'vite';

// Tauri serves the dev server inside its window; keep the port fixed and don't open a browser.
export default defineConfig({
  clearScreen: false,
  // Never watch the Rust side: its build output is locked while compiling (EBUSY on Windows).
  server: { port: 5175, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  // Two pages: the app, and the stage view's own window (second screen or projector).
  build: { target: 'es2022', sourcemap: true, rollupOptions: { input: { main: 'index.html', stage: 'stage.html' } } },
});
