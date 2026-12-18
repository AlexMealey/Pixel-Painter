import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icons/icon.svg'],
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        // API and websocket traffic must always hit the network
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/],
      },
      manifest: {
        name: 'Pixel Painter',
        short_name: 'Pixel Painter',
        description: 'Pixel art editor with offline support, collaboration and Minecraft texture tools',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#1b1d24',
        theme_color: '#1b1d24',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        file_handlers: [
          { action: '/app', accept: { 'application/x-pixel-painter': ['.pxp'], 'application/x-aseprite': ['.aseprite', '.ase'] } },
        ],
      } as never,
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:8080', '/ws': { target: 'ws://localhost:8080', ws: true } } },
  // `vite preview` is the static, guest-only build used by the e2e tests: no API behind it
  preview: { proxy: {} },
});
