import { gzipSync } from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The raw EH build exceeds Workers' individual static asset size limit.
// Use an opaque extension to keep HTTP content negotiation independent.
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'compress-duckdb',
      apply: 'build',
      generateBundle(_, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type === 'asset' && asset.fileName.endsWith('.wasm.bin'))
            asset.source = gzipSync(asset.source)
        }
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.includes('duckdb-eh.wasm')
            ? 'assets/[name]-[hash].wasm.bin'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
})
