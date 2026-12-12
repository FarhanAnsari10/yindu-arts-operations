import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Inbuilt CLIP engine (@huggingface/transformers) is lazy-loaded at runtime — keep it out of
  // the initial bundle and out of dev pre-bundling so its ONNX/WASM runtime loads on demand.
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  build: {
    chunkSizeWarningLimit: 1200,
  },
  // Best-effort cross-origin isolation for the ONNX WASM runtime in dev/preview.
  // credentialless COEP keeps external catalogue images loading; production hosts can
  // serve the same headers, but the CLIP loader also falls back to single-threaded WASM.
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
})
