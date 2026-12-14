import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { compression } from 'vite-plugin-compression2';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const appVersion = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'),
).version as string;

// Admin runs as a TanStack Start app in SPA mode: no SSR (it is auth-gated
// and noindex), the plugin prerenders a static shell that the Bun gateway
// serves for every /admin/* path, then the client router hydrates.
export default defineConfig({
  base: '/admin/',
  plugins: [
    tanstackStart({
      spa: {
        enabled: true,
        maskPath: '/admin',
        prerender: {
          enabled: true,
          outputPath: '/index.html',
        },
      },
    }),
    viteReact(),
    tailwindcss(),
    compression({
      algorithm: 'gzip',
      exclude: [/\.(br|gz|zst)$/, /\.png$/, /\.jpg$/, /\.webp$/],
      threshold: 1024,
      deleteOriginalAssets: false,
    }),
    compression({
      algorithm: 'brotliCompress',
      exclude: [/\.(br|gz|zst)$/, /\.png$/, /\.jpg$/, /\.webp$/],
      threshold: 1024,
      deleteOriginalAssets: false,
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  define: {
    __UTTERLOG_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    rollupOptions: {
      output: {
        // Vite 8 底层是 Rolldown。`manualChunks` 是 Rollup 的 API，Rolldown
        // 不认它 —— 写在这里会被静默忽略，vendor 分组从来没生效过。
        // Rolldown 的等价能力是 `output.codeSplitting.groups`。
        codeSplitting: {
          // 分组用 `name` 函数，**不要用 `test` 函数**。
          //
          // 实测（Vite 8.4.0 + Rolldown 1.3.4）：同样一条路径匹配，
          // 写成 `test: (id) => id.includes('/node_modules/react/')` 时
          // react / react-dom 一条都没匹配上 —— 入口 chunk 照旧压着 371 KB；
          // 改成 `name: (id) => ... ? 'vendor' : null` 才真的分出独立块。
          // `test` 形式对 ui / form 两组有效、对 vendor 无效，行为不统一，
          // 踩过一次就不要再用。
          //
          // 另一个坑：`name` 函数返回 null 表示「不属于这一组」，Rolldown
          // 会继续看下一组，所以几组可以各写各的，不用互相排除。
          //
          // 匹配用包名精确路径，不要用 `id.includes("react")` 这种粗判：
          // react-hook-form 的路径里也带 "react"，粗判会把它塞进 vendor，
          // 而它其实是表单自己的依赖（与 zod、@hookform/resolvers 同组）。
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
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.UTTERLOG_API_DEV_TARGET || 'http://localhost:9260',
        changeOrigin: true,
      },
      '/uploads': {
        target: process.env.UTTERLOG_API_DEV_TARGET || 'http://localhost:9260',
        changeOrigin: true,
      },
    },
  },
});
