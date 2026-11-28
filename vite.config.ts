import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      {
        name: 'copy-vanilla-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }
          // Copy classic vanilla JS file so <script src="./script.js" defer> resolves in dist/
          const scriptSrc = path.resolve(__dirname, 'script.js');
          const scriptDest = path.resolve(distDir, 'script.js');
          if (fs.existsSync(scriptSrc)) {
            fs.copyFileSync(scriptSrc, scriptDest);
          }
          const styleSrc = path.resolve(__dirname, 'style.css');
          const styleDest = path.resolve(distDir, 'style.css');
          if (fs.existsSync(styleSrc) && !fs.existsSync(styleDest)) {
            fs.copyFileSync(styleSrc, styleDest);
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
