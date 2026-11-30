import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), {
    name: 'versao-formulario-visitas',
    transformIndexHtml() {
      const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      return [{ tag: 'meta', attrs: { name: 'pelegrini-visitas-commit', content: commit } }];
    },
  }],
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  publicDir: false,
  build: {
    outDir: 'dist/visitas',
    assetsDir: 'assets/visitas',
    rollupOptions: { input: resolve(__dirname, 'visitas.html') },
  },
});
