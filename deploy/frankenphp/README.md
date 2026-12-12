# 反代容器（FrankenPHP + Caddy）

线上反代跑在一个 FrankenPHP 容器里（FrankenPHP = Caddy + PHP）。定义见同目录的
`docker-compose.yml`，那份文件是从线上容器 `docker inspect` 的结果逐字段抄下来的，
用于重建时照着来。

## 为什么要有这份文件

线上那个容器当初是用 `docker run` 直接起的，没有 compose 标签，容器名还是 docker
自动生成的随机名（`adoring_kirch` 这种）。想重建就只能靠 `docker inspect` 反查，
反查出来的一堆字段很容易抄漏 —— 2026-11-22 就因此多起了一个容器出来，那个多余的
容器没有 `/data` 挂载、没有网络，却每 6 小时对 Let's Encrypt / ZeroSSL 发起一次
注定失败的证书申请，持续了近 20 天（重试 101 次）。已于 2026-12-12 清理。

## 几个容易踩的点

**宿主机没有 `/etc/caddy` 目录。** 反代配置在宿主机上是 `/etc/frankenphp/Caddyfile`，
通过 bind 挂载进容器的 `/etc/caddy/Caddyfile`。容器启动参数写的是
`--config /etc/caddy/Caddyfile`，指的是**容器内**的路径，由挂载喂给它 ——
所以「宿主机没有 /etc/caddy，容器重启会找不到配置」是个误解，docker 每次启动容器
都会按宿主源路径重新挂载。2026-12-12 实测过：一次性容器用同样的镜像、同样的挂载、
同样的命令能正常起来；线上容器真重启一次也正常（10 秒内恢复，重启后 IP 防伪复测
仍然生效）。

**证书在 `/data` 里，不能丢。** `/opt/frankenphp-data/data` 挂到容器的 `/data`，
Let's Encrypt / ZeroSSL 的证书与 ACME 账号都在 `/data/caddy/`。换机器或重建时这个
目录要一起搬，否则所有域名都要重新申请证书。

**重建前先停旧的。** 反代用 host 网络，直接占宿主机的 80/443。老容器不停，
新容器会因为端口冲突起不来。

## 改配置怎么改

改宿主机那份 `/etc/frankenphp/Caddyfile`，然后热加载，不用重启容器：

```bash
curl -X POST --data-binary @/etc/frankenphp/Caddyfile \
  -H "Content-Type: text/caddyfile" \
  http://127.0.0.1:2019/load
```

admin API 只监听 `127.0.0.1:2019`（Caddyfile 里的 `admin localhost:2019`）。
`POST /load` 会先校验配置，配置有问题就返回错误且不生效。

改完记得回源验证（CDN/浏览器缓存会骗人）：

```bash
curl -sS -H 'Host: <你的域名>' http://127.0.0.1:9260/ | head -c 200
```

## 请求头：必须覆盖，不能透传

站点把客户端 IP 取自 `X-Real-IP` / `X-Forwarded-For` 等头。反代如果**透传**
访客自带的这些头，IP 就成了访客说了算 —— 登录爆破限流、评论垃圾阈值、IP 封禁
会全部形同虚设（2026-12-12 实测：伪造一个头就能让访问日志记下伪造的 IP）。

正确的做法是：先把访客自带的伪造头摘掉，再用反代看到的真实对端 IP 盖回去。
Caddy 的写法见 `deploy/caddy/Caddyfile`：

```caddyfile
header_up -EO-Client-IP
header_up -True-Client-IP
header_up -CF-Connecting-IP
header_up X-Real-IP {remote_host}
header_up X-Forwarded-For {remote_host}
```

⚠ Caddy 启动时会为 `X-Forwarded-For` / `X-Forwarded-Host` / `X-Forwarded-Proto`
打一条 `Unnecessary header_up ...` 的警告。**这三条不要删** —— 删了会把
「覆盖」变回「透传」，漏洞就回来了。警告只是说 Caddy 默认会带上这些头，
不等于它会用真实值覆盖访客带来的值。
