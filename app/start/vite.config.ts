import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import tailwindcss from '@tailwindcss/vite';
import viteReact from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  server: {
    port: 3010,
    host: '127.0.0.1',
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src/web'),
      '@shared': resolve(import.meta.dirname, '../shared'),
      '@start': resolve(import.meta.dirname, 'src'),
      '@backend': resolve(import.meta.dirname, 'src/backend'),
    },
  },
  plugins: [
    tanstackStart(),
    tailwindcss(),
    viteReact(),
  ],
  build: {
    rollupOptions: {
      output: {
        // 与 admin 同一套分包口径。
        //
        // Vite 8 底层是 Rolldown，`manualChunks` 是 Rollup 的 API，Rolldown
        // 会静默忽略它；等价能力是 `output.codeSplitting.groups`。
        //
        // 分组必须用 `name` 函数，**不要用 `test` 函数** —— 实测同一条路径
        // 匹配写成 `test: (id) => id.includes('/node_modules/react/')` 时
        // react / react-dom 一条都没匹配上（入口 chunk 照旧压着 371 KB），
        // 换成 `name: (id) => ... ? 'vendor' : null` 才真的分出独立块。
        //
        // 匹配用包名精确路径，不要用 `id.includes("react")` 这种粗判：
        // react-hook-form 的路径里也带 "react"，粗判会把它塞进 vendor。
        codeSplitting: {
          groups: [
            {
              name: (id: string) =>
                id.includes('/node_modules/react-hook-form/') ||
                id.includes('/node_modules/@hookform/') ||
                id.includes('/node_modules/zod/')
                  ? 'form'
                  : null,
              priority: 30,
            },
            {
              name: (id: string) =>
                id.includes('/node_modules/@base-ui/') ||
                id.includes('/node_modules/lucide-react/') ||
                id.includes('/node_modules/clsx/') ||
                id.includes('/node_modules/tailwind-merge/') ||
                id.includes('/node_modules/class-variance-authority/')
                  ? 'ui'
                  : null,
              priority: 20,
            },
            {
              name: (id: string) =>
                id.includes('/node_modules/react/') ||
                id.includes('/node_modules/react-dom/') ||
                id.includes('/node_modules/scheduler/')
                  ? 'vendor'
                  : null,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
