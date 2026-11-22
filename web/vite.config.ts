import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { thirdPartyNotices } from './notices.js'

export default defineConfig({
  plugins: [thirdPartyNotices()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/web',
    lib: {
      entry: fileURLToPath(new URL('./main.tsx', import.meta.url)),
      name: 'CodebaseExplainer',
      formats: ['iife'],
      fileName: () => 'app.js',
      cssFileName: 'app',
    },
  },
})
