# 反向代理配置

Utterlog 默认绑定 `127.0.0.1:9260`。按部署环境选择 [1Panel](1panel.md)、[Nginx](nginx.conf.example) 或 [Caddy](Caddyfile.example) 配置。

## 单端口架构

Bun app 是唯一入口：

- `/admin/*`：管理后台入口和静态资源
- `/api/*`：TanStack Start Server Routes
- `/assets/*`：TanStack Start 客户端 chunk
- `/uploads/*`：用户上传文件
- `/themes/*`：内置及用户主题资源
- 其他地址：TanStack Start SSR

反向代理只需转发到 `127.0.0.1:9260`，不需要单独代理前端或 API 进程。

## 请求头

站点把客户端 IP 取自 `X-Real-IP` / `X-Forwarded-For` 等头。反代**必须覆盖**它们，
不能只是透传 —— 透传的话访客自带一个头就能把 IP 写成任意值，登录爆破限流、
评论垃圾阈值、IP 封禁、属地统计会全部失效（2026-12-12 实测复现）。

正确做法：先把访客自带的伪造头摘掉，再用反代看到的真实对端 IP 盖回去。
Caddy 的完整写法见 `caddy/Caddyfile`（含必须保留的几行，别被 Caddy 的
`Unnecessary header_up` 警告误导删掉），容器层面的说明见 `frankenphp/README.md`。

AI 流式输出还需要关闭代理缓冲并提高读取超时。

## 缓存

`/assets/*` 与 `/admin/assets/*` 是带 hash 的构建资源，可以配置：

```text
Cache-Control: public, max-age=31536000, immutable
```

`/themes/*` 通过主题版本参数更新，不要在反向代理层永久固定无版本 URL。
