/** Cấu hình bản dựng tĩnh dùng chung cho máy chủ nguồn và Windows Portable. */
import { fileURLToPath } from 'node:url';
import filePath from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Tên khóa thuộc hợp đồng cấu hình Vite.
const outputDirectoryKey = 'outDir';
const emptyOutputDirectoryKey = 'emptyOutDir';
const cacheDirectoryKey = 'cacheDir';
const configDirectory = fileURLToPath(new URL('./', import.meta.url));

export default defineConfig({
  root: configDirectory,
  [cacheDirectoryKey]: filePath.resolve(configDirectory, '../../../node_modules/.vite'),
  plugins: [tailwindcss(), react()],
  base: '/',
  build: {
    [outputDirectoryKey]: 'dist',
    [emptyOutputDirectoryKey]: true,
    manifest: true,
    sourcemap: false,
  },
});
