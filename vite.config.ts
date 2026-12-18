import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import process from 'node:process';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: {
    // Maps are written without a sourceMappingURL comment and moved out of dist by
    // scripts/move-source-maps.mjs, so the installed app carries none.
    sourcemap: 'hidden',
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'ui',
          include: ['src/**/*.test.{ts,tsx}'],
          globals: true,
          environment: 'jsdom',
          setupFiles: './src/test/setup.ts',
          execArgv: ['--no-experimental-webstorage'],
          server: {
            deps: {
              inline: ['@primer/react'],
            },
          },
        },
      },
      {
        test: {
          name: 'mock-server',
          include: ['mock-server/src/**/*.test.ts'],
          globals: true,
          environment: 'node',
        },
      },
      {
        test: {
          name: 'scripts',
          include: ['scripts/**/*.test.ts'],
          globals: true,
          environment: 'node',
        },
      },
    ],
  },
});
