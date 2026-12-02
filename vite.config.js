import { defineConfig } from 'vite';

// Relative asset paths allow the same build to work on GitHub Pages
// project URLs as well as on a root-domain static host.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false
  }
});
