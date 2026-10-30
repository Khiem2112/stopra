import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const DEFAULT_ALLOWED_HOSTS = [
  'localhost',
  '127.0.0.1',
  '.learning-pulse.xyz',
  '.trycloudflare.com',
];

function resolveAllowedHosts(): string[] | true {
  const raw = process.env.VITE_ALLOWED_HOSTS?.trim();
  if (raw === '*') {
    return true;
  }
  const extra = raw
    ? raw
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean)
    : [];
  return [...new Set([...DEFAULT_ALLOWED_HOSTS, ...extra])];
}

const allowedHosts = resolveAllowedHosts();

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    allowedHosts,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
  preview: {
    allowedHosts,
  },
});
