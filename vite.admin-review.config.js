import { defineConfig, mergeConfig } from 'vite';
import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import compatibilityPaths from './admin-review-compat/paths.json';
import baseConfig from './vite.config.js';

const root = fileURLToPath(new URL('./', import.meta.url));
const compatibility = new Set(compatibilityPaths);

export default mergeConfig(baseConfig, defineConfig({
  plugins: [{
    name: 'admin-review-compatibility-sources',
    enforce: 'pre',
    async load(id) {
      // Preserve import locations for the reviewed variants in this build.
      // The standard website and private rehearsal build load the main sources.
      const sourcePath = relative(root, id).split(sep).join('/');
      if (!compatibility.has(sourcePath)) return null;
      const archivedSource = new URL('./admin-review-compat/' + sourcePath, import.meta.url);
      this.addWatchFile(fileURLToPath(archivedSource));
      return readFile(archivedSource, 'utf8');
    },
  }],
  publicDir: false,
  build: {
    outDir: 'dist-admin-review',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: fileURLToPath(new URL('./admin-review.html', import.meta.url)) },
  },
}));
