import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // ビルド結果を相対パスで参照する(https://example.com/drivault/ のようなサブフォルダにも置けるように)
  base: './',
  server: {
    // Google の OAuth クライアントに登録するオリジン(http://localhost:5173)と一致させる
    host: 'localhost',
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        // フェーズ0の計測画面(/spike.html)
        spike: 'spike.html',
      },
    },
  },
  test: {
    environment: 'node',
  },
});
