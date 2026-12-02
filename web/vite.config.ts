import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { thirdPartyNotices } from './notices.js'

export default defineConfig({
  plugins: [thirdPartyNotices()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/web',
    // Keep light-dark() native. Lightning CSS would otherwise lower it to prefers-color-scheme switches, so the
    // chrome followed the system instead of the theme's own scheme, which apply() sets as color-scheme on :root.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
    lib: {
      entry: fileURLToPath(new URL('./main.tsx', import.meta.url)),
      name: 'Pabalu',
      formats: ['iife'],
      fileName: () => 'app.js',
      cssFileName: 'app',
    },
  },
})
