# 更新日志

本文件记录 Utterlog 的版本变更。版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

发布说明统一使用中文分类，每个版本固定保留四个段落：`新增`、`优化`、`修复`、`移除`。
发布产物由 GitHub Actions 的 Bun workflow 校验和生成，不在更新日志中罗列构建文件。

## 未发布

- **友链列表新增彩色符号标签，后台添加/编辑友链可勾选标签**：参照站长提供的「碎言」友链样式，设计 5 个彩色标签（`♀ 女性` 粉 / `<> 技术` 蓝 / `☕ 生活` 绿 / `🧠 思想` 紫 / `👍 推荐` 黄），前台在友链名称后以彩色图标展示，顶部标签图例可点击按标签筛选，再次点击取消；同时支持在后台自定义标签名。`ul_links` 新增 `tags varchar(200)` 列（启动迁移 + 全新安装 schema.sql 同步），后台友链列表的「添加友链 / 编辑友链」弹窗增加预设标签多选与自定义标签输入，列表在站点名称下显示已选标签，搜索也覆盖标签；AI Agent 的 `add_link` / `update_link` / `list_links` 一并支持 `tags`。三套友链视图（山映 / Nebula / Legacy）共用 `app/shared/link-tags.ts` 与 `LinkTagBadge.tsx`，浅/深色各配一套对比度安全的配色；山映主题版本升 1.3.87。新增 `link-tags.test.tsx` 6 条回归测试，全套 729 测试 + 109 守卫 + `bun run verify` 全绿。

- **修复后台登录后文章页回复评论提示「验证码错误或过期」**：前台站点与后台 SPA 刻意不共用 localStorage 令牌（后台 refresh token 30 天有效，不能暴露给公开站点脚本），导致站长在 `/admin` 登录后，文章页的 `CommentForm` 仍把自己当匿名访客、要求点 PoW 验证码；没点就直接提交，服务端返回 `400 CAPTCHA_INVALID`。现登录 / 2FA 校验 / 通行密钥登录 / 刷新令牌时由服务端额外签发一枚 HttpOnly、2 小时有效的 `type=public_admin` Cookie（`utterlog_public_admin`，独立 audience，前台 JS 读不到、不能当 Bearer 调后台 API，登出或改密码时随 `token_version +1` 一并失效）；`POST /api/v1/comments` 用它识别管理员身份、免验证码直接上墙，新增 `GET /api/v1/auth/public-session` 供前台评论表单显示管理员身份并隐藏验证码；登出与改密码同时清除该 Cookie。新增 `public-admin-cookie.test.ts` 11 条回归测试。

- **说说评论也接上验证码与评论黑名单**：此前 `createMomentComment` 既不要验证码也不查 `comment_blacklist`，站长在后台加的黑名单只挡文章评论，说说这边照收，而且 `ul_moment_comments` 连来源 IP 都不记 —— 被拦了也查不出是谁发的，等于反垃圾留了个口子。现把 `isBlacklisted()` / `siteHostOf()` 从 `public-comments.ts` 抽到新的 `services/comment-blacklist.ts`，文章评论与说说评论共用同一份名单；访客投稿先过 `verifyCommentCaptcha()`（不过回 `400 CAPTCHA_INVALID` 且不落库），再过黑名单，命中落 `status='spam'`；博主本人（服务端验过的管理员）两条都跳过并照旧直发。`ul_moment_comments` 新增 `author_ip` 列并写入，路由把 `requestIp(request)` 传进服务层。前台说说评论弹窗接入与文章评论同一套 `CommentCaptcha`，提交带上 `captcha_challenge` / `captcha_nonce` / `captcha_id` / `captcha_code`，失败或重新打开弹窗时换一个全新的验证码（旧 challenge 已被服务端消费）。新增 `moment-comment-guard.test.ts` 10 条回归测试。

- **新增「开启审核时新访客一律待审核」开关（`comment_moderation_strict`）**：开启 `comment_moderation` 且打开此开关后，所有新访客公开投稿一律进 `pending`，不再因 AI 判通过或 Utterlog Passport 自动放行；老访客（历史有通过评论，受「信任历史访客」开关控制）与站长本人照旧直发。验证码、黑名单、模板查重、关键词与频率检查照旧先跑，命中仍直接 `spam`。后台「设置 → 评论」提供对应开关。

- **堵住 Utterlog Passport 绕过人工审核与反垃圾的入口**：全量审计评论状态写入链路发现，`createPublicComment` 原先在验证码、黑名单、模板查重、频率与 AI 审核之前就用 `X-Utterlog-Passport` 请求头直接把评论设为 `approved` —— 前端 `passport.js` 从公开身份服务 `id.utterlog.com` 取 token 并随评论请求发送，机器人只要持任意有效通行证即可跳过全部拦截与人工审核，且通行证邮箱与投稿邮箱无需一致。现把通行证校验移到验证码与 `isSpamComment()` 之后，与「信任历史访客」共用 `comment_trust_returning` 开关，要求通行证邮箱与投稿邮箱一致，且开启人工审核时带外链的新身份仍需人工确认。其余状态写入口（后台 CRUD/批量、邮件 HMAC 一键审核、微信白名单、Telegram 回调、AI Agent、WXR 导入、说说评论）鉴权均已核对完整。

- **修复伪装型 SEO 引流评论「一条也拦不住」**：站长反馈垃圾评论仍全部上墙。排查生产库确认近 7 天 126 条 approved、0 条 pending / spam，所有垃圾（#3043 Leo、#3046 Alex Wang、#3071 Facebook Bold Text Generator）都经 DeepSeek 判 `passed=true`（0.97）后直接发布，最终靠站长手动移入 trash；`ai_logs` 里历史上从未出现过一条 `passed: false`。根因有三层：① AI 审核只拿正文 `content` 调用，看不到作者名、邮箱、网址与文章标题，提示词也没覆盖 SEO 引流/伪原创洗稿，于是把「精装书都是给不看书的人准备的」这类拼接文章原句的推广稿当成正常感想；② `aiAudit.passed` 无条件绕过 `comment_moderation=true`，人工审核形同虚设；③ 黑名单只能逐条追着换域名/换身份的机器人补。现改为：审核提示词补入 SEO 引流判定规则并把作者名/邮箱/网址/文章标题一并送审；新增 90 天内长评论字符 4-gram 查重（阈值实测基于线上 85 条样本，两条模板垃圾 0.16、正常评论最高 0.099），命中直接 spam 并短路 AI；开启人工审核时，带外链的新访客即使 AI 判通过也先留 pending（老访客邮箱信任与无外链评论照旧自动放行）。生产 `comment_blacklist` 同步补录 xpaiming.com / support@xpaiming.com / boldify.io / sabrothers.com / 104.28.195.188 / 104.29.193.195。

- **微信「测试连接」报错显示真实原因：iLink 会话上下文过期不再误报为网关/网络问题**：站长反馈「网关未返回成功，请检查网关地址与网络」，但能发说说、不能检查审核评论。排查发现网关（127.0.0.1:9527）进程、登录状态与长轮询均正常，失败发生在网关把消息发给腾讯 iLink 时返回 `ret=-2 prepare failed`——iLink 回复必须携带会话的 `context_token`，而它自 12-25 02:02（最后一条入站微信消息）之后未再刷新，约 24 小时后过期，因此 12-27 00:19 日报起所有出站（通知、回复、测试连接、审核评论列表）全部失败；说说入库不依赖出站所以仍能发布。现在后台「测试连接 / 测试发图」走严格发送，把 iLink 原始错误带回，并把 `prepare failed` 翻译成「微信会话上下文已过期：请在微信里给机器人发任意一条消息，再回来重试」；网关 `/send/text`、`/send/image` 失败时也补打日志，便于以后查。

- **评论黑名单支持按网站域名拦截，并封禁垃圾评论者 Leo**：站长举报评论者 Leo（`leohua100000@gmail.com` / `69.195.161.127` / 网站 `https://mcthumb.com/`，评论 id 3043 已为 trash），要求四项一并加入评论黑名单。原先 `comment_blacklist` 选项与 `isBlacklisted()` 只核对 IP、邮箱、`@邮箱域名` 与作者名关键词，**不读评论者填写的网址**，`mcthumb.com` 这类条目不会命中。现 `isBlacklisted()` 增加 `url` 参数，`isSpamComment()` 把 `authorUrl` 传进来，并对不含 `@`、非 IP 的域名样式条目按主机名整段匹配（去 `www.`，`mcthumb.com` 匹配自身与子域，不误伤 `notmcthumb.com` 或 `mcthumb.com.evil.test`）；生产库 `ul_options.comment_blacklist` 写入 `Leo` / `mcthumb.com` / `69.195.161.127` / `leohua100000@gmail.com` 四行。`ai-comment-audit.test.ts` 增 2 条回归测试（域名命中与相似域名不误伤、Leo 四项任一命中），全套 682 测试 + 109 守卫 + `bun run verify` 全绿。

- **足迹页地图也不再是白底**：站长反馈顶端透明后地图那一块仍是一整张白纸。CDP 实测 `.footprint-map` / `.footprint-map-layer` 本身透明，白底来自高德 `AMap.Map` 注入容器的 `#f1f1f1` + 网格占位图，以及瓦片自身的米白陆地；只把容器背景改透明（对照实验）地图仍是米白。现于 ShanYing 浅色模式下把 `.footprint-map-layer` 设为 `mix-blend-mode: multiply`，白/米白与网格纸相乘后透出纸色，而国界、海洋、定位点照常保留；高德容器占位背景一并置透明，暗色模式（`data-shanying-mode=dark` 或系统深色）不混合以免地图发黑，Azure 不受影响。山映主题版本升 1.3.86 并同步 public 样式及 .br/.gz；静态守卫增 1 条，全套 680 测试 + 109 守卫 + `bun run verify` 全绿。

- **足迹页顶端区域改为透明背景**：站长截图指出「足迹」标题栏那一块仍是白底。CDP 实测 `.footprint-search` 与 `.blog-page-title` 本就透明，白色来自 `globals.css` / `_base` 基线给 `.footprint-page` 铺的 `--color-bg-card`（山映下纯白），把 `.sy-main` 的网格纸背景整块盖住，顶端因此像一张白卡片、与归档 / 说说 / 订阅的 bar 型标题栏不一致。现只在 ShanYing 主题下把 `.footprint-page` 背景设为 `transparent`，网格纸透出来；地图与时间线卡片自带底色不受影响，Azure 仍走自己的白底卡片。山映主题版本升 1.3.85 并同步 public 样式及 .br/.gz；`web-guards.lint.test.ts` 增 1 条静态守卫钉住这条覆盖规则，全套 680 测试 + 108 守卫 + `bun run verify` 全绿。

- **足迹页顶端与其它页面统一**：标题栏右侧原本只有 `globals.css` 基线里那套 420px 方角、浅灰底、蓝色实心按钮的 `.footprint-search`，与 ShanYing 全站「bar 型页标题栏（accent 图标 + 品牌字 + 底部细线，右侧轻量统计/操作）」不是一套语言。现给 `<PageTitle>` 补 `meta`（「N 个足迹」，与说说 / 归档 / 订阅一致），并在 ShanYing 主题下按站内 `.sy-search-form` / `.sy-tag-search` 的规格重绘搜索框：圆角胶囊、`--sy-line` 细线、透明背景、accent 图标与文字按钮、聚焦光环；窄屏自适应，深色模式跟随主题变量。Azure 仍走自己的基线样式不受影响。山映主题版本升 1.3.84（初版 1.3.83 的 `--sy-soft` 浅灰底按站长要求改为透明）并重新同步 public 样式与预压缩变体；`footprint-locate.test.tsx` 增加顶端结构断言，全套 680 测试 + 107 守卫 + `bun run verify` 全绿。

- **修复高德地图只显示坐标点、不显示底图瓦片**：站长反馈足迹页高德分支只有蓝色定位圆点、地图区域全灰。无头浏览器实测瓦片 `webrd0*.is.autonavi.com/appmaptile` 全部 200 且返回正常 256×256 PNG，但 `.amap-layers` 下只有 `.amap-markers`、没有任何瓦片图层；捕获到 `EvalError`（`https://webapi.amap.com/maps`）与 `N.Module.DomRender is not a constructor` —— 高德 JS API 2.0 的 DomRender 渲染器用 `eval` 动态构造，被 `script-src` 拦下后底图引擎没起来，Marker 是普通 DOM 所以照常显示。由于 `'unsafe-eval'` 是全站级关键字，不做全局放开：新增 `cspForPathname()`，只在 `/footprints`、`/admin` 及其子路径的 HTML 响应上给 `script-src` 追加 `'unsafe-eval'`，其余页面保持严格策略，并锁定 `script-src-attr 'none'` 等指令不受影响。新增回归测试；全套 680 测试 + 107 守卫全绿。

- **修复统计跑批每轮失败：国家维度的 `date` 列被当成字符串**：服务每次启动 5 分钟后 `[analytics-rollup] error` 稳定报 `PostgresError: time zone "gmt+0800" not recognized`（或 `invalid input syntax for type date: "Sun Dec 13 2026 ... GMT+0000"`）。根因是 `countryAggregateSql()` 里 `((to_timestamp(created_at) at time zone $3))::date as date` 返回 PG 的 `date` 类型，postgres.js 会解析成 JS `Date` 对象，而应用层直接 `String(row.date)` 塞回 `unnest($1::text[], …)` 的 `f.date::date`，于是整轮跑批抛错、游标不推进，后台统计长期停在旧数据上。现改为 SQL 侧 `to_char(..., 'YYYY-MM-DD')` 输出文本，并新增 `normalizeRollupDate()` 在应用层把 `Date` / 非法值统一规范或剔除；新增 3 条回归测试。同时按线上 CSP 违规上报补上 `script-src 'wasm-unsafe-eval'`（mapbox-gl 的 blob worker 编译 WASM 需要，比 `'unsafe-eval'` 严格，不放开 eval），并加测试锁定。另在生产 Caddy 的 `ficor.net` 反代块加 `lb_try_duration 5s` / `lb_try_interval 250ms`：单实例 `systemctl restart` 的 1–2 秒窗口原本会让撞上的请求直接 502（访客看到「网站打不开」），现在 Caddy 会重试到后端恢复；`frankenphp validate|reload` 生效，重启期间 40 次探测全部 200、0 条 502。全套 679 测试 + 107 守卫 + `bun run verify` 全绿。

- **恢复 Mapbox 并与高德并存，并行竞速自动选加载最快者**：站长确认 Mapbox Token 已恢复可用，要求两套地图共存。前台 `FootprintMap.tsx` 与后台 `VisitorMap.tsx` 均改为双容器并行初始化：Mapbox GL JS 3.35.2（WGS-84，足迹国家高亮/聚合标记与弹窗、访客气泡与在线绿点）与高德 JS API 2.0（GCJ-02，沿用现有展示）各自独立加载，新增 `lib/map-race.ts` 的 `firstReadyMap` 负责「谁先 `load`/`complete` 用谁」——某个 provider 401/网络失败不拖垮另一个，胜出后慢实例 ready 即销毁、超时销毁所有已创建实例，避免双层地图和后台瓦片请求；胜出方写入 `data-map-provider`，Mapbox 时显示归属徽标。CSP 同时放行 Mapbox 与高德域名，`mapbox_access_token` / `footprint_mapbox_token` / `mapbox_api_url` 重新纳入公开选项白名单与主题上下文字段；后台第三方服务与足迹页提示文案更新为双源说明。蔚蓝主题版本升 2.1.8 并重建 public 样式；新增 `map-race.test.ts` 4 条竞速回归测试，全套 676 测试 + 107 守卫 + `bun run verify` 全绿。

- **足迹页连线改为指向地图定位点，不再连到其他文章**：原来悬停任意卡片会按国家/城市/地点键把箭头连向所有「同地点」文章卡片（本站全部足迹都在中国，一悬停就射出一整片指向其他封面的虚线）。现在 `FootprintTimeline` 不再绘制卡片间连线，只把当前悬停项上报给 `FootprintsClient`；`FootprintMap` 同步高亮该足迹对应的高德定位点并回报其容器像素坐标，外层 SVG 从卡片的「定位」标签画一条虚线箭头，尖端抵住地图上的定位圆点，随地图平移/缩放、窗口滚动与尺寸变化实时重算。新增卡片定位图标与地图激活态光环，蔚蓝主题版本升 2.1.7。

- **后台访客来源地图迁移到高德地图，前端彻底移除 Mapbox**：统计页 `VisitorMap.tsx` 原用 `mapbox-gl` 与已失效的 Mapbox Token（401），现改为与前台足迹页共用 `amap_js_api_key` / `amap_js_security_code` 的高德 JS API 2.0；访问日志点位按 WGS-84 → GCJ-02 校正并做 11 km 网格聚合，按访问量渲染渐变气泡与点击信息窗，保留在线用户绿点、ResizeObserver 自适应与未配置 Key 时的申请引导。后台「设置 → 第三方服务」的高德区块说明更新为足迹页 / 访客地图共用，足迹页提示文案同步校正；移除前后台 `mapbox-gl` 依赖及 CSP 中过期的 Mapbox 域名（服务端逆地理编码兜底仍保留），新增前后台坐标转换一致性回归测试。

- **足迹页地图从 Mapbox 迁移为合规的高德地图 JS API 2.0**：原 Mapbox Token 已失效（Styles API 返回 401 Invalid Token）导致足迹页地图空白，且 Mapbox 不符合国内地图合规要求。`FootprintMap.tsx` 改用高德 JS API 2.0（loader.js + 安全密钥），坐标统一经 `wgs84ToGcj02` 转换以消除数百米偏移，保留原有点位聚合、信息窗卡片与主题样式；CSP 放行 `webapi.amap.com` / `restapi.amap.com` / `*.is.autonavi.com`。后台「设置 → 第三方服务」新增 `amap_js_api_key` 与 `amap_js_security_code`（由站长自行到高德开放平台申请 Web 端 Key 并绑定域名白名单，代码内不内置任何 Key；未配置时显示申请引导）。新增坐标转换与 CSP / 公开选项白名单回归测试。

- **重梳建站天数计算：兑现后台「建站时间」配置，改按站点时区自然日计天**：后台「设置 → 常规 → 建站时间」`site_since`（本站已填 `2008-10-07`）此前没有任何代码读取，`archiveStatsPayload()` 的 `days` 只取最早已发布文章的 Unix 秒（本站 `2015-12-14 17:52 UTC`）做 `Math.ceil((now - firstAt) / 86400) + 1`，既忽略了站长配置，又混用 UTC 瞬时与站点自然日，还会在首篇文章发布当天从 1 跳到 2。新增 `services/site-age.ts` 统一口径：优先取合法的 `site_since`（`YYYY-MM-DD`），留空或非法再退回最早已发布文章在站点时区下的自然日，按自然日含首尾计天（建站当天 = 1 天），起点晚于今天返回 0；后台概览、关于页、归档页及各主题的「建站天数」和 `/api/v1/archive/stats` 共用此结果，本站由 4,029 天更正为 6,654 天（2026-12-25）。新增 7 条纯函数回归测试，覆盖时区跨日、闰年、夏令时、非法与未来日期。

- **评论新增黑名单拦截，封禁「biotage过柱机」垃圾评论者**：站长反馈的垃圾评论用正常感想做正文、把 SEO 关键词塞在作者名里（`biotage过柱机` / `kelala@htomail.com` / `180.165.52.240`，历史还用过 `139.227.254.106`；生产库 id 3009、2845 两条已是 `trash`）。此前站点只有硬编码关键词 / 临时邮箱 / 频率反垃圾，没有按 IP、邮箱、作者名封禁的能力。现在 `services/public-comments.ts` 新增 `isBlacklisted`，内置上述四项，命中即 `spam` 且在 `isSpamComment` 最前面短路（AI 审核、老访客邮箱信任、频率查询均不再执行）；另支持 `comment_blacklist` 选项每行追加一条（IP、邮箱、`@域名` 或作者名关键词），日后封禁新来源无需改代码发版。新增 5 条回归测试，含大小写变体与正常访客不误杀。

- **消除 CI 日志的 DEP0169 / DEP0040 弃用警告**：`ci.yml` 里的 `actions/cache@v4` 在 `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24=true` 下由 Node 24 执行，其打包后的 `dist/restore/index.js` 仍含 `url.parse()` 与 `require("punycode")`；Node 24 起 DEP0169 属「应用（非 node_modules）弃用」，打包单文件不再位于 node_modules 路径下，因此每次缓存还原都会打印 `[DEP0169] url.parse()` 与 `[DEP0040] punycode`。升级到 `actions/cache@v6`（v6.1.0 的打包产物已移除 `url` / `punycode` 引用，输入参数完全兼容，原有缓存 key 可直接命中），CI run 51470916687 全部步骤通过、日志 0 条 `DeprecationWarning`。

- **自动依赖更新改用 Bun 更新器，并补齐备份恢复测试的顺序断言**：核查最近一个月 12 封 `[Ficorcc/utterlog] Run failed: CI` 邮件后确认全部已有修复，但发现 `.github/dependabot.yml` 配的是 `package-ecosystem: npm` —— 本项目实际由 Bun 管理、唯一锁文件是文本 `bun.lock`，npm 更新器不会更新 `bun.lock`，所以 12-16 的 node-semver 与 12-23 的 parse5 高危通告都没有自动生成 PR，只能等 CI 的 `bun audit` 红灯。现改为 GitHub 原生支持的 `package-ecosystem: bun`（>=1.1.39，文本 bun.lock），安全与版本更新 PR 照常走 CI；同时给 `backup-restore.integration.test.ts` 的 `readdir(content)` 补 `.sort()`，消除同类目录项顺序隐患。

- **修复 CI 红灯：依赖高危漏洞与备份恢复测试的顺序敏感断言**：12-23 起 `CI - main`（1e6fd91 / 85ad278 / 396abbf）连续失败，唯一失败步骤是 `bun audit` 报 `parse5@7.3.0` 高危漏洞 GHSA-wp8c-jm64-5g84（`>=7.0.0 <8.1.1`，低代理对错误配对导致拒绝服务），依赖链为 `utterlog-admin > rehype-raw > hast-util-raw > parse5` 与 `utterlog-start > rehype-prism-plus > rehype-parse > hast-util-from-html > parse5`；与代码改动无关，是新通告使旧锁文件失效。上游已在原主版本内发布兼容修复（`hast-util-raw@9.2.2` 依赖 `parse5 ^8.1.0`、`hast-util-from-html@2.1.0` 依赖 `parse5 ^8.0.0`），用 `bun update` 把这四个包（含 `parse5@8.1.1`、`entities@9.0.0`）升级到位，`bun.lock` 仅 4 行变更、无需 overrides 或改 `package.json`。随后 `bun audit` 绿了，但 CI 暴露出 `backup-restore.integration.test.ts` 里 `readdir(uploads)` 的断言依赖目录项返回顺序（CI runner 上不稳定），补 `.sort()` 后 GitHub Actions 全部 14 步通过（run 51453496216）。

- **修复评论审核机制：空提示词、老访客邮箱信任与 AI/人工审核协同**：此前生产库 `ai_comment_audit_prompt` / `ai_comment_reply_prompt` 存的是空串，而 `optionValue(key, fallback)` 只在行不存在时回退，于是发给 DeepSeek 的 user content 为空（日志 `prompt_tokens` 恒为 4、模型答非所问、自 7 月启用以来 92 条审核全部「未判定」→ 所有评论转 pending）；同时「信任历史访客」只认「邮箱 + 同 IP」或「邮箱 + 同浏览器 visitor_id」，读者换网络又换浏览器就失效，且审核通过的记录本身不沉淀为信任。①`backend/ai/comments.ts` 新增 `resolvedCommentPrompt`，审核与 AI 回复两处对空串/纯空白回退内置模板，兑现后台「清空即恢复默认」的约定；②`backend/services/public-comments.ts` 的 `returningVisitorApproved` 增加第三条邮箱信任路径（邮箱历史 approved 达 `comment_trust_approved_min` 条即放行，默认 1、设 0 关闭），三条路径统一 `lower(author_email)` 命中 `idx_comments_author_email`，关键词/频率反垃圾仍在免审之前执行；③AI 明确判通过时即使 `comment_moderation=true` 也自动上墙，未判定或判不通过（`fail_action=pending`）仍留待人工。新增 7 条回归测试，全套 653 通过 / 0 失败、静态守卫 107 通过。生产实测：部署后真实评论审核 SUCCESS，`prompt_tokens` 4 → 229，返回标准 `{"passed":true,"confidence":0.99,...}`。

- **按 PageSpeed Insights 桌面端报告修复三项无障碍失败**：桌面端报告（Lighthouse 13.9.0，性能 97 / 无障碍 93 / agentic-browsing 67）的性能类建议已由上一轮移动端优化覆盖，剩下的全是桌面端视口下暴露的无障碍问题。①`aria-hidden-focus`（同时拖累 `agent-accessibility-tree`）——山映首页列表视图右侧的 `<aside class="sy-hub-preview" aria-hidden="true">` 里嵌着可聚焦的 `<PostLink>`，屏幕阅读器与 AI agent 的可访问性树判定违规；给预览链接加 `tabIndex={-1}`（同一篇文章在左侧列表已有键盘可达入口，鼠标点击仍正常跳转），保持预览不重复进入 Tab 序的原设计。②`target-size`——导航「展开关于子菜单」箭头按钮实测只有 16×34 像素，小于 24×24 的最小触控目标；给 `.sy-submenu-toggle` 补 `min-width: 24px; min-height: 24px; justify-content: center`，紧邻主链接时 `padding-inline` 从 4px 调到 6px（山映主题版本升 1.3.82）。本地同版本 Lighthouse 桌面端复评：无障碍 **93 → 100**、agentic-browsing **67 → 100**、性能仍 **98**（FCP 0.6 s / LCP 0.7 s / SI 1.4 s / TBT 0 / CLS 0），桌面截图外观无变化。

- **按 PageSpeed Insights 移动端报告逐条优化，性能 84 → 98**：报告（Lighthouse 13.9.0，Moto G Power / Slow 4G）显示首屏 3,361 KiB 中字体占 2,447 KiB（73%）、6 个样式表阻塞 FCP 2,250 ms。落地后本地同版本 Lighthouse 复评：性能 **84 → 98**、FCP **2.9 s → 1.5 s**、LCP **3.6 s → 1.7 s**、总传输 **3,361 → 1,364 KiB（-59%）**，无障碍 / 最佳实践 / SEO 仍全 100，TBT 0 / CLS 0，控制台 0 错误。具体做法：①**霞鹜文楷子集化**——原 `static.bluecdn.com/fonts/lxgw-wenkai.css` 90 条 @font-face 中首页 8 个标题字命中 6 个分片共 2,068,647 字节，改为按本站 71 篇文章标题/摘要/分类/标签提取的 1,640 字单文件子集（424,120 字节、-80%，0 缺字），挂到 `img.ficor.net/fonts/lxgw-wenkai-subset/`，山映主题样式表首行 `@import` 换成本地 `@font-face`，主题版本升 1.3.81；②**消除关键渲染路径上的 2,230 ms 阻塞**——FontAwesome 子集样式表（36 KB / br 7.5 KB，图标 `font-display:block` 不能异步）内联进 `<head>` 并把相对字体 URL 绝对化；Noto Sans SC 与阿里妈妈方圆体两份 `font-display:swap` 中文字体样式表改成 `media="print"` + head 内联脚本在 load 后切回 `all`（不用 `onload=` 属性，避免被 CSP `script-src-attr 'none'` 拦下）；③**移动端 LCP 图补 720w 档**——7 个场景各生成 720×360 的 AVIF/WebP 变体并接入 `<picture>` srcset，day 场景下 LCP 图 90,890 → 34,575 字节（-62%），同时给分类标签图补 `width`/`height`；④**缓存头统一**——反代与应用层不再重复下发两条冲突的 Cache-Control（此前图片 TTL 被压成 1 天），主题图片统一 7 天 + 1 天 SWR，带 `?v=` 的内容寻址样式表 1 年 immutable；图床 CSS 缓存从 1 天提到 7 天并给 `/libs/*.css` 补上缓存头，去掉已无资源引用的 `static.bluecdn.com` preconnect；⑤**两张运行时大图原地重编码**——首页预览封面 1920×1080 / 262,301 → 720×405 / 44,845 字节，站长头像 1600×1541 / 60,224 → 240×231 / 4,392 字节（原图备份在服务器 `/tmp/*.bak-20261223`）。剩余建议中，`unused-css` 的 122 KiB 主要是 Lighthouse 把异步 @font-face 规则计为未使用（字体文件实际已按需下载），`render-blocking` 剩 280 ms 来自必须同步的主题与框架 CSS，进一步压缩收益有限且风险高，不再改动。

- **全站有了 CSP 响应头**：此前整个站点一条 `Content-Security-Policy` 都没有 —— 反代层只配了 HSTS / X-Frame-Options / nosniff / Referrer-Policy，CSP 一直是空的。现在在**应用层**给每条 HTML 响应加上：新建 `src/server/csp.ts` 统一生成策略文本，`Bun.serve` 的 fetch 最外层对最终响应补头 —— 不动反代配置（避免跟另一套实例的运维撞车，也避免「仓库改了线上没改」的漂移）。策略内容：`default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'`；`script-src 'self' 'unsafe-inline'` 加一串明确列出的外部域名（litezoom / jieqi / twitter / jsdelivr / googletagmanager / unpkg / 自建统计）；`script-src-attr 'none'` 独立生效，堵掉 HTML 内联事件属性；`style-src / img-src / font-src / connect-src / media-src / worker-src / frame-src / manifest-src` 各自按站点实际用到的外链放行。**为什么不用 nonce**：TanStack Start 服务端没有 nonce 的写入口（`router.options.ssr.nonce` 只在客户端读 `<meta property="csp-nonce">`，服务端无处写这个 meta），框架自己生成的三段内联脚本（滚动恢复 / 流式注水 / 边界脚本）硬套 nonce 等于白屏；改用「不用 nonce、但把来源域名列死 + 禁止内联事件属性」的组合。另外留了 `UTTERLOG_CSP_MODE` 开关（enforce / report / off，默认 enforce），线上要回退随时改环境变量；每条 HTML 响应另带探针头 `x-utterlog-csp`，便于确认当前模式。新增 `app/start/test/csp.test.ts`（20 条断言）。

- **后台「一键升级」在生产上真正能用了**：仓库里一直有 `utterlog-update.path` / `.service` 两个 systemd 单元模板和 `scripts/update-bun.sh`（独立 worktree 构建 → 跑 `bun run verify` → 切产物 → 健康检查不过自动回退），但生产机只装了 `.service`、`.path` 一直缺 —— 后台的探测逻辑要求 `systemctl is-active utterlog-update.path` 通过，探测不过就一直提示「当前 Bun/systemd 部署未启用后台升级」，按钮点了没反应。现在按模板渲染装上 `.path`（监听 `.runtime/update.request`），`daemon-reload` + `enable --now`，服务器 `.env` 补齐 `UTTERLOG_INSTALL_DIR` / `UTTERLOG_SERVICE` / `UTTERLOG_SERVICE_USER` / `UTTERLOG_UPDATE_PATH_UNIT` / `UTTERLOG_UPDATE_REQUEST_FILE` 五项，探测的三个条件（path 单元 active、请求文件目录可写、升级脚本可执行）实测全部通过。为免仓库与线上漂移，部署脚本新增一步：按服务器 `.env` 里的请求文件路径重渲染 `.path` 并重新 enable（只在 `.service` 已存在时装，失败只告警不阻断部署）。

### 新增

- **共享的 Modal 组件，带真正的焦点陷阱**：弹窗此前是各写各的：蔚蓝与山映的页头、说说页的发布与评论弹窗各自实现一遍开合，键盘用户 Tab 出弹窗后焦点就跑到页面背后去了，Esc 也不一定关。现在抽出 `web/components/ui/Modal.tsx`（模块级弹窗栈 + `useFocusTrap`，SSR 安全）：打开时锁住背景滚动、把焦点收进弹窗、Tab 在弹窗内循环、关闭时把焦点还给触发元素、Esc 关闭。蔚蓝与山映的页头、说说页的发布与评论弹窗全部改用它。

- **后台列表改成真分页**：后台有 14 个列表页（相册 / 音乐 / 书籍 / 电影 / 游戏 / 商品 / 视频 / 说说 / 歌单 / 文章标签 / 文章分类 / 页面 / 菜单 / 媒体），原先是把全部数据一次性拉回浏览器再由前端切片 —— 数据涨一点，页面就得等全部回来才出东西。现在新增 `admin/lib/use-paged-list.ts`（分页请求 hook，带 loading 态与请求竞态处理）与 `admin/components/ui/list-pagination.tsx`（分页控件），后端列表接口按 `page / per_page` 真分页并返回总数，列表页逐个接入。

- **构建指纹脚本**：新增 `scripts/bundle-fingerprint.sh` —— 算出参与打包的源码指纹并写进 `app/start/dist/.build-stamp`。部署脚本在 `--no-build`（复用已有 dist）时会重算指纹与构建戳比对，对不上直接中止，不再让旧 bundle 蒙混上线（详见「修复」段）。

- **静态守卫测试独立成一套**：原先有 7 个测试文件是「读源码文本、断言某一行字面量存在」的形式测试 —— 源码一改行号或换个写法就假失败，而真正要守住的行为反而不测。现在把这些守卫挪到新建的 `app/start/lint/` 目录（7 个文件 / 103 例），并新增 `bun run test:lint` 脚本与 CI 里的独立步骤；被守护的行为改写成真的行为测试（真渲染、真实函数调用、桩数据库），新增 `admin-pages-render` / `admin-row-actions` / `tracking-view-count` / `media-random-cover` / `deploy-scripts` 等测试文件。整包用例从 720 增到 756。

- **第六轮全站审计报告的修复结果节**：`AUDIT-2026-12-14-R6.md` 新增 §8「本轮修复结果」，逐条对照 P0/P1/P2/P3 写明做法、线上实测数据、三处结论更正，以及三条本轮明确不做的重构及原因。

- **每条请求都有 request id 了**：以前全站没有 `x-request-id` 也没有任何 trace id，出错只能靠时间戳去猜是哪次请求。现在每个请求都会生成（或沿用请求头带来的）`x-request-id`，挂到 HTML、重定向与上传响应头上 —— 页面渲染的问题恰恰最需要 trace，而以前只有 JSON 接口的 meta 里才有。

- **扩展包解压有了绝对体积上限**：以前只按 ZIP 中央目录里「声明」的解压体积校验，而声明值可以伪造 —— 一个声明 1 KB、实际解出 1 GB 的包照样把磁盘撑爆。现在改成自研流式解压，按**实际写到磁盘的字节**卡上限（200 MB），超限立刻中断管线，解压完再独立复核一次目录真实占用。顺带把落盘文件名改为只取中央目录并逐项核对 local header（`unzip` 是按 local header 落盘的，那个名字可以被伪造），也去掉了「ZIP 里的符号链接 + 后续条目穿符号链接写盘」这条路。

- **验证码接口有了限流**：验证码是完全匿名的，而且本身有算力成本（PoW 难度 4，脚本毫秒级就能解出来），以前一点频控都没有，脚本可以无限刷，每次都往内存表里塞一条。现在按 IP 限流 30 次/10 分钟（正常发一条评论要打 2 次，30 次够十几条评论用完）。内存表本身也加了条目数上限（5000 条），写满时先淘汰过期条目；写不进去时两个验证码接口返回明确的 503，而不是等用户提交评论时才发现「验证码错误或已过期」。

- **日志里的访客邮箱换成了指纹**：评论回复通知失败时，原来会把收件人邮箱和 SMTP 报错里回显的邮箱原样写进 journald。现在改成用服务端密钥做 HMAC 的 8 位指纹（不是裸哈希 —— 裸哈希拿常见邮箱列表一撞就还原了），失败原因（550 / 535 等）原样保留。

- **CSP 违规有了服务端上报端点**：策略里加 `report-uri /api/v1/csp-report`，浏览器遇到被 CSP 拦下的资源会自动 POST 一条过来（`application/csp-report`），服务端把「哪条指令拦的、拦的是哪个域名、来自哪个页面」写进 journald，并接了频控（120 次/10 分钟）防止上报端点本身被当放大器。有了它，灰度期间不需要人盯着浏览器控制台 —— 漏一个域名的后果是「某个脚本静默不执行，页面看着完全正常」，而这种事件不会自己跳出来。

- **后台「一键升级」的 systemd 单元会同时渲染 `.path` 与 `.service`**：以前部署脚本只渲染 `.path`，`deploy/systemd/utterlog-update.service` 模板的任何变更永远到不了线上（当前线上与模板恰好一致，但那是巧合）。现在两个单元一起渲染、一起校验、一起装。

- **第五轮全站审计报告 `AUDIT-2026-12-13-R5.md`**：产出全项目 + 全站复扫报告（约 66 KB，48 个小节），本轮修复即按其 §10「落地顺序（前 10）」逐条执行。

- **全站 SEO 头一次补齐：og / twitter / canonical / JSON-LD / 非空 description**：此前全站 13 个页面的 `og:*`、`twitter:*`、`canonical`、`JSON-LD` **一个都没有**，`<meta name="description">` 13 个页面**全是空串** —— 后台「设置 → SEO」里的四个字段（默认描述 / 关键词 / 分享图 / twitter 账号）写进库也没人读。现在在唯一的 head 出口（`lib/public-route.ts` 的 `publicPageHead`）一次补齐：每页都有 `og:site_name / og:type / og:title / og:description / og:url / og:image`、`twitter:card / twitter:title / twitter:description`（有站点 logo 时补 `og:image` 与 `twitter:image`）、`<link rel="canonical">`，以及一段 `application/ld+json`（文章页是 `BlogPosting`，其余是 `WebPage` 并挂到 `WebSite`）。canonical 用**真实路径**而不是猜的：文章的规范地址按后台的永久链接结构（本站是 `/archives/%display_id%`）与站点时区算出来，日期归档页是 `/日期/年/月/日`，分类标签是 `/categories/<别名>`。description 也不再是空串：文章用自己写的 SEO 描述或摘要，其余页面用「页面名 · 站点名 · 副标题」。实测线上 `/archives`：description 从空串变成「归档 · 荒野菲克 · 在路上的思绪与脚印」，canonical 指向 `https://ficor.net/archives`，JSON-LD 已进 HTML。

- **键盘用户能跳过导航直接进正文**：每页最前面加了一个「跳到正文」的 skip-link —— 平时移出视口（不是 `display:none`，读屏仍能读到），键盘聚焦时出现在左上角，点下去焦点真的落进正文容器（两个主题的正文容器都加了 `tabIndex={-1}`）。位置在 Suspense 边界**外面**，切页面挂起时它不会被 fallback 一起顶掉。

- **后台多了一个只给管理员用的设置接口**：新增 `GET /api/v1/admin/options`（管理员鉴权，返回整表含敏感项），后台 SPA 的设置读取改走它。公开的 `GET /api/v1/options` 相应收窄成白名单（见「修复」段）。

- **依赖安全扫描进了 CI，并配了自动升级**：CI 里加了一步 `bun audit`（**阻断式** —— 有通告就红），同时加了 Dependabot，每周检查一次依赖与 GitHub Actions。审计里那 6 条通告（5 high + 1 moderate：`browserslist`、`js-yaml`、`source-map-js`、`baseline-browser-mapping`）已用 `bun audit fix` 在锁文件里修掉，现在 `bun audit` 是 **0 漏洞**。这 6 条全部位于构建期链路（babel / tailwind / vite），不进生产运行时 —— 但之前没人扫，就一直躺在那儿。

- **备份改成流式产出与流式上传**：新增一个流式 zip 写入器与一个流式对象存储上传器，备份不再把整个 uploads 与数据库 dump 读进内存再拼 Buffer。实测 120MB 的 uploads：备份 zip 125.9MB，**备份期间堆内存只涨 1.8MB**（原来峰值约三份副本，360MB+）。

- **相对时间从 11 份实现收敛成 1 份**：新增 `web/lib/relative-time.ts`（统一的中文相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 / N 个月前 / N 年前，未来时间按「刚刚」处理，解析不了返回空串），11 个各自手写的调用点改为调用它；各调用点原本的差异（有的只到「天」、有的不足一分钟显示「0 分钟前」）用参数保留。

- **归档页的图片不再因为没有尺寸而跳版**：给会渲染成固定尺寸的图片补上真实的 `width`/`height`（友链页 87 张图标与头像、首页工具图标与站长头像、分类图标），其余位置本来就有固定容器尺寸的用容器方案解决，不塞可能变形错的属性。

- **新增 12 个测试文件、约 70 例行为断言**：本轮改动全部补了行为测试（断言响应字段、落库结果、渲染出的 DOM、限流命中），不写「读源文件找某一行字面量」那种形式测试。整包服务端测试现在是 **539 通过 / 0 失败** —— 顺带把 main 上躺了很久的 4 个既有失败也修好了。

- **第四轮全站审计：整个项目 + 整个网站重新扫了一遍，产出 `AUDIT-2026-12-13-R4.md`**：前两轮的清单（P0-P7）逐条对账——已修的复核仍在位、仍在的补齐触发路径、**归因错的当场更正**（比如「Prism 已修」那个数字只覆盖了一个 chunk，markdown 管线实际是两个 chunk 共 429KB；「蔚蓝和山映都没有动效降级守卫」实际山映早就有了通配守卫，缺的是蔚蓝）。新报告约 60 条，分 P0-P7，每条带文件行号或线上实测数据。这轮扫出三块东西：

  **一、每页都在白下载用不上的 JS。** 站点的「空闲预取」机制会把**全部 9 个页面 chunk** 拉一遍 —— 归档页实测白下 **141KB（brotli 压缩后）**，比整个页面 HTML（36KB）还多 4 倍，其中包含 153KB 的整条 markdown 解析管线（归档页根本不渲染正文）和 42KB 的足迹地图样式表。音乐播放器 146KB、说说页 42KB、友链页 39KB 也一样。这比前两轮所有首屏优化加起来都大。

  **二、生产机上有两处真实的数据暴露。** `/tmp` 里躺着两份 11MB 的**完整生产库导出**（世界可读，含 AI 服务商密钥、用户密码哈希、2,314 条评论的邮箱与 IP），另有 137MB 的用户上传副本；同时生产 IP、root 用户、SSH 密钥路径和两个不在 DNS 里的内网 IP 已经躺在**公开的 GitHub 仓库**里（`Ficorcc/utterlog` 实测 `private: false`），违反项目自己写下的「真实域名、IP 一律不得提交到仓库」。

  **三、匿名可取的东西比前两轮以为的多。** `GET /api/v1/options` 对任何访客返回 201 个键，实测吐出微信 OpenID、Telegram 群 ID、站长邮箱与邮件服务器、AI 系统提示词、站点 UUID；前台的公开站点与后台 SPA 还共用同一个 localStorage 键 `auth-storage` 存 access + refresh token —— 公开站点上的任意脚本能直接读走后台的 30 天长效令牌。

  另有 15 条 P1 复核未修（说说评论默认直接公开、匿名评论编辑接口、发文章时事务锁在事务外等于没加、统计跑批每轮 364 次全表聚合、备份把整个 uploads 读进内存、生产跑 Bun 1.3.14 而 CI 跑 1.4.5、部署脚本的 `rsync --delete` 会删 uploads、systemd 零加固、后台一键升级在生产上是空操作等），以及 20 多条 P2/P3（SEO 的 og/canonical/JSON-LD 全站为零且 13 个页面的 description 全是空串、可访问性缺 skip-link 与图片尺寸、蔚蓝两个无限动画无动效降级守卫、相对时间 11 份实现、695 行死代码、schema.sql 缺 18 张生产库已有的表且生产索引只在库里不在仓库等）。报告第 4 节按「立刻做 / 性能 / 数据层与运维 / SEO 与可访问性」给了四批落地顺序。

- **全项目 + 全站点优化清单归档**：把整站（代码层、数据层、运维层）与线上实测（响应头、缓存、压缩、资源体积、全站链接、可访问性、实测耗时）扫了一遍，产出一份分级清单 `AUDIT-2026-12-12.md`：约 70 条发现，每条带文件路径行号或实测数据，按「影响面 × 改动成本」分成 P0 到 P7 七档，另附线上实测数据汇总与覆盖范围说明。本轮先修了 P0 三条（见「修复」段），其余各档待排期。

- **第二轮全站优化清单归档**：第一轮的 P0 三条与 P1 前四项修完后重新扫了一遍整个项目与整站，产出 `AUDIT-2026-12-13.md`。这轮把上一轮的结论逐条对账（哪些已修、哪些原封未动、哪些上轮判错了），并给出新发现：两条新的 P0 —— 匿名友链申请**不限制 URL 协议**（`javascript:` / `data:` / `vbscript:` 这类协议串能进库，并在后台被渲染成 `<a href>`），以及联邦评论回调**只解码不验签、且「验签」是去攻击者自己的服务器问的**（对方回一句 `valid:true`，评论就以「已通过」直接上线，昵称邮箱主页全可伪造）；另有备份 ZIP 炸弹、通知流不校验令牌版本（绕过登出吊销）、`sync` 路由完全无鉴权等 8 条新的 P1，以及文章页首屏被 314KB 语法高亮语言包拖住、主题预热把错误主题的 chunk 拉上站等 8 条新的 P2。报告同时推翻了上一轮的一条结论（文章编号其实有唯一索引，上轮说没有是错的）。

- **控制面板新增「评论排行榜」与「精选评论榜」**：站点控制面板（`/dashboard`）多出两个板块。评论排行榜按当年的评论次数与留言次数合计排名（文章评论记「评论」，留言板留言记「留言」），精选评论榜按「设为精选」的日期从新到旧排。两个榜单都是每年 1 月 1 日清零、从头开始 —— 跨年之后自然只剩新一年的数据，不需要额外的清理动作。排行榜只统计访客的评论（与站内「年度报告」页同一口径，不含博主本人），身份按「账号 → 邮箱 → 访客标识」归并，与评论区里显示的累计评论数是同一个人。
- **后台评论列表显示「精选」日期**：评论被设为精选时单独记下那一刻（评论表新增 `featured_at` 字段），后台列表在提交时间下方标出「精选 YYYY-MM-DD」，前台精选榜即按这个时间排序。

- **新增内置主题 Glaze**：复刻 glaze（WestNote 风格 WordPress 主题）的整套外观，含顶栏、底部图标 dock、居中窄栏、首页双侧轨（说说 / 最新评论）、带封面卡片的文章流、文章页目录与字号调节、归档热力日历、说说时间线、友链与订阅列表。配色（14 套）、深浅色、背景效果、圆角模式与内容宽度均可在后台「主题 → Glaze 设置」里调整，访客在前台配色器的选择会覆盖默认值。

- **首页与页脚的场景图支持 AVIF**：山映主题 7 张场景图（原图 1774×887 + 1280 变体 1280×640，共 14 个文件）新增 AVIF 版本，改用 `<picture>` 输出 —— 支持 AVIF 的浏览器直接拿 AVIF，不支持的自动落回原来的 WebP；`<img>` 的 `src / srcSet / sizes / width / height / loading / fetchPriority` 全部保留，布局不抖。**体积实测：14 个文件合计 2,342,904 → 1,281,702 字节（-45%）**，单文件节省 31%~52%。本机 avifenc 1.4.2 不支持读 WebP，转码走 dwebp → PNG 中间格式，参数 `-q 55 -s 2 -y 420`（4:2:0，硬件 AV1 解码器普遍只支持它，比默认的 444 更兼容、体积也更小）；保真度用自写 PNG 解码器逐文件比对：PSNR 33.74~39.20 dB、SSIM 0.9590~0.9727，无一下降。CSS 背景那处改用 `image-set()`，AVIF 优先、WebP 兜底。

- **蔚蓝主题的三个私有副本收敛成共享实现**：蔚蓝（Azure）主题的评论列表、文章导航、目录组件各有一份自己的副本，与共享组件双向分叉 —— 改一处只生效一半（共享版早就有 AI 回复徽标、裸 URL 可点、评论属地，蔚蓝版一直缺；反过来蔚蓝版有方形头像、评论逐条显现和移动端目录抽屉，共享版没有）。现在共享组件吸收通用能力（AI 徽标、UA 兜底），蔚蓝那三个文件改成薄适配层：评论列表传「方形头像 + 逐条显现 + `#3` 楼层写法」，目录传蔚蓝自己的抽屉契约（类名前缀、`<html>` 标记类、可用性与开合事件名），文章导航直接 re-export 共享版（共享版是新的：切换「友链更新」会重新取数、tab 的计数与禁用判断改用 count；两边 className 完全一致，蔚蓝主题的卡片样式照常生效）。没改蔚蓝的样式表，也没升它的主题版本。

- **schema.sql 补齐线上已有而文件里缺的 18 张表**：这份建库脚本只覆盖了 32 张表，生产库里实际有 50 张 —— 缺的那 18 张（访客足迹与轨迹、说说评论与剧集、留言板、订阅与同步相关、外部内容源、统计日表与总表等）一旦拿这份脚本新装环境就会缺表。现在按线上导出的 DDL 逐字补齐（不手写臆测），连同 11 个序列、22 个主键/唯一约束、5 个外键与 30 个索引一起补上，文件从 2,847 行涨到 3,946 行。顺带补了一行漏掉的 `DROP CONSTRAINT IF EXISTS ul_ai_comment_queue_comment_fk`（原本第二次执行会失败）。验证方式是在服务器容器内的临时库里跑一遍：退出码 0、50 张表齐全、18 张新表与生产结构逐字段 diff 为空、重复执行结果不变（幂等）。

- **/about 与 /dashboard 的图片补上尺寸，页面不再跳版**：这两个页面共 49 张 `<img>` 全都没有 `width` / `height`（友链页 87 张、首页 17 张上一轮已补）。`/dashboard` 那 37 张里 35 张是评论头像，全部来自同一个共享组件 `CommentAvatar` —— 改一处即全覆盖；`/about` 的头像是固定 112×112 的圆形容器、好物封面是 4:3 的网格容器、唱臂与唱片是固定尺寸，都按容器实际渲染尺寸标注，不编造固有比例；页脚场景图与站标同理。带 markdown 的部分统一 `loading="lazy" decoding="async"`。新增 `app/start/test/image-dimensions.test.tsx`（5 条断言）。

### 优化

- **留言板页整页改说「留言」**：页面标题是「留言板」、下面写着「33 条评论」、表单是「发表评论」「提交评论」，输入框占位也是「评论」—— 一整页都在说「评论」，跟这个页面本身是留言板拧着。现在：页头标题改成「留言」，计数改成「N 条留言」，表单标题「发表留言」，按钮「提交留言」，输入框占位「留言」；顶部导航里那一项也一并改成「留言」。评论列表与评论表单是文章评论区与留言板共用的组件，所以给它们加了一个 `noun` 属性（默认「评论」，留言板传「留言」）—— 文章评论区一个字没变，仍然是「N 条评论 / 发表评论 / 提交评论」。新增 `app/start/test/guestbook-wording.test.tsx`（3 例，渲染真实 DOM 断言两边的用词不串味）。

- **文章页「再读一篇」只留四个标签页、每个标签页三张卡**：原先标签栏有七个 —— 四个有数据的（相关文章 / 随机文章 / 热门文章 / 分类文章）之外，还有「友链更新」「最新更新」「网络热门」三个：前一个走 RSS 聚合（要单独维护一套外链卡片的渲染分支），后两个是「Utterlog Network 数据即将开放」的空壳，计数恒为 0，点了只有一句占位文案。按站主要求把这三个标签页连同它们那套专用渲染分支一起删掉，标签栏只剩四个有内容的。每个标签页的卡片数由 6 张（山映）/ 5 张（蔚蓝）统一改成 3 张 —— 网格本来就是三列，三张卡正好占满一行。顺带清掉了随之失去调用方的 `hashFeedSeed()` 与「暂无友链订阅数据」占位文案。

- **「一键升级」的自检步骤写成文档了**：结果文件 `.runtime/last-update.result` 的五种取值（`updated` / `up_to_date` / `rolled_back` / `rollback_failed` / `failed`）、日志落在哪、怎么用一次「版本没变」的升级验证链路通不通 —— 这些原本只散在脚本注释里，现在写进了 AGENT.md（运维自检）与 INSTALL.md（用户看得懂的那份）。

- **主题样式表预压缩，230 KB 的 CSS 变成 34 KB**：主题样式表是裸文件由浏览器直接取的，不进打包器 —— 打包器的压缩完全不沾边，每次访问都要原样下载一遍。现在同步脚本在写 styles.css 的同时产出同名 `.br` 与 `.gz`，运行时那条路由本来就会按 `Accept-Encoding` 去取预压缩文件（`backend/static/response.ts` 的 `fileResponse` 早就是这个行为），缺的只是把这两个文件生成出来。实测山映 230,807 → 34,189 字节（-85%）、蔚蓝 134,005 → 26,182 字节（-80%），brotli 质量 11、gzip 质量 9。

- **四季图与随机封面改用 AVIF**：四季图（山映 4 张，1672×941）补了 AVIF 版本（-37%~-42%，1,192,270 → 716,987 字节），404 页改用 `<picture>` 输出（AVIF 优先、WebP 兜底），并给图补上真实的 `width` / `height`。随机封面端点（`/api/v1/media/random-cover`，落在首页）以前只发 WebP（165,726 字节），同目录的 AVIF 只有 90,890 字节（-45%）—— 现在按请求的 `Accept` 头协商，支持 AVIF 的浏览器拿更小的那份，其余自动落回 WebP。

- **订阅页不再下发 172 KB 没人消费的数据**：审计实测 `/feeds` 的 HTML 有 93.2% 是 SSR 注水载荷（172,587 字节），而 `/feeds` 与 `/friends` 带的是**同一份**友链订阅数据。查下来 `/feeds` 的三套主题视图全部是挂载后自己调接口取数的 —— 那份载荷从头到尾没有消费方，现在 `/feeds` 不再下发它；`/friends` 确实要渲染，就把动态摘要截断到 80 字（RSS 的 description 平均 209 字、最长 503 字，原来整段渲染）。

- **两条发布路径共用一把发布锁**：`rsync` 部署与后台「一键升级」动的是同一棵树（实测出现过 5 分钟内先后动它），以前它们之间没有任何互斥。现在部署脚本在动线上之前先拿到与 `update-bun.sh` 同源的 `flock`（`<发布目录>/.runtime/update.lock`），谁先拿到谁先做，另一边只能等。持锁用的是服务器上起一个后台进程占着 fd 9、本地靠 FIFO 把它的标准输入吊住 —— 靠 sleep + SIGHUP 释放锁不可靠，锁会挂在服务器上把一键升级全挡住。

- **一键升级不再做无谓的全量重建**：版本没变时（远端与本地同一个 commit）以前照样跑完装依赖 + 编译 + 验证 + 切产物 + 重启，最后产物一模一样，还留下一份几百 MB 的快照。现在 fetch 之后先比 `NEW_REV == OLD_REV`，相等就删请求文件直接退出。另外三处一并修掉：升级日志不再写进发布目录（改到 `/var/log/utterlog/upgrade.log` 并配了 logrotate，那是发布目录里一个不在 rsync 范围、也不被任何清理规则碰的目录）；git 快进合并是以 root 身份改写工作树文件的，改完的文件就归 root 了，服务用户 utterlog 随即失去对 `package.json` / `bun.lock` 的写权限（而部署第 2 步的 `bun install` 正是以 utterlog 跑的），现在切完产物把属主整回来；工作树被部署路径写脏时不再直接拒绝执行（那等于「rsync 部署一次就废掉一次一键升级」），而是先还原到当前版本再快进。

- **站点设置与访客地理信息有了缓存**：`optionValue` 以前每次点查一次 `options` 表（单请求 3~10 次），现在进程内缓存 30 秒、写后失效（后台改设置立刻生效）。访客地理信息以前每次页面访问都可能打一次第三方 GeoIP（生产库 14,684 行日志里有 419 行国家为空，即 2.9% 的查询失败），现在按 IP 缓存 24 小时、只缓存成功结果（失败缓存会把一次临时故障放大成持续故障）。

- **sitemap 静态页的 `lastmod` 不再是「现在」**：以前写死 `new Date().toISOString()`，等于告诉搜索引擎「这个页面一直在变」。现在取 options 表里 `max(updated_at)` 派生的稳定值。

- **统计表有了保留期与空行合并**：跑批产出的统计表以前只增不减，而原始访问日志有 90 天保留期 —— 日志删了、统计留着，两边对不上，表还一直长。现在 `stats_daily` 与 `stats_visitor_dates` 保留 400 天（统计数据的可用期比原始日志长，但不能无限留）。国家维度里的空行（`dim_value` 为空，主键里有它，跑批的 upsert 永远碰不到）以前会永久残留（生产库曾有 76 行，含 817 次真实访问），现在合并到「未知」这个有意义的维度值上再删空行 —— 不直接删是为了不丢那段历史。

- **国家维度的跑批能修掉「名称变了」的历史行**：`stats_daily` 的主键是 (date, dimension, dim_value, dim_extra)，而 country 维度的 `dim_value` 存的是**名称**、`dim_extra` 存的是代码。名称口径一改（`ID` 从「印度」纠正成「印度尼西亚」），主键就变了，upsert 认不出来 —— 插一条新行，旧名那行永远留着，同一个国家在统计里裂成两行。现在写新行之前先按「日期 + 代码」把旧名那行删掉，名称就能跟着代码走。

- **CSP 白名单不再靠人肉维护：后台「代码注入」里出现的域名自动并入策略**。以前白名单是写死在代码里的常量 —— 站长往后台加一个统计脚本，脚本被 CSP 静默拦下，页面看着完全正常，只是统计再也不涨（上线当天就踩过一次：统计从 13:44:53 起逐分钟断档）。现在策略每分钟重读一次 `custom_head_code`，把里面的 origin 抽出来并进 `script-src` / `connect-src` / `style-src` / `font-src`，第三方脚本变成开箱即用，而不是每次都要改代码重新部署。

- **出网抓取统一成一个函数，5 处 SSRF 只校验首跳的问题一次性解决**：新增 `backend/http/fetch-public.ts`，`redirect: 'manual'` 逐跳手动跟随，每一跳的地址（相对地址基于上一跳解析）都重新过一遍内网校验 —— 一个公网地址 302 到 `127.0.0.1` 是最常见的绕过写法。原先只在校验入口时查一次的 5 处调用点（RSS 抓取 / OGP 元数据 / 豆瓣页面 / 同步媒体下载 / 后台媒体下载）全部改用它，并保留了各自的行为差异（RSS 的反爬重试、豆瓣的风控页判定、媒体的大小上限与扩展名推断）。错误分型（地址不被允许 / HTTP 状态码 / 超时 / 响应过大 / 跳转过多 / 网络失败），对外消息不出现解析出来的内网地址。

- **备份有了异地副本**：接入 Cloudflare R2，备份包除了留在本机还会在云端存一份。实测一次真实备份：142,435,085 字节的 zip 从服务器上传到 `utterlog-backup` 桶，桶内对象字节数与本地完全一致。

- **每个页面不再白下载用不上的 JS：归档页首屏 JS+CSS 从 1,138,330 字节降到 877,519 字节（brotli 传输 322,785 → 248,874）**：站点的「空闲预取」原先会把**全部 9 个页面 chunk** 拉一遍 —— 归档页一个都用不上，实测白下 514,856 字节（brotli 141,222），其中包括 153,911 字节的整条 markdown 解析管线、145,381 字节的音乐播放器单例、41,796 字节的足迹地图样式表。现在改成两段机制：①**空闲预取只留白名单**（说说 / 友链 / 订阅 / 关于 —— 按生产访问日志挑的，都是导航里点得到且真有人点的）；②**悬停即取**：鼠标划过链接、键盘聚焦、手指按下时，才去拉那个页面的 chunk（足迹、音乐、Coding 这些又大又少有人逛的页面都走这条，零浪费）。同时把「关于」页那两个重依赖改成按需加载 —— 它的 markdown 渲染器与内嵌播放器各自独立成 chunk，只有真渲染到才下载，关于页 chunk 因此从 16,947 降到 9,470 字节。**实测对比（线上回源，brotli 传输口径）**：

  | | 改前 | 改后 | 变化 |
  |---|---|---|---|
  | 归档页首屏 JS+CSS | 1,138,330 B / br 322,785 | **877,519 B / br 248,874** | **-22.9%** |
  | 其中白下载（这一页用不上的） | 514,856 B / br 141,222 | **112,374 B / br 26,635** | **-78.2% / -81.1%** |
  | markdown 管线（153,911 B） | 每页都下 | 不再预取 | 归零 |
  | 足迹地图样式表（41,796 B） | 每页都下 | 不再预取 | 归零 |

  浏览器实测 `/archives`：网络面板里只剩主包、页头页脚、Layout、归档页自身、两个小工具 chunk 与白名单里的四个页面 chunk；控制台无报错、无警告。

- **主题上下文每个页面只查一次库**：同一个页面的主题上下文会被取两遍（根路由的 loader 一份、页面自己的 loader 一份），一次 11 条查询、两处没有共享 —— 每页实际打 22 次库。现在底层取数结果缓存 5 秒，并发调用共用同一个请求：每页 22 次 → 11 次。

- **Layout 进入首屏预热表**：它是 Suspense 边界的直接子节点，晚到一步就是 hydration 期间整页被 fallback 盖成空白 —— 实测它原先排在页头页脚之后才被拉。现在两套主题的 Layout 都无条件预热。

- **山映不再丢掉字体预加载**：FontAwesome 用的是 `font-display: block` —— 字体没到之前图标不显示。山映首屏实测用了 65 个图标（solid / regular / brands / light 四族），原先把 4 个 woff2 预加载全删了，首屏会出现一批空白方块。现在只删山映用不上的 4 份拉丁字体样式表，图标字体照常预加载。

- **首页不再白付一次天气 API 调用**：服务端每次首页渲染都认真取了一遍访客天气（geoIP + 天气接口），然后把结果写进一个没人读的对象里丢弃 —— 客户端真正拿到的是另一个来源。现在这次调用直接去掉，天气组件自己在客户端取。

- **统计跑批从每轮 364 次全表聚合降到 4 次**：跑批原先把所有日志日期逐天乘 4 个维度扫一遍（生产 91 个日期 → 364 次全表聚合），而且过滤条件在列上套函数，索引用不上。现在记游标只跑「上次之后」的日期，日期比较换成区间比较，索引能走上了（EXPLAIN 实测从全表扫描变成 Index Scan）。

- **媒体 EXIF 从串行 50 次查询改成一条批量查**；**评论表的三个热路径索引与媒体表的 url 索引补进迁移**（生产库手工加的索引，仓库里一条都没有 —— 重建机器就没了），`display_id` 的两条索引同样补进迁移，`schema.sql` 同步。

- **生产运行时从 Bun 1.3.14 升到 1.4.5**（与 CI 一致；旧版本在日志里留下过一次 `status=4/ILL` 崩溃）。部署脚本的 `ensure_bun` 也加了保护：检测到**别的服务正用着同一个 Bun 目录**时直接拒绝原地替换 —— 原来它会把在跑的服务的运行时换掉。

- **systemd 单元补上加固**：此前一条加固指令都没有（`NoNewPrivileges=no`、`ProtectSystem=no`、`PrivateTmp=no`、内存与任务数无上限）。现在加了 `NoNewPrivileges` / `PrivateTmp` / `PrivateDevices` / `ProtectSystem=full` / `ProtectHome` / 内核与控制组保护 / `RestrictSUIDSGID` / `RestrictRealtime` / `LockPersonality` / 地址族与架构白名单，并给内存（2G）与任务数（512）设了上限。

- **部署脚本会自己回滚了**：主部署脚本原先健康检查失败只打一句提示就结束 —— 部署失败等于线上停摆。现在换代码前先留回滚点（代码 + 锁文件快照，保留最近 3 份），健康检查不过就把代码与依赖换回去、重装依赖、重启，并如实报出「已回滚」还是「回滚未成功」。另一个部署脚本 `local-deploy.sh` 的三个问题一并修掉：**仓库里不再有生产主机地址与密钥路径**（改成缺环境变量即退出）、同步时补上 uploads / content 排除与旧 chunk 保护、依赖安装失败不再静默回退成「不带锁的 install」。

- **评论头像不再把访客 IP 送到五家第三方**：候选链原先是「Utterlog 自带 → Cravatar → Weavatar → Libravatar → Loli.net → Gravatar」，而站点自己的图床被排在链尾（实测站点图床 0.53 秒、Weavatar 1.95 秒）。现在链序改成「本站上传头像 → 站点自有图床 → Cravatar → Weavatar」，gravatar.com / libravatar / loli.net 三家出链。

- **评论载荷里的浏览器信息变成短名**：原先每个评论都带一整串 User-Agent（`Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_1 …)`），把评论者的操作系统与浏览器版本暴露给所有访客。现在只下发 `os_name` 与 `browser_name` 两个短名。

- **备份保留策略统一，并收进仓库**：服务器上的清理定时器原先只删 7 天前的 `.zip`（比应用侧「保留最近 10 份」更短，两套策略互相打架，且其它格式永远清不掉）。现在定时器与单元文件都进了仓库，窗口统一为 14 天（容得下 10 份日备份），并按备份产物识别清理（不限格式），无关文件与临时目录不动。

- **主题上下文只下发前台真正会读的字段，归档页首屏已低于原体积的一半**：每个页面的首屏数据里都带一份「主题上下文」——站点设置、菜单、分类、标签、归档统计。此前这份上下文是**整份**塞进去的：站点设置**两百多个键一个不落**（大量 AI 助手配置、Telegram 与微信机器人配置、备份计划、邮件服务器口令这类后台与机器人专用键，页面上一个都用不上），248 个标签每个带 18 列（标签云只显示名称和数量，SEO 列、来源站 UUID 列这些一处都不读），4 个分类同样 18 列。实测这一份就占掉约 103 KB，是归档页首屏里最大的一块。现在按「前台代码真实引用」逐项筛：设置只留四十来个真正被读的键加两个整族放行的前缀（社交链接的扁平键与插件设置项的键名是运行时算出来的，静态列不出来，漏放行会让首页社交图标和侧栏资料卡整块消失）；标签只留名称与数量，分类只留归档卡片要显示的描述；菜单的原始数据不再重复下发（服务端已经解析成菜单结构了）。归档页首屏 HTML **236,185 → 166,533 字节（-29.5%）**，其中注水数据 **152,963 → 80,498 字节（-47.4%）**；相对本轮开始时的 393,369 字节已降到 **42.3%**。**访客看不到任何变化**：248 个标签、4 个分类、导航菜单、分类描述、首页社交图标、友链分组、足迹地图、关于页资料全部照旧（浏览器实测六页，控制台无报错）。

- **首屏瘦身三项一起做：归档页少一半、每页不再白下别的主题的 JS、文章页的语法高亮包瘦身三成**：①**列表页的字段白名单** —— 归档页 / 分类页 / 标签页 / 首页 / 控制面板 / 日期归档 / 影视页 / 关于页之前都是整行取文章表（`select p.*`），把七十多个文章对象连同「列表页根本不读」的东西（1536 维的语义向量、正文、SEO 字段、标签数组）一起塞进首屏注水载荷。现在只查前端真会读的 14 列，分类也只挂 id / 名称 / 别名 / 图标几项、标签一个不挂。归档页 HTML **393,369 → 233,376 字节（-40.7%）**，其中注水载荷 **268,545 → 150,564 字节（-43.9%）**；公开 JSON 接口的字段契约保持不变。②**语法高亮按需语言集** —— 高亮库此前一次性带进 38 种语言的语法定义，而本站 70 篇文章里实测**一个代码块都没有**；现在只注册常用的二十来种（缺的语言只是不高亮、不会报错），文章页那个 chunk **314,192 → 275,325 字节（gzip 101,143 → 88,047）**。③**主题预热不再白下别的主题** —— 预热表原先会兜底到默认主题，站点跑「山映」时每页都预先下载蔚蓝主题的四个 chunk（实测 54,598 字节，一行都用不上）；现在只预热激活主题自己的 chunk，认不出就不预热，且山映自己的页头页脚与主包并行下载，首页卡片只在首页预热。

- **文章编号固定下来，新文章接着往下编**：原先文章的编号（`display_id`）直接取数据库主键，于是编号里留着留言板线程占掉的那个号 —— 最后一篇文章的编号到了 70，文章却只有 69 篇；而且从 WordPress 同步来的那批文章按导入顺序编号，编号顺序与发布时间对不上。现在编号独立于主键：重排过一次后按发布时间排成 1..69，**留言板单独计数**，既不占编号（编号恒为 0）也不进文章数（文章数 69）。更关键的是编号一经分配就固定 —— 以后发布新文章，编号接在当前最大编号后面（70、71……），前面文章的编号和链接一律不动，不会因为后来发了新文章而点不开旧链接；草稿转正、从 WordPress 同步导入走同一条取号路径。
- **数据库备份导不出来了**：服务器上的 pg_dump 客户端（18.7）比数据库服务端（19.0）旧，pg_dump 遇到比自己新的服务端会直接拒绝导出，站点从 12-05 迁到 PG19 之后，后台的「创建备份」和每日自动备份都在这一步失败（自动备份从 12-05 起就没成功过一次）。已在服务器装上与服务端同大版本的postgresql-client-19，备份恢复如常。另外把导出失败时的报错改成中文并直接写明怎么修（原文只是一句英文的 server version mismatch），同时支持用 PG_DUMP_BIN 指定另一个 pg_dump 二进制。
- **旧编号的链接 301 到现在的文章**：文章编号重排过之后，外部存下来的旧链接（`/archives/<旧编号>`）会静默指到别的文章。现在按「旧编号 → 当前编号」的对照表做 301 跳转（对照表存在后台设置的 `display_id_remap` 里）。只跳那些**现在没人用的旧编号** —— 旧编号空间和现在的编号空间是重叠的（旧的 48 是《也说圈子》，重排后 48 归《食粽祈福，挂艾安康》），要是照旧号一律跳过去，归档页、上下篇、RSS 里的站内链接就会全部指错文章。目前实际生效的是 `/archives/70` → `/archives/69`（70 号在重排后空出来了）。
- **精选评论榜显示全部精选评论**：控制面板的精选评论榜原先只取 6 条，而库里当年被设为精选的有 9 条 —— 多出来的 3 条在面板上根本看不到。现在不设条数上限：当年被设为精选的评论全部列出，按「设为精选」的时刻从新到旧排（榜单仍是每年 1 月 1 日清零的口径）。- **控制面板两个榜单对调位置**：先按站点主人要求把「精选评论榜」从主栏挪到右侧栏（原「友情链接」腾出来的位置，在「文章日历」「热门标签」下面），随后又按要求与「评论排行榜」对调 —— 最终「精选评论榜」回到主栏末尾（恢复两列网格、摘要截三行），「评论排行榜」落到右侧栏第三块；侧栏只有 320px 宽，排行榜在那边收紧了行距、名次列宽与数字字号。主题版本升到 1.3.69。
- **微信里改用中文下指令**：微信命令原先都是斜杠写法（`/publish`、`/reply 12 内容`、`/approve 12`），在手机上打字别扭。现在直接说中文就行 —— 「发布」「写完了」「确认发布」「取消」「评论」「通过 12」「驳回 12」「回复 12 内容」「统计」「刷新」「问 你好」「帮助」，流程提示与帮助文案也一并改成中文（「发布」在不同阶段分别表示开始写、写完、确认发布）。原来的斜杠写法全部保留可用，两套并存。
- **后台「插件」并入「设置 → 工具」**：插件管理此前是侧边栏的一级入口，与「工具」并列；现在收进「设置 → 工具」，和 WordPress 同步、Typecho 同步、备份恢复放在同一排子标签里，后台侧边栏因此减少两个一级入口。旧的 `/plugins` 与 `/tools` 地址会自动跳到新位置，其中 `/plugins` 会直接定位到「插件」子标签，收藏夹里的老链接不会失效。

- **生产库国家维度的历史脏数据订正**：统计日表的 country 维度里，同一国家在不同日期被写成了大小写不同的两套代码 —— 466 行是小写（cn / us / sg / uz / jp…，最后一次出现是 2026-07-05，正是写入侧统一口径生效之前留下的）。主键含 `dim_extra`，两行不会互相覆盖，但按国家聚合的统计被割裂：2026-07-04 的「中国」被拆成 `中国|cn`（3 访客）与 `中国|CN`（52 访客）两行。订正脚本把同日同名、仅代码大小写不同的行合并（visits 与 unique_visitors 求和），并把 country 维度的代码统一成大写。**实测：1,793 → 1,791 行，visits 22,913 与 unique_visitors 12,528 前后完全守恒，小写代码 466 → 0，代码取值 133 → 94，空行（76 行 / 817 / 646）原样保留，非 country 的 2,689 行一个字节没动；重复执行 DELETE 0、快照完全一致（幂等）**。执行前已把 country 维度整份导出备份到服务器的备份目录，回滚 SQL 留在取证报告里。

- **首屏图标字体做了子集化**：整包 FontAwesome 7.3.1 里本站实际只用到 199 个图标字形，却把四个完整字族（solid / regular / brands / light，合计 1,134,576 字节）全部 preload 到首屏，与 LCP 图抢带宽。现在按「源码里真正用到的图标 + 生产库里存着的图标」重新裁出子集：CSS 175,584 → 36,241 字节，四个 woff2 合计 1,134,576 → 74,084 字节，**合计 1,310,160 → 110,321 字节（-91.6%）**。子集以新增目录 `7.3.1-subset/` 的形式发布到图床，原整包文件一个字没动 —— 图床上的 FontAwesome 是共享资源，不能冒风险去替换共享文件，站点只切换引用，随时可回退。图标清单不是正则扫出来的：山映的 `Icon` 组件有 `fa-${REGULAR[name] || name}` 这类拼接，蔚蓝侧边栏的 `fa-1`~`fa-5` 是纯数字编号（第一版子集漏了它们，序号会变成空白方块），后台分类图标还允许只填 `book` 这种裸类名 —— 这些都要显式展开才不漏。

- **`/friends`、`/coding`、`/dashboard` 纳入公开页缓存白名单**：这三页原先漏在白名单之外，与其它页「300 秒 + SWR」的口径不一致（线上实测这三页没有 Cache-Control）。现在三页与其余公开页走同一套策略。

- **搜索改成「关键词优先、语义兜底」**：原先无条件先调一次付费 embedding API，再跑关键词 —— 即使关键词已经能精确命中，那次 embedding 调用也照付。现在先用全文索引（`to_tsvector @@ websearch_to_tsquery`，走得上那条 1.28 MB 的 GIN 索引）跑关键词，**只有关键词无结果时才回退语义搜索**；embedding 结果加 24 小时进程内缓存（上限 200 条），命中缓存时也不再往 `ai_logs` 里写一条。

- **公开接口按字段白名单裁剪**：`/api/v1/tags` 原先返回 248 条 × 15 字段 = 61,672 字节，其中 seo_title / seo_description / description / created_at / updated_at 等对公开列表全是 null。分类标签、说说、足迹、年度报表、文章详情都改成显式列白名单（`PUBLIC_META_COLUMNS` / `DETAIL_POST_COLUMNS` / `SUMMARY_CATEGORY_FIELDS`），管理员走独立路径不裁列。

- **批量写与统计跑批不再逐条往返**：`/track` 一次浏览原先在同一事务里逐维度发 8~11 次 INSERT，现在合并成一次；后台「在线访客」原先是 N+1（公开版早已批量化，两套实现并存），现在与公开版统一；统计跑批的国家维度、精选评论榜、选项写入（`writeOptionMap`）都改成批量 / 事务内多行 upsert；`analytics.ts` 那条 6 层窗口函数 CTE 链原先完整跑两遍（一次只为取 count），现在合一。

- **查询改用预编译语句**：`sql.unsafe` 有 329 处，全是放弃 PostgreSQL 预编译。相关热路径改成 `sql.unsafe(..., { prepare: true })`。

- **`/films` 不再 307**：路由的 `validateSearch` 原先会补齐没带的默认参数，`/films` 因此被重定向到 `/films?page=1&video_type=&year=&region=`（带一串空查询串）。现在只回显请求里真带了的参数，`/films` 直达 200。

- **访客天气不再让访客等一秒**：冷启动实测 1.198 秒 —— 归属地与天气都是外部接口，串行等两个。现在归属地查询超时收短（3s → 1.5s）、天气请求超时收短（5s → 2.5s），天气缓存条目保留 6 小时（新鲜期 30 分钟）：过期后**先返回陈旧值并在后台刷新**，访客不必为一次外部调用等一秒，只有「第一次到达某个从未抓过的城市」才需要等。GeoIP 侧也补了失败缓存（60 秒）—— 成功结果仍缓存一天，失败只缓存一分钟，既压得住同一秒内的请求风暴，又不会把第三方的一次临时故障放大成持续故障。

- **axios 换成 fetch**：axios 整体进主 chunk（`index-B7_uREik.js` 540,296 B，自身约 5.2 万字节），而全站只用它做一次 JSON 请求。重写 `web/lib/api.ts` 改用 fetch，保留 axios 兼容的错误对象形状（`error.response.status` / `error.response.data` / `error.message`）—— 十几处调用点（评论提交、登录、验证码）靠这个读错误信息，改形状等于把提示全弄坏；401 刷新令牌重试的逻辑照旧。

- **admin 的分包配置改用 Rolldown 的 `codeSplitting`**：Vite 8 底层是 Rolldown，而 `rollupOptions.output.manualChunks` 是 Rollup 的 API，**Rolldown 不认它 —— 原来的配置被静默忽略，vendor 组从来没生效过**。现在改用 `output.codeSplitting.groups`，并且用包名精确匹配而不是 `id.includes("react")` 这种粗判（粗判会把 `react-hook-form` 划进 vendor）。前台 `app/start/vite.config.ts` 此前完全没有分包配置，现在与 admin 用同一套口径。

- **在线访客的轮询口径统一**：蔚蓝页脚原先每 30 秒拉一次**不带** `summary=1` 的全量 `/api/v1/online`（每次都要组装上百条访客记录），且页面在后台标签页也照跑。现在与山映一致：`?summary=1`、60 秒一轮、监听 `visibilityState`，不可见时不发请求。

- **头像域名补上 dns-prefetch**：首页头像分散在三个域名（img.ficor.net 48 处、weavatar.com 10 处、cravatar.cn 10 处），原先只有 img.ficor.net 有 preconnect，另两个每个访客都要现做 DNS + TLS。现在两个外部头像域名补 `dns-prefetch`；同时删掉了 `img.ficor.net` 那两条**字面量完全相同**的重复 preconnect（白费一次握手机会）。

- **`access_logs` 补上四个维度索引**：后台按浏览器 / 操作系统 / 设备类型 / 来源域名分组时全表扫，而这张表的行数会一直涨。四个索引补在 `db/client.ts` 的启动补列段（`create index if not exists`，重复执行无副作用）与 `schema.sql` 里。

- **全站的「减少动态效果」守卫合成一个尾块**：`globals.css` 里原先散着 11 个 `@media (prefers-reduced-motion: reduce)` 块，每加一处动效就要记得再补一个守卫，漏一处就漏一处。现在合成文件末尾的一个块 —— 放在末尾是有意的：守卫要盖住它前面所有动效规则，层叠顺序靠后才生效（合并前逐条核对过：每个守卫选择器的基础规则都在它前面，合并不改变任何一条的实际效果）。


### 修复

- **评论者网址没写协议头时，链接会跳到 /admin/… 之下**：访客在「网站」一栏只填 `imjiayin.com` 这种不带协议的域名，以前原样入库 —— 后台评论列表把它直接当 `<a href>`，浏览器按相对地址解析成 `https://ficor.net/admin/imjiayin.com`；前台走 `/go?url=…` 也 `new URL()` 失败（「缺少有效的跳转地址」）。生产库全量扫描 2,592 条带网址的评论，18 条是这种没协议头的（JiaYin / 莫良 2 条新评论，加上 初然忆 6、倦意 5、Jacky 2 等老评论），已统一补上 `https://`。修复分三层：共享的 `normalizeHttpUrl()`（`app/shared/safe-url.ts`，缺协议补 `https://`，只收 http/https，`javascript:` 等照旧拒）—— 公开评论提交时归一化、后台编辑时归一化、评论列表下发时兜底；`/go` 跳转页同样先归一化再解析；后台评论列表的 `AuthorLink` 用归一化后的地址渲染（不合法就不给链接）。新增测试：`app/start/test/safe-url.test.ts`（归一化 4 例）与 `app/start/test/go-redirect-target.test.ts`（3 例）。

- **部署链路：改了 `src/` 却没重建 `dist/` ＝ 改动根本没上线，现在会被直接拦下**：服务器上跑的是 `bun run app/start/src/backend/index.ts`，但那个文件只是**入口壳** —— 它 import 的是 `app/start/dist/server/server.js`（见 `src/backend/paths.ts` 的 `startServerEntry`）。TanStack Start 的路由 loader、`src/server/public-pages.ts`、`src/backend/services/*` 全都打进了这份 bundle，**真正处理 HTTP 的是编译产物，不是 `src/` 下的源码**。所以只要部署时带了 `--no-build`（只同步源码、复用已有 dist），源码里的改动就一行都不会生效。这个坑最难查的地方在于它**从服务器上看不出来**：磁盘上的源码是新的、进程是新的、配置是新的、单独在服务器上跑那段逻辑也正常 —— 唯一旧的是那份没人会去看的编译产物，排查时所有直觉检查都会给出「代码没问题」的结论。2026-12-14 就这么把「朋友圈动态摘要剥 HTML」漏在门外（源码里明明有 `stripHtml`，线上输出仍然带 `<p>`）。现在给 dist 加了构建戳：每次完整构建后把参与打包的源码指纹写进 `app/start/dist/.build-stamp`，`--no-build` 时重算指纹，对不上就**直接报错中止**，不再让旧 bundle 蒙混上线；`AGENT.md` §11 也补了「dist 就是线上的运行时」这一节。

- **朋友圈动态摘要不再把 HTML 源码当正文给访客看**：RSS 的 `description` 基本都是一段 HTML（`<p>…</p>` 之类），而朋友圈卡片是**按纯文本渲染**的 —— 以前 React 把标签转义成字面量，访客看到的就是一串「`<p>最近一个半月…</p>`」的源码。现在先剥掉标签、还原常见 HTML 实体（`&amp;` `&lt;` `&nbsp;` 等），再截断到 80 字；顺带把空白压成单空格（转义后的尖括号一个就要 6 个字节，剥掉既好看也省载荷）。实测线上 `/friends` 的 **234 条动态描述里 0 条含 HTML 标签**（改前 43 处 `<p>`）。

- **站点同步来源标识不再从公开接口外流**：`source_site_uuid` / `source_type` / `source_id` 三列（说明「这一条是从哪个站点同步来的」）在 posts / comments / metas / media / links 五张表上都有。评论侧早就按「匿名置空、管理员保留」处理过，内容侧却一直漏着 —— 审计实测公开文章接口 39 篇带 site uuid、评论接口 487/500 条带，友链与相册接口则是整行直出。现在补齐同一套口径（新增 `public-post-fields.ts` 的 `stripSiteOrigin`）：文章的列表与详情、分类标签（列表与单条）、友链、相册照片，匿名访客一律拿不到那三列，管理员照旧看得见。

- **公开文章接口改用字段白名单**：`GET /api/v1/posts` 以前是 `select p.*` 整行查出来再逐个 delete，于是正文、同步来源标识、embedding、AI 问答、SEO 字段、内部状态一起进了响应体。现在匿名访客走一份明确的白名单（id / title / slug / display_id / type / status / published_at / created_at / updated_at / cover_url / excerpt / ai_summary / comment_count / view_count / meta），管理员仍然整行取 —— 后台要看得见全部内部字段。

- **「访客主页」那条匿名接口不再全表排序**：`GET /api/v1/visitor?email=` 里算「沙发数」的那条查询，原写法是「把所有已通过评论按文章去重取最早一条，再筛邮箱」—— 全表扫 + 排序（生产库实测 2,311 行、**7.167 ms**），而这个接口是匿名的、可以被随便刷。现在先把范围收窄成「这个人评论过的那些文章」（走 `idx_comments_author_email`），再在这些文章里取最早一条：实测 **0.186 ms**，语义不变。

- **国家代码 `ID` 被映射成「印度」**：印尼的访客被统计成印度（`IN` 才是印度，`ID` 是印度尼西亚）。映射表已纠正，生产库里的历史脏行也一并订正 —— 「印度|ID」10 行（11 次访问）并入「印度尼西亚|ID」，国家维度里的 76 行空行（817 次访问 / 646 独立访客）合并到「未知」，**访问量与访客数守恒**。

- **匿名评论编辑不再认请求体里自报的 `visitor_id`**：路由以前把 `body.visitor_id` 当成「老访客身份」转发给服务，谁报对了这个值谁就能改那条评论。现在编辑只认**服务端签发的凭证**（HMAC 签名的 HttpOnly Cookie，绑定评论 id 与访客标识哈希），而凭证的签发点前移到评论创建时（以前只在编辑这条路上签，等于没人能拿到）。老访客的「自动放行」判据也从「自称的 visitor_id」改成「邮箱 + 服务端观测到的 IP 对得上」。

- **搜索结果页加上了 `noindex`**：`/search?q=xxx` 能生成无限多个变体，canonical 恒为 `/search`，以前既没有 `noindex` 也没有 `nofollow` —— 等于每个查询词都算一个可索引 URL。现在按 `noindex, follow`（页面不参与索引，但页面里的链接仍能被顺着爬走）。

- **蔚蓝的移动端目录抽屉关闭时不再能被键盘聚焦**：关闭态只有 `opacity: 0` + `pointer-events: none`，这两个都不阻止 Tab 聚焦 —— 抽屉里的链接在关闭状态下照样能 Tab 到，违反「`aria-hidden` 元素内不得含可聚焦元素」。现在关闭态加 `visibility: hidden`（与 `aria-hidden` 同步），并把淡出动画的时序补齐（淡出播完再隐藏，打开时立即可见）。

- **两条无限动画有了动效降级守卫**：`globals.css` 里的唱片自转（`.vinyl-spinning`）与仓库卡片转圈（`.github-repo-card__spinner`）在 `prefers-reduced-motion: reduce` 下仍在无限动画 —— 对前庭功能敏感的用户是实打实的不适。现在两条都在降级偏好下停止动画。

- **目录的 scroll spy 做了节流**：共享目录组件改成每次 scroll 事件对全部标题做 `getBoundingClientRect()`（蔚蓝收敛带来的回退），长文滚动会掉帧。现在用 `requestAnimationFrame` 合并触发，并缓存滚动位置与 active id —— 位置没变就不重算、不读布局。

- **天气组件不再每次渲染新建 3 个 `Intl.DateTimeFormat`**：现在走模块级缓存（键是 locale + 时区 + 选项，当前时间不进键）。

- **线上反代补上了 `header_up -CF-IPCountry`**：仓库模板里有，线上 Caddyfile 里没有 —— 访客自带一个 `CF-IPCountry` 头就能把任意国家码写进统计。现在只改 `ficor.net` 站点块（`blog.ficor.net` 的块由另一条运维链在动，没碰），改前用 `frankenphp validate` 校验过、改后经管理 API 热加载，回源 200。

- **journald 有了上限，PostgreSQL 的启动噪音不再刷屏**：日志目录原来一点上限都没有，已经涨到 213 MB，其中近一半是 PostgreSQL 启动时的 NOTICE（每次重启都把 create extension / add column 的「already exists, skipping」打进 journal）。现在 journald 限 200 MB / 保留 90 天，PostgreSQL 侧把 `client_min_messages` 调到 `warning`（NOTICE 不再发给客户端），历史日志已 vacuum 到 92 MB。

- **扩展包里带目录条目的 zip 不再被拒**：`zip -r` 生成的包天然带 `theme/` 这类目录条目，而路径安全判定把「文件名含空段」一律当成不安全 —— 于是 GitHub 下载的源码包传不上去。现在中央目录里名字以 `/` 结尾的条目识别为目录条目：先做路径安全校验再跳过不落盘（目录由文件自己带出来）；文件条目的校验一点没放松（`../`、绝对路径、盘符继续拒），目录条目也仍然计入条目数上限。

- **三处表单改成了真 `<form>`**：文章评论表单、说说评论弹窗、说说发布弹窗、三套友链申请表单以前都不是 form —— 回车不提交。非提交按钮统一补上 `type="button"`，提交按钮摘掉 `onClick` 改用 `type="submit"`，回车与点击走同一个 `onSubmit`（说说发布弹窗的 textarea 里回车发布、Shift+回车换行，中文输入法组字中不误触）。

- **生产发布目录里的 `.DS_Store` 不再进生产**：macOS 留下的文件跟业务无关，之前已经在发布目录里躺着了；现在部署收尾会清掉，rsync 也一直排除着。

- **CSP 把站点自有的统计脚本拦掉了（上线当天引入的线上回归）**：白名单里没有自建统计域名，注入的 `script.js` 被静默拦下不执行 —— 浏览器实测 `securitypolicyviolation` 报 `blockedURI: https://stats.ficor.net/script.js`、`effectiveDirective: script-src-elem`，`window.litestats` 与 `window.plost` 都是 `undefined`；统计库里的事件在应用重启那一刻起归零，而页面看起来完全正常，只是统计不涨。现在补上该域名（`script-src` + `connect-src`），并加了断言测试钉住 —— 漏一个域名等于每过一分钟就永久丢一段 PV。

- **公开页 `/dashboard` 的注水载荷里带着 20 个真实访客邮箱明文**：评论排行榜把 `email:` + 规范化邮箱当身份键，原样进 `entries[].key`，而 `/dashboard` 每页页脚都有链接，谁 curl 一次就能把最近访客的邮箱清单拖走。现在身份键改成**邮箱哈希**（Postgres 侧 `md5(lower(trim(...)))`，数据库这一侧不再产出明文键），归一化口径与原来完全一致（`A@x.com` 与 `a@x.com` 仍是同一个人）。文章评论、说说评论与评论列表的访客统计三处必须用同一个表达式 —— 那是「同一个人」的合并键，口径差一点榜单就会裂成两行，所以抽成一个函数由三处共用。前端零改动（只把 `item.key` 当 React key 用，从不渲染）。

- **搜索接口不再把整篇文章的每一个字段都发出去**：原先关键词分支是 `select * from posts`，单次响应 282,000 字节全文字段。现在改成显式字段白名单（id / title / slug / excerpt / cover_url / 三个时间戳），另给一段截断到 300 字符的正文片段 `content_snippet`；`source_site_uuid` 这类内部同步来源列不在白名单里。同时给 `GET /api/v1/search` 接上限流（20 次/10 分钟）—— 那条路径每次都打一次全表 `ilike`，还会顺带打一次付费的 embedding API。

- **评论接口不再下发内部溯源字段**：500 条评论里 487 条带着 `source_site_uuid`（形如 `acc0bee8-…`），那是「这条数据从哪个源站同步来」的内部标识，对访客没有意义，却是一份可反查本站同步拓扑的清单。匿名访客拿到的评论现在一并抹掉 `source_site_uuid` / `source_type` / `source_id`（管理员视图原样保留）。

- **`POST /api/v1/comments` 接上限流**：这个接口完全匿名（没有登录、没有验证码），此前完全没有频控，而每提交一条匿名评论要跑一次付费 AI 审核加三条通知，是全站最贵的公开写路径。现在按 IP 限流 5 次/10 分钟，限流排在最前面（任何数据库写入与 AI 调用之前）。

- **部署脚本同步后台升级单元的那一步不再有静默失败**：单元名以前写死 `utterlog-update.*`（用同一脚本部署第二套实例时会把主站的单元覆盖掉），请求文件路径用 `sed` 拼（`&` 会被展开成匹配文本、`|` 会把替换表达式拆断、空格会让 systemd 按空白切分 `PathExists` 的值、`%` 会触发 systemd 说明符展开），而且重定向到目标文件会**先创建并截断它** —— 渲染失败就把已装好的单元清空，部署还照样报「成功」。现在：单元名从服务器 `.env` 取（可被部署环境变量覆盖）并做字符白名单校验；路径用字面量替换（不走 `sed`）；渲染到临时文件 → `systemd-analyze verify` 通过 → 才落盘；单元同步失败时整个脚本以非零退出，不再只有一行 warn。

- **SSH 不再允许 root 用口令登录**：生产机 `PermitRootLogin yes` + `PasswordAuthentication yes` 暴露在公网 22 端口上，等于要在线扛爆破。现在改用 drop-in 配置关掉口令认证（`PermitRootLogin prohibit-password` + `PasswordAuthentication no`），root 的密钥授权保持不变 —— 这台机器上有 shell 的账号只有 root 一个，其余都是锁定或 nologin，所以关掉口令不影响任何服务与自动化。实测：新开的密钥连接正常，口令认证探测被拒（`Permission denied (publickey)`）。

- **说说评论的默认状态从「approved」改成「pending」**：生产库那列的默认值还是 `approved` —— 任何一处忘了显式写 `status` 的插入都会「发出去就公开」，绕过审核。生产库已改（历史 7 条 approved 数据不变，只是以后新插入默认 pending），`schema.sql` 与建表语句同步。

- **匿名可取的东西收紧了一轮**：①`GET /api/v1/options` 原先对任何访客返回 201 个键，实测吐出**微信 OpenID、Telegram 会话 id 与标题、站长与发信邮箱、SMTP 主机与账号、AI 系统提示词与数据权限、站点 UUID** —— 现在改成白名单（前台真正会读的那几十个键 + 社交与插件两个前缀族），实测这些键一个都不再出现；②**前台站点与后台 SPA 不再共用同一个 localStorage 键** —— 后台的 persist 键改成独立的 `utterlog-admin-auth`，公开站点上的任意脚本（自定义 head 代码、插件 hook、未净化 SVG）再也读不到后台那个 30 天有效的 refresh token；③**「登录即管理员」改掉** —— 原来只看有没有令牌、不看角色，任何一个普通账号登录后就能读全部草稿、待审评论、评论者的邮箱与原始 IP；现在一律按 `role === 'admin'` 判定。

- **说说评论不再「发出来就是公开的」**：生产库说说评论表的状态列默认值就是 `approved`，而插入时不指定状态 —— 于是说说下面的留言**落库即公开**，且没有验证码、没有频控、没有请求体上限（文章评论那三道闸一样都没有）。现在插入时显式写 `status='pending'`（进待审），接入频控，并给各匿名写接口配了额度（说说评论 10 次/10 分钟、匿名评论编辑 10 次、点赞 60 次、位置反查 20 次 —— 位置反查一次最多打三份计费地图接口）。限流从固定窗口改成滑动窗口，额度随时间一条条回来，不会「连发 10 条就被封十分钟」。

- **匿名评论编辑不再靠客户端自报身份**：归属凭证原先是请求里自报的 `visitor_id`（还随评论列表下发给作者本人），窗口是「发布后 60 秒」而不是「上次编辑后 60 秒」。现在改为服务端签发的凭证（HttpOnly Cookie），请求体上限 8KB。

- **点赞刷不起来了**：原先 cookie 缺失或不匹配就现造一个新 token，而点赞表的主键是 `(评论 id, token)` —— 新 token 就是新行，脚本可以无限刷。现在 cookie 里有 token 就必须用那个，同一 IP 对同一条评论做短窗口去重。

- **同步任务的状态不再匿名可读**：`GET /api/v1/sync/{平台}/任务/{id}/status` 原先没有任何校验，能读走源站清单、计数与错误信息。现在与同批写接口一样要求站点凭证。

- **博主徽标不能自己给自己挂**：说说评论原先用「邮箱相等」判定博主并写 `is_admin=true` —— 匿名用户填站长邮箱就能给自己挂博主徽标。现在只认服务端能验证的身份。

- **通知流会在令牌作废后自己断开**：SSE 连接原先只验令牌不比对版本号，登出或改密后旧令牌仍能开着流。现在比对令牌版本，并每分钟回查一次，令牌失效即断开。

- **发文章与草稿转发布改成了真事务**：发文章时的 advisory lock 原先在事务外调用（autocommit 下语句结束即释放），取号与插入是读后写 —— 两个并发发文章会算出同一个编号，主键冲突、文章丢失。草稿转发布是 4~5 步非事务操作，其中 4 条关系表更新各自吞掉错误 —— 任一步失败就留下重复文章或孤儿关系。现在整段进事务（抄同文件里已有的正确写法），错误不再被吞。

- **备份解锁失败不再把带锁的连接放回池**：解锁失败被吞掉之后，连接照常 `release()` 回池，于是它仍持着会话级 advisory lock —— 后面的备份会莫名其妙拿不到锁。现在解锁失败就销毁该连接，并把这次备份标记为失败。备份上传入口也补上了体积上限（256MB —— 本站自己的备份就有 126MB，卡在 50MB 会把「把备份传回来恢复」这条路堵死），解压补上绝对上限（条目数 / 单项 / 总量，按**实际写出字节**判定）。

- **访客伪造一个请求头就能把任意国家码写进统计**：地理信息取自 `CF-IPCountry` 等请求头，没有可信代理校验 —— 访客发一个 `CF-IPCountry: ZZ` 就能污染统计。现在默认**谁都不采信**，只有配了可信代理名单（`trusted_proxies`）的反代来的请求才采信；仓库的 Caddy 模板同步剥离 `CF-IPCountry`。国家维度的三套写法（实时上报 / GeoIP 补录 / 跑批）也统一成「固定名称 + 两位大写代码」。

- **`apple-touch-icon.png` 不再是每页必发的 404**：这个固定路径原先返回 404，响应体却是一整个 HTML 页面（34,948 字节）—— 每个页面都白发一次请求，还拿回一整个页面。现在用站点当前的 favicon/logo 现生成一张真的 180×180 PNG 并缓存落盘（同一套机制也把 favicon-16/32 与 android-chrome-192/512 补上了，PWA manifest 的图标不再空着）。实测线上现在返回 200 与一张真 PNG。

- **仓库里不再有生产坐标**：审计报告里写死的生产主机地址、已下线老主机与反代边缘 IP、SSH 私钥路径全部替换成占位说明；`scripts/local-deploy.sh` 里的默认值也去掉了（改成缺环境变量即退出，不猜）。

- **生产机 `/tmp` 里两份 11MB 的完整生产库导出与 137MB 的上传副本已清理**：那两份导出世界可读，含 AI 服务商的 api_key、用户密码哈希、2,314 条评论的邮箱与 IP。导出已移入 root 专属目录（保留作安全网），上传副本（与线上 uploads 重复）已删除，`/tmp` 从 290MB 降到 132MB，并加了 systemd-tmpfiles 规则：以后 `/tmp` 里的 `.sql` / `.dump` 与还原暂存目录超一天即清。

- **蔚蓝主题的两个无限动画有了动效降级守卫**：天气图标旋转与新消息抖动此前没有 `prefers-reduced-motion` 守卫（山映早就有通配守卫），现在照抄山映的写法补上，蔚蓝主题版本升到 2.1.3。

- **归档页的 hydration 不再对不上**：默认归档页在渲染期取当前时间做「N 小时前」，调用点没加 `suppressHydrationWarning`（山映的归档页早加了），现在补上。

- **main 上那 4 个躺了很久的失败测试修好了**：订阅时间线的两条（实现早就改成了「窗口内一次拉全量、跨源去重后内存分页」，测试还在断言旧的两条查询）、公开路由拓扑那条（测试清单里还留着已经并进关于页的 `/goods`）、评论脱敏那条（断言头像地址里必须有 `gravatar` —— 而 gravatar 已经从候选链里出去了）。整包服务端测试现在是 **539 通过 / 0 失败**。

- **联邦评论回调只解码不验签，而且「验签」是去攻击者自己的服务器问的**：联邦评论的验证逻辑是「拿 JWT 里对端**自填**的 iss，去对端服务器上的 /api/v1/federation/verify 问一句这令牌有效吗」。问题在于那个服务器可以是攻击者自己的 —— 他回一句 {"success":true,"data":{"valid":true}}，站点就以为对方验过了，把评论直接以「已通过」放上去，昵称、邮箱、主页全是编的。等于任何人都能冒充任何人，在本站文章下面发一条立即公开的评论。现在改成**本地验签**，只有两条路能过：①本站自己签发的令牌（管理员在后台签发，用本站密钥本地验签、issuer 必须是本站）—— 过了就等于「本站授权过这次发言」，直接公开；②对端用共享密钥（后台「设置 → 第三方服务 → 联邦」里的那把密钥）给请求签名 —— 签名把方法、路径、时间戳和请求体原文都算进去，10 分钟内有效、可防重放；对端可信，但它报上来的昵称邮箱主页仍是自报的，所以只落「待审」让站长过一眼。两条都不是就**直接拒绝**：不落库、不建通知、不写友链。同一批入口里还有一个从来没有任何鉴权的「联邦关注」入口（任何人 POST 一下就能往关注列表里插一行、往通知列表塞一条「XX 关注了你」，互关时还会插一条直接可见的友链），现在也走同一套签名校验；出站那一侧也跟着签名，两边要互通就得把联邦密钥配成同一个值，否则对端会拒收。**（后续按站点主人要求，联邦功能已整体下线删除，本条所述加固随之作废 —— 见「移除」段）**
- **匿名友链申请不限制链接协议，任何协议都能进库并在后台变成可点链接**：友链申请是完全匿名的接口 —— 没有登录、没有验证码，连频控都没有。提交的 url / rss_url / logo / avatar 会原样落库，再被后台与前台渲染成 `<a href>` 和 `<img src>`。原来的校验只是 zod 的 `.url()`，它只判断「是不是一个合法 URL」，**不判断协议**，于是 `javascript:`、`data:`、`vbscript:` 全都放行；logo 与 avatar 更是连 URL 格式都不要求（只有长度上限），任何字符串都能进来。这些值进库之后，后台在待审列表里点一下，就是在后台自己的 origin 上执行脚本，而后台的 access token 就明文躺在 localStorage 里。现在入库前统一走协议白名单：只收 http/https，logo 与 avatar 同样要过这一关（带用户名密码的地址也不收）；渲染期再兜一层，万一库里已经有历史脏数据，页面上也不会把它渲染成可点链接 —— 友链头像用的站内图标路径（/uploads/link-icons/…）照常显示，不受影响。顺带把这个接口一直缺的频率限制补上：每个 IP 10 分钟 5 次；请求体上限 8KB，边读边计数（不是读完再检查）。
- **axios 升级到 1.22.0，修掉一个「后台令牌会被送到攻击者手上」的缺陷**：axios 在 1.22.0 之前有一个 URL 拼接漏洞 —— 当 `baseURL` 只由斜杠组成时，路径里以反斜杠或制表符开头的部分会被浏览器当成协议相对地址，于是请求连同默认的 `Authorization: Bearer` 头一起发到攻击者自己的服务器，后台的登录令牌就这么泄露了（CVE-2026-144616）。本站两个 axios 实例的 `baseURL` 都是 `/api/v1`、不是斜杠独占，所以这条路径今天还没被真正触发（实测对照：斜杠独占的 baseURL 在旧版会跳到攻击者主机，新版落到本站；`/api/v1` 在新旧两版都落到本站）。但依赖本身就在受影响区间里，安全扫描天天报，且将来任何一处新增的斜杠独占 baseURL 都会立刻让它变成真的 —— 所以还是升。现在升到 1.22.0（官方修复：斜杠独占 baseURL 始终指向当前源），同时在根 `package.json` 加 `overrides` 把整棵依赖树的 axios 锁成同一个版本，不会再出现「两个地方各写一个版本号、装出来两份」的情况；另外清掉了 `node_modules` 里两份谁也没引用的旧副本（1.18.1 与 1.21.1），`proxy-from-env` 这个运行时依赖也跟着不再需要了。
- **备份传到云端时附件完全不打包，恢复之后文章和图片对不上**：附件要不要打进备份，以前看的是「**备份自己传到哪**」——备份到 S3/R2 就不带 uploads。但附件本来就在服务器本地磁盘上（数据库里每条媒体记录都指向 `/uploads/...`），这份备份一旦恢复到别处、或者磁盘出问题，文章、评论都回来了，图片却一张都没有，**而且没有任何报错**：数据库正常、页面正常，只是图全 404。现在判据改成「本地磁盘上有没有附件」——有就一定打进备份（备份传到哪不影响），没有说明附件在对象存储上，本来也不在磁盘里，没什么可打的。后台备份页那句「备份包含」改用后端给的同一个判据（不再按媒体存储驱动猜），并补了回归测试锁住「判据与备份目的地无关」这条规则。
- **恢复备份之后留下「一半新一半旧」的数据**：备份里没有的表（备份之后才建的）以前是原样保留恢复前的数据 —— 恢复完就是一半回到备份时点、一半还是旧的，两边对不上，而且没人会怀疑是恢复造成的（面板上的浏览量、访客数跟恢复出来的文章评论对不上）。现在改成跟着一起清空：恢复就是「回到备份时点」，不留半新半旧。被清空的是哪些表会在恢复结果里如实报出来，后台也会提示。
- **回调密钥没配的时候等于没设防，任何人都能往站点里塞东西**：联邦、微信、Telegram 三处回调的校验写法都是「配了密钥才校验」——密钥为空时整个判断被短路跳过，于是任何人 POST 一下就能往站长的通知列表里塞内容（联邦通知内容由对方随意构造）、能发文章、能通过网关给站长发消息。三处统一改成 **fail-closed**：未配置密钥直接拒（503），不匹配拒绝（403），比较一律走常量时间比较，避免按字符逐个试出来的时序差异。新装站点会自动生成一把联邦密钥，已有的站点在后台「设置 → 第三方服务 → 联邦」里填写即可。密钥从「可选」变成「必填」的同时，后台的说明文字与 Telegram 的 webhook 注册一并改掉：以前注册 webhook 时密钥为空就不带 `secret_token`，Telegram 投递时也就不带这个头，站点会拒收 —— 现在密钥为空直接拒绝注册并说明原因，密钥改动后要重新点一次「设置 Webhook」。
- **后台「退出登录」只是清了一下浏览器里的令牌，服务端不吊销**：退出、改密码、找回密码重置都没有让已签发的令牌失效，同一把 refresh token 在 30 天有效期内照样能换出新的 access token —— 别人捡到令牌就能继续用，「登出」只是个界面动作。现在用户表新增令牌版本号：登出 / 改密码 / 重置密码时 +1，之前签发的 access 与 refresh 令牌全部作废；老令牌没有版本号按 0 处理，升级不会把人踢下线。顺带修掉这条链路上一个更隐蔽的问题：点「登出」时请求本身是**不带令牌**的 —— 前端先发请求、再同步清掉本地令牌，而请求拦截器是异步执行的，等它跑到时令牌早没了，服务端收不到、自然也不会 +1，界面回到登录页、令牌却还在有效期内。现在登出请求显式带上令牌（后台与前台都改），服务端才真的收得到。同时去掉了后台**与前台**往 `document.cookie` 写的那份 `utterlog_access_token` —— 它没有 HttpOnly、没有 Secure，而且服务端从头到尾没读过（只有写没有读），纯粹是多开了一条泄露路径。
- **访客伪造一个请求头就能绕过全部 IP 限流**：站点把客户端 IP 取自 `EO-Client-IP`、`True-Client-IP`、`X-Real-IP`、`CF-Connecting-IP`、`X-Forwarded-For` 这几个头，而反代原样透传、也没有用真实对端 IP 盖回去 —— 于是访客自己带一个头就能把 IP 写成任意值。实测一次带 `EO-Client-IP` 的访问上报，访问日志里立刻多出一行伪造的 IP。后果是后台登录「10 次/分钟」、找回密码「5 次/分钟」的爆破限流形同虚设（每换一个伪造头就是一个新桶），评论垃圾阈值、IP 封禁、属地统计也一并失效。现在反代先把访客自带的这几个头摘掉，再用真实对端 IP 盖回去；仓库里的两份 Caddy 模板同步改好，并加了回归测试锁住。现网配置改动前已备份，热加载后实测：伪造头不再被采信，真实访客 IP 照常记录。
- **sitemap 里有 4 条必然 404 的死链**：`/goods` 的独立页面早已下线（好物板块并进了关于页），但 sitemap 的静态路径列表里还留着它；另有 3 个「下面一篇文章都没有」的标签也被写进了 sitemap，而标签页取不到文章就是 404 —— 搜索引擎抓一次扣一次分。现在 `/goods` 从 sitemap 里摘掉，标签与分类只收 `count > 0` 的，新增回归测试 `sitemap-urls.test.ts`。
- **Azure 与 Renascent 两个主题改了样式却没升版本号，老访客一直看着旧样式**：主题样式表是以 `/themes/<主题>/styles.css?v=<版本号>` 加载的，而带 `?v=` 的响应是「一年 immutable」。2026-12-06 那次改动动了共享的 `_base/blog-components.css`，Azure 与 Renascent 两个主题的展开结果跟着变了（同步时连带重写了产物），但两个 `theme.json` 的版本号都没升 —— URL 没变，2026-12-06 之前来过的人就一直拿到旧样式，硬刷新也没用。现在 Azure 升到 2.1.1、Renascent 升到 2.0.11，并在同步脚本里加了断言：样式内容变了而版本号没升就直接构建失败，把「改了 CSS 必须升版本号」从口头约定变成构建期硬拦截。

- **文章编号重排后，正文里的站内链接会指到别的文章**：文章编号（`display_id`）改成按发布顺序的连续序号后，正文里手写的 `/archives/<编号>` 链接还指着重排前的那个号 —— 〈年中记〉里的「《也说圈子》」点进去变成了《食粽祈福，挂艾安康》，〈节日快乐〉里的「《节日》」点进去变成了《静态博客之路》。更麻烦的是，以后每发一篇新文章都会触发重排、后面文章的编号整体顺移，正文里的链接会被反复打断。现在编号重排时会在同一个事务里，把正文、摘要、评论、说说里的站内编号链接一起改成新编号；只认本站域名，外站同样用 `/archives/<数字>` 的路径（`90zm.net/archives/1028`、`lilog.cn/archives/1157`）不会被误改。

- **后台设置页的输入框被浏览器自动填充误填**：设置页里「网关地址」「共享密钥」「Bot Token」「Webhook Secret」「API Key」这类输入框没有关掉浏览器的自动填充，Chrome 会拿已保存的邮箱和密码往里填 —— 一次保存就把登录邮箱写进了「网关地址」、把后台密码写进了「共享密钥」，并把两者明文存进数据库。现在所有设置项输入框都关闭自动填充（密码类用 `new-password`），浏览器不会再替你填，也不会把填进去的值当成新密码存起来。

- **首页与页脚的「总字数」长期偏低**：站点把每篇文章的字数存在 `posts.word_count` 里，首页/页脚/控制面板的总字数都是把这列加起来。但凡是**不经过后台编辑器**写正文的路径（WordPress 同步导入、同步任务重写正文、导入接口）都没有同步更新这一列 —— 正文早就换成完整版了，字数还停在导入时那份短内容的水平。实测线上 69 篇文章里有 60 篇的 `word_count` 是陈旧的，总字数因此少了将近四成（24,561 → 63,393）。现在把字数算法统一成一份（中文按字、英文按词，与 WordPress 原主题 `footer_content_stats` 同口径），所有写正文的路径都跟着重算，存量数据也已按正文重新统计。

- **ShanYing 控制面板的日期顺序与站点其他页面不一致**：站点控制面板（`/dashboard`）「最新文章」「热门阅读」两栏的日期显示为「日-月」（如 `09-12`），与归档页、文章列表的「月/日」顺序相反，容易被误读。现在统一为「月/日」（如 `12/09`）；文章页与首页列表里的年月日也一并改为「年-月-日」（如 `2026.12.09`）。
- **评论分页当前页按钮对比度不足**：分页的高亮按钮（当前页）原先固定用白字，压在主题强调色上时看不清——深色模式下的荧光绿强调色尤其明显（白字对比度约 1.9:1）。现在改为使用主题提供的「强调色背景文字色」令牌 `--color-primary-text`：ShanYing 暗色用深字配荧光绿、亮色用白字配蔚蓝；Glaze 用釉色板自带的 `--glaze-button-text`；Whono、Robes、Ember 同样按各自强调色补齐了对应取值。
- **ShanYing 首页下滚后导航出现横向滚动条、菜单项被裁掉**：页面往下滚动后，头部胶囊会收窄 100px（1000 → 900）。头部是「站名严格居中」的三列等宽布局，左右两列各只分到一半宽度，导航列因此从 412px 被压到 373.5px，8 个菜单项放不下，最后一项「历史」被裁掉，并在胶囊下沿顶出一条横向滚动条。现在把收窄幅度改成 40px、导航项内边距从 10px 收到 8px（901–1000px 再收到 6px 并降到 13px 字号），8 项一次全部露出；横向滚动条外观同时隐藏，极端窄屏时内容仍可横向滚动，不会再冒出那条难看的横条。
- **FreshRSS 等阅读器加不上本站 RSS**：`/feed` 与 `/atom.xml` 同一个地址要同时服务浏览器（HTML 预览页）和阅读器（XML 本体），此前只用「Accept 里是否出现 text/html」来判断。FreshRSS / SimplePie 的默认 Accept 是 `application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.8, text/xml;q=0.8, text/html;q=0.7, …`，text/html 只排到 q=0.7（明确排在 RSS 之后），却被误判成浏览器请求，阅读器拿到的是 HTML 预览页；它随后做自动发现，页面里又没有 `<link rel="alternate" type="application/rss+xml">`，于是报「A feed could not be found at `https://ficor.net/feed`; the status code is `200` and content-type is `text/html; charset=utf-8`」。现在改为按 q 值比较：只有 text/html 的 q 严格高于所有 XML 类型时才返回预览页，阅读器一律拿到 XML 本体；同时给 HTML 预览页补上 RSS 与 Atom 的 alternate 声明，自动发现也能兜住。新增回归测试 `feed-accept-negotiation.test.ts`。

- **蔚蓝主题副本里的客户端 UA 解析删除**：蔚蓝那份评论列表副本里有一整套 `parseUA`（从 UA 串里正则抠系统与浏览器名，还带 Chromium 冻结版本号、Ubuntu、Windows 10/11 的分支判断）。后端早就改成下发解析好的 `os_name` / `browser_name` 并把 UA 整串剥掉（原始 UA 含精确到版本的系统与设备信息，不该公开），这段代码拿不到任何数据 —— 随副本收敛一并删掉。

- **匿名评论的归属密钥不再有写死的兜底常量**：`ownerSecret()` 在 `JWT_SECRET` 没配时回退到源码里写死的 `'utterlog-comment-owner'` —— 等于把签名密钥公开给所有读到源码的人，任何人都能伪造出别人的评论编辑凭证。生产环境本来就有 `assertSecureConfig` 挡着，但「兜底即漏洞」这种写法必须改掉：现在开发与测试环境用**进程级随机值**代替常量。

- **点赞去重表有了硬上限**：去重表原先的清理逻辑是「不到 2000 条就不清理」—— 一旦塞满 2000 条**全是新鲜的**记录，清理一次也不会触发，表就无限涨下去。而点赞接口不需要鉴权就能调，这是个把内存撑爆的口子。现在清理后仍超上限就丢最老的（Map 按插入顺序迭代，最早写入的排在最前），稳态上限就是那条硬线。

- **批量操作不再静默截断评论**：后台「按状态批量操作」原先 `limit 5000` 截断 —— 库里有一万条待审评论时，点「全部通过」只处理前五千条，界面却显示成全部成功。现在多取一条用来探测是否超限，超了直接报错，让操作者明确知道一次处理不完，而不是拿到一个残缺的结果。

- **日志列表不再下发未脱敏的访客 IP**：`analyticsLogs` 原先是 `select *`，把 `ip`（未脱敏）、完整 `user_agent` 和 `fingerprint` 三样访客可关联标识整行送到管理后台 —— 而后台页面显示的本来就是 `ip_masked`，这三列根本没人用。现在改成显式列白名单：ip 只给脱敏值，user_agent 与 fingerprint 不下发。

- **装 Bun 不再执行「未固定版本的远端脚本」**：`scripts/deploy.sh` 原来是 `curl -fsSL https://bun.sh/install | bash` —— 以 root 身份执行 bun.sh 上当下那份内容，既没有版本约束也没有完整性校验，那边改一行这边就是 root 直接跑。现在改成：下载固定版本（`UTTERLOG_BUN_VERSION`，默认 1.4.5）的发布包，同时下载同一 release 的 `SHASUMS256.txt`，**校验 sha256 之后才解压安装**，对不上直接中止。

- **`.git` 不再交给服务用户**：部署与升级脚本原先都是 `chown -R "$APP_USER:$APP_GROUP" "$ROOT"` —— 整个安装根（含 `.git`、`.env`、`node_modules`）递归交给服务用户。服务用户能写 `.git` 就等于能往 `.git/hooks` 里塞东西，下一次以 root 跑的 git 操作会把它当钩子执行。现在 `.git` 与 `.env` 排除在外（`.env` 改成 root:服务组 640），更新流程里的 git 操作也一并改成以 root 跑 —— `git worktree add` / `reset` / `merge` / `checkout` 都不再是服务用户身份，构建目录建完再 chown 给服务用户。

- **后台不再静默吞掉错误**：`app/admin/src` 原有 25 处空 `catch {}` 与 16 处 `.catch(() => {})` —— 后台改了设置前台没变是最难查的一类。现在全部清零：用户可感知的失败走 toast 提示，后台轮询与辅助指标记 `console.error` 并写明为什么可以静默，解析类给出显式回退值与理由注释。`revalidateCache()` 改成 `async`，检查 `response.ok`，失败要能被用户看见；revalidate 的路径从 `['/', '/about']` 扩成真正依赖站点设置的那批公开页面。

- **顶栏按钮有了焦点环**：蔚蓝主题的 `.azure-header-button:focus-visible` 与 `:hover` / `:open` 合并写在同一条里，`outline: none` 把键盘用户的焦点指示一起去掉了。现在 `:focus-visible` 单独声明（2px outline + offset，用主题主色），不再被 hover 规则覆盖。

- **移动端安全区终于拿得到数值**：viewport meta 全仓只有一处，原先是 `width=device-width, initial-scale=1` —— 缺 `viewport-fit=cover`，导致全站 `env(safe-area-inset-*)` 恒为 0，底部固定元素（山映的阅读工具条与返回顶部、说说页底栏）在带底部指示条的 iPhone 上会被系统指示条压住。现在补上 `viewport-fit=cover`，并把各处底部固定元素的底距改成 `calc(原值 + env(safe-area-inset-bottom, 0px))`。

- **CI 里的测试失败以前根本不会让 CI 变红**：三个测试步骤都写成 `bun run test:server 2>&1 | tee 日志`，而 GitHub Actions 默认的 shell 是 `bash -e`（**没有 pipefail**）—— 管道的退出码取的是 `tee` 的 0，测试挂了步骤照样报成功。实测过一次完整运行：服务端测试 635 通过 / 13 跳过 / **1 失败**、备份恢复测试 **1 失败**、升级回滚脚本直接报错，整条 CI 却显示全绿。现在整个 job 改用带 pipefail 的 `shell: bash`，测试挂了就是红。

- **选项写入多传了一个参数，PostgreSQL 直接不认**：`saveOption` 的 SQL 只用到 `$1..$3`，参数数组却传了 4 个值。多出来的那个 `$4` 没有任何上下文可推断类型，PostgreSQL 在解析阶段就报「could not determine data type of parameter $4」。这条路径是备份状态、安装向导、Telegram 日报、插件开关的共同出口 —— 也就是说这些操作在数据库侧**一直是失败的**（备份状态写不进去、安装向导的设置存不下）。现在参数个数跟占位符对齐了。

- **后台「一键升级」在生产上也是坏的**：升级脚本里 `APP_GROUP`（服务用户的主组）定义在脚本后半段，而前半段建暂存目录时已经在用它 chown 了 —— 脚本开头是 `set -u`，用到一个还没定义的变量就当场中断，整个升级失败，日志里只有一句「APP_GROUP: unbound variable」。这是上一轮改造把 git 操作改成 root 之后落下的位置问题。现在这行定义挪到脚本开头（所有使用点之前），并在升级脚本的测试里跑通了「升级 → 健康检查不过 → 回滚 → 再升级」整条路径。

- **CI 的测试角色不再要超级用户权限**：CI 里把测试角色建成 `superuser`，理由是「pgvector 不是 trusted 扩展，只有超级用户能建」—— 但备份恢复测试恰恰断言了当前角色**不能**是超级用户（`rolsuper` 必须是 false，模拟生产里应用连库角色的真实权限），两边直接打架。测试角色保持普通权限，两边就对上了。

- **「全新安装」不再要求超级用户权限**：应用装到空库上时跑的是 `app/start/assets/schema.sql`，而这份文件里混进了 pg_dump 的「先 DROP 再 CREATE」清理语句（49 条 DROP TABLE、123 条 DROP INDEX、39 条 DROP SEQUENCE、127 条 ALTER … DROP CONSTRAINT/DEFAULT、2 条 DROP EXTENSION）。它删掉 pgvector 之后再重建 —— pgvector 不是 trusted 扩展，**只有超级用户能重建**，于是「装库」这条路被抬到了超级用户级别，生产上的应用角色也就只能是超级用户。这份文件被重新生成过一次（把上游 v3.0.0 的纯 CREATE 版本换成了带清理语句的版本），当时没人发现：备份恢复测试的「装到一半失败要原样回滚」从此失效（它本来是按纯 CREATE 写的），而 CI 又把失败吞了，所以两个问题一起藏了几个月。现在按上游的形态把清理语句剥掉（表、索引、约束、序列一条不少），并加了静态守卫防止再被生成回来；dump 脚本也加了同样的过滤。

- **CI 以前根本不会自动跑**：这个仓库是 utterlog/utterlog 的 fork，从建仓那天起 `actions/runs` 就是 0 —— 推了几十次 main，一次都没建出过运行记录。工作流在册、状态是 active、仓库 Actions 权限是开的、没有规则集也没有分支保护、推的是账号密钥而不是 deploy key、账号其它仓库的 CI 都跑得好好的（配额没满）。手动触发能建出运行，但推代码不行。定位到的原因是**工作流注册停在了建仓那一刻**：GitHub 从没按当前 main 的内容重新登记过这个 fork 的工作流目录，于是 push 事件不被评估。新增一个工作流文件后 GitHub 重新登记了整个目录，push 触发立刻就正常了（同一批推送里 CI 与探针一起被触发）。

- **换 IP 的老访客不用再重新排审核了**：「老访客自动放行」以前判「邮箱 + 服务端看到的 IP 都一样」。第五轮审计把客户端自报的 visitor_id 从证据里去掉之后，只剩 IP 一条路 —— 移动网络换基站、宽带重拨、换个网络环境回来，这些老读者每次都要重新排队（生产库 183 个已通过邮箱里，107 个用过不止一个 IP；近 10 天有 18 个访客换过 IP）。现在改成「邮箱对上 +（同 IP **或**访客标识的签名一致）」：访客标识是浏览器 localStorage 里的 UUID，客户端自报，所以不直接比明文，而是复用评论归属凭证那套 HMAC —— 服务端取回这个邮箱已通过的评论候选行，逐个比签名，明文不参与比较，SQL 里也不会出现「拿客户端自报值直接比库」的写法。两条路都要求邮箱同时对上：只知道访客标识、邮箱随便填是不够的。

- **公开的「当前在线」不再外发访客标识原值**：页脚那个在线访客面板（`/api/v1/online`）原来把 `visitor_id` 原样返回给任何访客。访客标识既然当起了「还是那个浏览器」的凭据，原样挂到公网上等于把别人的钥匙发出去 —— 现在对外只给它的公开别名（同一个访客每次拿到同一个别名，外面的人推不出原值），完整 IP 照旧只给脱敏值，正在看的页面路径照旧不给。

- **部署脚本有两处会让后台「一键升级」直接失败**：一是远端脚本块里把本地的变量写成了让远端展开，远端带 `set -u` 又没有这个变量 —— 一展开就是「unbound variable」，整个远端块在这一行中断，后面的属主还原根本没跑；二是 rsync 用 `-a` 会把开发机的属主原样搬到服务器上，开发机是 macOS、文件属主是 uid 501，服务器上根本没有这个用户，那些文件就成了谁也动不了的 `501:staff`。两者叠加的结果是：升级换产物时 `mv` 报 Permission denied、升级失败。现在远端不再展开本地变量，rsync 一律 `--no-owner --no-group`，属主交给后面几条明确的 chown。这次失败反过来验证了自动回退在生产上是有效的：换产物失败后脚本把上一版换回去，站点当场恢复。

- **服务器上的工作树不再一直脏着**：主题样式的预压缩变体（`styles.css.gz`）在开发机与服务器上各生成一次，而 gzip 头里那个「操作系统」字节不一样（macOS 写 0x13、Linux 写 0x03）—— 内容明明一样，git 判成二进制变更。于是服务器上的工作树每次部署后都显示这两个文件被改过，git 账本也就对不上 HEAD，升级脚本每跑一次都要先把工作树 reset 一遍。现在这个字节固定成 255（未知），两边生成的字节完全一致，仓库里那两个 `.gz` 也按新字节重新生成并提交。

- **服务器上的 git 账本跟上部署的内容了**：部署走的是 rsync 同步本地工作树，服务器上从不执行 git —— 于是它的 HEAD 一直停在很早的提交（实测停在 b051a69，工作树却已经是当天的新代码，165 个文件对不上）。这份账本不准，服务器上的「一键升级」就会算错起点：那个脚本先把工作树还原到 HEAD 记着的提交、再快进到新版本，起点错了，中间那一步等于把线上代码退回旧版。现在部署脚本在同步完之后会把服务器的 HEAD 对齐到本次部署的提交（本地受跟踪内容与 HEAD 不一致时跳过 —— 脏树没有对应的提交，硬同步只是写成一份假账），顺带把 `.git` 收回 root：服务用户能写 `.git` 就等于能往 `.git/hooks` 里塞东西，而一键升级正是以 root 跑 git 的。

- **升级脚本退出后锁没放干净，下一次升级被自己的残留锁挡住**：升级锁是靠 `exec 9>` + `flock -n 9` 持有的，本来靠「进程退出、fd 自动关闭」释放。但脚本退出前还会拉起后台进程（systemd 起的站点进程，以及测试里替身 systemctl 起的服务进程），它们**继承了这个 fd** —— 同一个打开的文件描述被父子进程共用，锁就一直被占着。紧接着的下一次升级于是报「Another Utterlog update is already running.」，而上一轮升级明明已经退出了。现在退出时显式 `flock -u 9` 解锁。

- **升级回滚测试测「上一个提交」，不再测两代前的 v1.6.0**：升级回滚这条路上有个补不上的缺口 —— **自动回退只回退代码，不回退数据库**。v1.6.0 的启动迁移里有 `alter table ul_followers add column ...`，而当前版本启动时会清理老表（`drop table if exists ul_followers` 等 7 张），升级一成功旧表就没了，回退到 v1.6.0 时代码起不来。这不是脚本的锅，是「回退不还原数据库」这个设计缺口在跨代跳跃上的必然结果；而跨代跳跃这条路本来也不该再走（生产早已在 v3.0.0 之上，后面的升级都是增量式的，回退正常工作）。继续拿 v1.6.0 测，只是反复撞一堵拆不掉的墙。现在「上一版」默认取**上一个提交** —— 生产发布目录里放的就是上一个提交的代码，这才是升级脚本在生产上真正遇到的情形；并且测试装库前先把 public schema 清空，测试可以重复跑。跨代回退这条缺口单独记在任务清单里，不在这轮假装修掉。

- **升级回滚测试不再找不到「上一版」**：这个测试要拿上一版的代码来跑，脚本原先写的是 `export UPDATE_TEST_LEGACY="$(git rev-list -1 v1.6.0)"` —— `export` 会把命令替换的退出码吃掉，tag 不在时脚本不报错，只是带着空提交号继续跑，最后在 clone 那一步炸出一条对不上真正原因的报错。而 CI 的 checkout 默认 `fetch-tags: false`，fork 远端又没有任何 tag，所以那一步永远拿不到。现在改成先解析再导出：本地有就用本地，没有就显式去上游把那个 tag 取回来，取不到就明确失败并说清怎么配。

- **macOS 上的农历日显示错了**：山映主题天气卡片上的农历，代码把 ICU 返回的「日」直接 `Number()` 解析。但 ICU 对农历日的返回有两种形态：macOS 自带的 ICU 给汉字（"初五"），Linux 给数字（"5"）。`Number("初五")` 是 NaN，于是 macOS 上会一路落到兜底分支，**把初五显示成三十**。现在两种形态都认，数字照旧换算、汉字直接用。顺带把那条只认「冬月」一个别名的断言改成月份与日都断言 —— 农历月名本来就随 ICU 版本变化（macOS「冬月」、Linux「十一月」），锁死别名等于给跨平台埋雷。

- **「一键升级」在生产上每次都回退，升级这条路等于不通**：升级脚本换完产物会拿「运行中的代码对应哪个提交」跟目标提交比对（`/api/v1/health` 的 `commit` 字段），比对不上就判失败、2 分钟后自动回退。而这个提交号原本是应用启动时自己跑 `git rev-parse HEAD` 得到的 —— 生产上的 `.git` 归 root:root（服务用户能写 `.git` 就等于能往 `.git/hooks` 里塞东西），git 于是报「detected dubious ownership in repository at ...」并拒绝读，提交号**永远是空串**。空串跟任何提交号都对不上，于是每一次升级都走到超时与回退：09:15 那次真实升级就是这样失败的（构建、校验都过了，卡在健康检查）。现在提交号改由发布流程写进安装目录的 `.runtime/release.commit`，应用启动时直接读这个文件，不再依赖运行时能不能读 `.git`；升级脚本在换产物前写新提交号、回退时改回旧提交号，部署脚本在同步完源码后写本次部署的提交号（本地工作树是脏的、部署的内容不对应任何提交时写空串 —— 宁可报「不知道」，也不报一个对不上的提交号）。

- **回退之后的校验更严了，但不再因为健康接口坏掉就误判「回退未完成」**：回退路径现在按提交号校验 —— 跑的是上一版，站点报的提交号就该是上一版；提交号没验上时退回只验「站点是否恢复」，因为健康接口整个坏掉的时候，线上明明已经回到上一版却报一个让人以为要手工救场的结论，比真实情况更糟。升级成功路径的校验不变（那里必须确认跑的就是新版本）。

- **升级留下的上一版快照不再越堆越多**：每次升级都把整份产物（node_modules 加 dist，几百 MB）存一份到 `.runtime/previous.*`，而清理只在升级成功时做 —— 连续几次失败就留下好几份。现在回退成功时也清理，只留最近一份。

- **「一键升级」在生产上真跑通了**：三轮真实运行的结果一次比一次清楚 —— 09:15 那次升级换完产物后卡在健康检查（2 分钟后自动回退，站点当场恢复），根因就是上面那条「应用读不到提交号」；修完之后 09:28 那次又停在了「构建和验证」这一步：升级流程会在服务器上跑整套测试，而我新加的那条测试把来源写死了（服务器带着 `UTTERLOG_INSTALL_DIR` 跑测试，临时目录里的断言被环境里真目录盖过去），于是升级在动线上代码之前就停了 —— `result=failed`，线上没被动；把来源改成显式指定之后，09:31 那次一路走完：构建、验证、换产物、重启、健康检查，「当前源码 [08c72947]」「成功 [TASK-END]」，`result=updated`。事后核对：服务器 HEAD 从 d0601ada 前进到 08c72947、工作树干净、`.runtime/release.commit` 与目标提交一致、`/api/v1/health` 的 `commit` 字段报的正是 08c72947（从外网域名回源实测同样如此），首页 200 / TTFB 0.104s、后台 200、`.runtime` 里只剩最新一份上一版快照。随后又跑一轮，把服务器快进到 main 的最新提交（8ad131ee），结果仍是 `updated`：服务器 HEAD 与 origin/main 一致、工作树干净、外网回源 `/api/v1/health` 报的正是 8ad131ee，首页 200 / TTFB 0.104s。


- **文章页的「上一篇 / 下一篇」跳错文章**：全站 138 条上下篇链接里有 **71 条落到别的文章上**（还有一条直接 404），根因有两个，都已修：
  - **链接拼错**：navigation 接口只返回了数据库主键，前端拼永久链接（本站是 `/archives/%display_id%`）时只能退回用主键，而主键跟对外编号不是一回事（草稿占负数号、留言板占 0、迁移时重排过），70 篇文章里只有 34 篇的主键刚好等于编号，其余的拼出来都指向不相干的文章。现在接口把对外编号一起返回，链接按编号拼。
  - **邻居挑错（少 8 小时）**：`published_at` 是 timestamp without time zone（站点墙上时间），postgres.js 读它时当成一个时刻（进程时区，线上 Asia/Shanghai），再当参数传回 PostgreSQL 时又按会话时区（线上 Etc/UTC）折算 —— 一来一回少了 8 小时，基准比真实发布时间早，跟它前后脚发布的那篇被当成「更晚」排除掉：上一篇跨过一篇，下一篇反而跳回那一篇。线上实测 70 篇文章里有 3 篇的上下篇各差一位。现在整条比较留在 SQL 里做（CTE 取基准时间，主键作第二排序位），不再让时间戳出库再回库。
  测试：新增 `app/start/test/post-navigation-permalink.test.ts`（4 例，桩数据库只把 SQL 真查出来的列交回去 —— 少查一列就会失败）与 `app/start/test/post-navigation-neighbours.integration.test.ts`（4 例，真落库，三篇只差两秒 —— 修复前 4 例全红）。生产上逐篇复测 138 条：全部指向正确的邻居、页面全部可打开。

- **文章页「再读一篇」那五个标签页一直是空的**：共享组件读的是接口返回的 related / random / popular / category / feeds 五组数据，而 navigation 接口只返回 prev / next —— 五个计数全是 0，整个区块（标签栏 + 卡片网格）根本不渲染：山映主题只剩一个标题头，Azure 主题文章页底部同样空着。现在接口把这五组都给出来：**相关文章**按「跟当前文章同分类或同标签」挑，共享关系多的排前面（按发布时间排的话每篇看到的都是最近几篇，那是「最新文章」而不是「相关文章」）；**分类文章**给同分类的那些；**随机文章**随机取；**热门文章**按阅读量；**友链更新**合并站内 RSS 订阅与外部聚合源两个来源、按链接去重后打散取 5 条。每一篇都带对外编号（拼永久链接要用）与分类标签，卡片上的分类角标才对得上。新增 `app/start/test/post-navigation-tabs.integration.test.ts`（5 例，真落库）。

### 移除

- **push 触发探针工作流删掉了**：定位「CI 从来不跑」时加过一个几秒钟跑完的探针工作流 —— 新增工作流文件迫使 GitHub 重新登记这个 fork 的整个工作流目录，push 触发当场就恢复了。触发链既然已经通了，探针就没有存在价值了：它和 CI 一样是 push 触发的，触发真要是断了，探针和 CI 一起不响，它探测不到任何额外的东西。留着只是每次推送多跑一个空作业。

- **四季图的 4 张 `-600` 缩略图删掉了（318 KB）**：它们的注释还写着「供 Hero 的照片堆与分类台的分类标签图使用」，但那两处早就改用 `scenes/` 里的场景图了 —— 全仓搜下来，`seasonThumbUrl()` 这个唯一的引用函数**没有任何调用方**，4 个文件（4 个季节各一张，约 74~86 KB）纯属躺在磁盘上的死重。连函数一起删掉。

- **主题清单里的 `features` 数组删掉了**：蔚蓝宣称 `darkMode`、山映宣称 `dark_mode`，但这个数组**全仓没有任何消费方** —— 蔚蓝主题里一处暗色实现都没有（`grep -c "dark"` 为 0），山映的暗色是 CSS 里 6 处 `prefers-color-scheme` 兜底，跟这个数组无关。一个没人读、还写着假话的字段，留着只会误导下一个人。`adminPanels` 保留 —— 那个后台真的在用（决定显示哪些设置 tab）。

- **`schema.sql` 里的 `migrations` 死表删掉了**：全仓引用数为 0（连迁移机制本身都不存在），只在这份 pg_dump 风格的建库脚本里留着一张表和它的序列。生产库里其实根本没有这张表。

- **695 行死代码删除**：全仓按 import specifier 扫过（含动态 `import()` 与字符串路径引用）、确认零引用的 6 个文件一并删掉 —— `web/components/blog/classic/PostNavigation.tsx`(324 行)、`classic/TableOfContents.tsx`(147)、`blog/Avatar.tsx`(76)、`blog/useReaderScrollReveal.ts`(59)、`lib/use-mini-music.ts`(59)、`lib/blog-api.ts`(30)。删前扫一遍、删后再扫一遍。

- **访客邮箱明文不再出现在公开载荷里**：评论排行榜与评论列表的身份键原来是 `email:` + 规范化邮箱，现在统一换成哈希（见「修复」段）。这是本轮唯一一处「从前端可见变成不可见」的移除 —— 前端本来也只用它当 React key，不渲染内容，所以页面表现不变。



- **联邦（federation）功能整体下线**：站点之间的联邦互相关注、联邦评论回调、联邦通知回调这一整套功能不再保留，相关代码、接口与数据表一并删除。删掉的东西：6 个接口文件（联邦关注 / 元数据 / 令牌 / 校验 / 通知回调 / 联邦评论）与后端约 290 行联邦实现（签发与校验联邦令牌、接收联邦评论、接收联邦通知、发起与取消对端关注、读取对端站点信息等），后台「设置 → 第三方服务 → 联邦」里的密钥配置项、通知中心里的联邦通知类型、Telegram 与微信的「新关注通知」推送及每日报告里的「联邦关注者」一行，新建站点时也不再自动生成联邦密钥。数据库里三张联邦专用的表（关注关系、联邦令牌、对端用户映射）随迁移删除，删前已整表备份到服务器的备份目录。**站点评论功能不受影响**：另有一套「通行密钥」（utterlog passport）机制仍在使用 —— 它是向 id.utterlog.com 换取已验证身份的那套单点登录，访客用它发评论可以直接通过待审，与联邦回调不是同一件事，因此原样保留（原先混用的错误类名也一并改成了 PassportServiceError）。

- **六套内置主题下线，只留 Azure 与山映**：Aurelia（琉璃）、Ember、Glaze、Renascent、Robes、Whono 六套内置主题从仓库里整体移除 —— 主题源码（249 个文件）、`public/themes/` 下的样式产物、可分发的主题包（Ember 与 Glaze 两个目录加两个 zip）、生成样式用的两个上游 CSS 抓取脚本，以及四个专属后台设置面板（琉璃主色 / Glaze 外观 / Renascent 首页 Hero / Robes 站内公告）都一并删掉，约 14.6 万行代码消失。随之收窄的还有主题注册表、后台「主题」页的四个设置面板、说说页的两套列数计算（Whono 双栏与琉璃竖栏）、根元素上的琉璃主色分支。**访客不会看到破图**：主题名认不出来时照旧回落到默认主题（蔚蓝），访客本地存着的旧主题名不会渲染出空白页。样式表内容变了就升了版本号（蔚蓝 2.1.1 → 2.1.2，山映 1.3.69 → 1.3.70），否则老访客会一直拿旧 CSS。顺带修掉一个一直存在的小毛病：后台主题列表按目录枚举，把 `_base` 这个共享基线目录也当成一个可切换主题列了出来，列表里凭空多出一张无名卡。

- **「自定义 `<head>` 代码」旁边那整套 slot 机制是个空壳，已经清掉**：站点的 head 注入只有后台「设置 → 通用 → 代码注入」那一个字段（`custom_head_code`），但代码里还并联着一整套 `slot_*` 键（head_scripts / footer_scripts / before_content / after_content / sidebar_top / sidebar_bottom）—— 这六个键**从来没有任何写入路径**：后台没有输入框、数据库 schema 里没有默认值、安装脚本也不写它们，生产库里那四个键全是空值、另两个压根不存在。承载它们的 Slot 组件更是从未被挂载过（实际在用的只有 SlotHead 与 SlotFooter），所以「版权声明」插件的文章底部声明其实一直没渲染出来。更要命的是 SlotHead 里的短路判断：只要 `slot_head_scripts` 有了值（补个输入框、或者手工往库里塞一条），`custom_head_code` 就会被**静默丢弃** —— 访问统计脚本就这么无声无息地消失。现在清掉：slot_head_scripts 分支、Slot 组件、SLOT_DEFINITIONS 与 SlotName 类型、手动注入分支、后台表单里四个从没被保存过的 slot_* 表单字段；插件文档里对 hooks 格式与钩子名的错误描述也一并更正（写的是数组，实现要的是对象）。**访问统计脚本原样保留** —— 它是 head 注入目前唯一能用的入口。

- **六个已删主题在数据库里留下的配置键已清空**：这六套主题下线后，选项表里它们自己的配置键（Robes 的站内公告 / 心情 / 强调色 / 页脚文案 / 备案号 / 建站日期，Glaze 的配色 / 深浅色 / 背景 / 圆角 / 内容宽度）已经没有任何程序会读也没有程序会写 —— 生产库实际存在 14 个（另外两组键从未被写入过），一并删除，删前已备份到服务器的备份目录。

- **重复的站点验证标签删掉**：`<head>` 里的 amber 归属验证标签本来有两份 —— 一份硬编码在根路由的 head 配置里（服务端渲染，爬虫抓得到，验证靠它），另一份塞在「自定义 `<head>` 代码」里（客户端插入，爬虫根本抓不到，纯重复）。删掉客户端那份，每页少一份重复标签，验证不受影响。

- ShanYing 站点控制面板（`/dashboard`）侧栏的「友情链接」板块已按站点主人要求去掉（友链页 `/links` 本身保留不变）。

- 暂无。

- **四份 404 的拉丁字体样式表删掉了**：`luo.css` / `fugaz-one.css` / `ubuntu.css` / `google-sans-code.css` 在图床上一律返回 13 字节的「404 Not Found」，而这四个字族**从未注册过 @font-face** —— 站点每页都在白发四个阻塞渲染的失败请求，视觉上一无所获（`.font-logo` 与 `.coding-*` 一直在走系统回落字体）。整站删掉这四条 link，不改任何视觉效果。

- **六个没有任何主题接线的页面槽位删掉了**：`ThemeComponents` 里声明了 `AboutPage` / `LinksPage` / `FriendsPage` / `FeedsPage` / `MomentsPage` / `GoPage` 六个可选槽位，**两个内置主题一个都没赋值**，对应分支恒为 undefined，页面一直在走应用层默认组件。现在把六个槽位与 `PublicPage.tsx` / `routes/go.tsx` 里对应的回落分支一起删掉，接口收敛到实际在用的那些钩子。

- **八处死代码删掉了**：后端六个零调用方的导出（`cachedFeedIcons` / `commentLikeCounts` / `resetOptionCache` / `externalFeedStats` / `generateSecret` / `SocialServiceError`）与前端两个（`localTimeZone` / `sceneIsDark`）。

- **三组「改一处会漏另一处」的重复实现收口了**：`stripMarkdownExcerpt` 原来在两处逐字重复约 22 行，现在只有 `public-post-fields.ts` 一份；Gravatar 地址拼装原来散在五处（公开字段 / 邮件模板 / 友链 / 登录用户 / 用户资料），现在统一走 `gravatarUrl()`；`siteTimeZone()` 原来四处各写一份、**只有其中一份校验了时区合法性**，其余会把配置里的非法时区直接交给 SQL —— 现在只有 `services/options.ts` 那一份（带校验），其余三处改为调用它。


## [3.0.0] - 2026-11-27

### 新增

- 正式发行版提供固定标签的安装器、升级器、构建归档和校验和。安装文档增加旧 Docker 实例和 PostgreSQL 旧版本的迁移流程。

### 优化

- 后台升级先在独立目录构建，启动新版后检查运行提交、数据库、首页和后台。检查失败时回退应用源码和构建产物。
- 前后台使用 Vite 8.4.0，更新了官网和文档站的安装入口。

### 修复

- 初始化数据库时复用已有 pgvector 扩展，并在事务中创建站点对象。
- 备份恢复先校验暂存数据。恢复失败时保留原站数据库记录、序列和文件，支持恢复中文文件名。

### 移除

- 主应用、安装器和 CI 统一要求 **PostgreSQL 19 + pgvector**。已有 PostgreSQL 18 实例请先[迁移数据库](INSTALL.md#迁移旧实例到-postgresql-19)。

## 其他变更

### 新增

- **Azure 主题侧栏认出回访读者**：评论过的访客再次来访时，侧栏整块换成他自己的信息——头像、昵称、等级与累计评论数，等级徽章挂在头像右下角；此时不再显示博主的头像、简介和社交链接。识别依据是浏览器本地缓存的评论邮箱，未评论过或清空缓存则照常显示博主信息。

### 移除

- **Coding 页面整体下线**：`/coding` 路由、GitHub 数据抓取接口、后台「配置 Coding」面板、五个 `coding_*` 配置项、专属样式与三语言文案全部移除。升级时会自动清理数据库里的遗留配置行，并把导航菜单里指向 `/coding` 的条目摘掉（其余菜单项不受影响）。「设置 → 第三方服务」的 GitHub Token 字段**保留** —— 它同时服务于版本更新检查，不是 Coding 页专用。

### 修复

- **Mapbox 的「测试」按钮会给出假阳性**：它此前只检查 Token 是否存在，不验证能否真的调用地理编码。于是出现「后台显示有效、说说定位却一直失败」的情况。现在改为发起一次真实的逆地理编码请求，权限不足或额度用尽会明确报出原因。
- **定位失败时服务端不再无声无息**：三个地图服务全部失败时只返回空结果，日志里没有任何线索。现在会记录每一家的具体失败原因。

- **后台的「像素化」图片效果此前没有实现**：选中它等同于关闭效果。现已替换为「马赛克」——首页 banner 换图时方块逐个化开，露出图片。揭示方向有八种（斜扫、左右推、中心扩散、打散等），每张图按自身固定选一种，看久了不会腻。

- **发布新版本会让正在浏览的读者页面卡住**：站点是单页应用，读者打开页面时已经确定了要加载哪些资源文件，而发布时旧文件被直接删除，他们再点导航就会报「加载失败」且无法恢复。现在旧资源保留三天，并且万一仍然失效会自动重新加载一次。

- **「友链更新」标签页永远点不开**：使用 Flux / Utterlog 等经典主题时，文章底部导航的这个标签被固定禁用，即使友链有更新也点不进去。

- **友链页时间显示导致的页面反复重渲染**：「最后更新」的日期在服务端按服务器时区、在浏览器按读者时区各算一次，跨日的时间戳两边差一天，触发 React hydration 失败。现在统一按站点时区计算，服务端与浏览器输出一致。

- **页面切换过渡引起的无限闪烁**：上一版加的 View Transitions 与 hydration 冲突，`/links` 等页面反复重渲染、内容出不来。已回滚该效果，页面切换的进度条与加载转圈不受影响。

- **页面切换不再出现无反馈的空白**：切换过程原本是「停在旧页面几百毫秒 → 整块空白只剩边框 → 内容出现」，全程没有任何加载提示。现在顶部进度条覆盖数据加载阶段、页面中央的转圈覆盖组件加载阶段，两段首尾相接。转圈延迟 250ms 才淡入，快的切换看不到它。

### 优化

- **顶部导航栏改为半透明磨砂**：滚动时内容会从导航栏底下透出来，不再是一条压在页面上的实心白板。二级下拉菜单同样改为磨砂，与导航栏观感一致。

- **切换页面时盖一层全屏磨砂**：底下的页面仍看得见轮廓，中间四个方块提示正在加载，切换完成后淡出。加载期间不接受点击，避免连点导航互相打断。

- **首页 banner 不再轮播「最新文章」**：下方文章列表本就按时间倒序，第一条永远是最新那篇，banner 再放一次等于同一篇占了首屏两个位置。现在只轮播热门 / 热评 / 随机。

- **切换页面时不再有空白**：页面组件此前要等切换发生才开始下载，导致框架先出现、内容区空着。现在取数据的同时并行下载组件、首屏空闲后预取全部页面，并把取回的组件缓存下来直接复用——实测切换全程零空白帧。万一仍需等待，占位也从「一个转圈」换成了骨架屏，能看出版面结构。
- **首页 banner 换图用竖条加载指示**：块状区域用三条起伏的竖条，比圆环更压得住；其余位置仍是圆环。

- **全站加载指示换新**：图片加载、评论提交、验证码、翻页等处统一成一段沿圆周伸缩的弧线，此前散落在各处的旧样式一并收敛。
- **字体不再迟到**：三个字体样式表原先要等主样式下载解析完才开始加载（晚 630 毫秒），文字会先用系统字体显示再闪一下。现在与其余样式同时加载。
- **页面切换恢复交叉淡化**：此前因故障回滚，根因（时间显示导致的渲染不一致）修复后重新启用。

- **首页翻页不再像刷新**：此前点分页会把文章列表整块换成「加载中」并滚回顶部。现在旧文章留在原地淡出、新文章淡入，滚动位置不动。

- **头像改为懒加载**：友链页 36 张站点图标此前全部在首屏预加载，评论头像同理。现在滚动到可见范围才加载。

- **文章页体积减少三分之二**：代码高亮改用常用语言集（原先打包了 200 多种语言的语法定义），含代码块的文章页 JS 从 1535 KB 降到 510 KB。全站文章实际只用到 bash / html / css / json / yaml / php 等，冷门语言仍会显示，只是不高亮。
- **地图样式不再拖累全站**：mapbox 的 39.8 KB 样式表原先挂在全局，每个页面都要为它付阻塞渲染的代价，现在跟着地图组件走，只有足迹页加载。

- **头像抽成公共组件**：评论区头像原先在四份主题副本里各写了三遍、共十二处逐字符相同的代码，改尺寸或兜底逻辑要改十二个地方。现在统一走 `<Avatar>`，兜底图和加载失败处理只在一处维护。

- **后台刷新友链 RSS 的提示写清单位**：原文「已刷新 N 个订阅，新增 M 条」两个单位挨在一起，容易把抓回的文章数误读成友链数。改为「已刷新 N 个订阅源，抓回 M 篇文章」。

- **头像统一取 256px**：此前站内 Gravatar 请求的尺寸有 40 / 44 / 48 / 64 / 80 / 96 / 112 / 128 八种，高分屏下明显发糊。现在全部取 256px，由 CSS 控制显示大小。

- **页面切换加上过渡动画**：切换时浏览器原生做交叉淡化（View Transitions），内容就绪后再淡入上移。两段各管一跳、不叠加。不支持的浏览器自动退回瞬间切换；系统开启「减弱动态效果」时全部关闭。

- **友链页改成一行一个**：每行是「站点图标 · 站点名 · 描述 · 最后更新」，描述超长省略、悬停看全文；窄屏隐藏描述保留站名和时间。
- **友链显示各站最后更新时间**：取自该站 RSS 已抓回的最新条目（30 天内显示「3 天前」，更早显示具体日期）。数据来自现有的订阅抓取，不新增任何外部请求；没填 RSS 的友链留空不显示。
- **页脚 RSS 图标点击后变绿色对号**：复制成功的反馈从只有一闪而过的 toast，变成图标本身停留 2 秒的对号。

- **归档页贡献热力图改用 GitHub 配色**：四阶绿色取自 GitHub 现行配色（改版后的 `#aceebb` / `#4ac26b` / `#2da44e` / `#116329`，不是流传更广的 2022 年前旧值）。

- **滚动显现动画**：首页文章卡片、正文里的图片与代码块、评论列表在滚入视口时淡入上移。首屏已可见的内容不做入场动画；系统开启「减弱动态效果」时自动关闭。
- **文章目录悬停显示完整标题**：目录里被省略号截断的长标题，鼠标悬停可看全文；条目文字与左侧竖线之间补上间距，一级标题不再紧贴竖线。
- **Azure 首页 Banner 标题前显示分类图标**：轮播的文章标题左侧会带上所属分类的图标，用分类自己配置的图标，未配置的按分类名兜底。
- **Azure 首页 Banner 改为通栏**：移除 Banner 旁的分类标签（分类入口在文章卡片和存档页都有），Banner 独占整行，可按标准横幅比例出图（当前约 3.5:1）。此前 Banner 高度随分类数变化（分类增减会让它忽高忽低），现已固定。Banner 仍会在最新／热门／热评／随机之间自动轮播。
- **页面切换时不再白屏**：点开文章后到内容出现之间会短暂空白，现在顶部会出现一条细进度条。200 毫秒内完成的跳转不显示，避免一闪而过反而显得卡顿。
- **访客卡片新增成就徽章**：沙发次数、文章覆盖率、陪伴年数，达到条件才出现；悬停头像可看完整履历（等级、评论数、覆盖篇数、首次与最近评论时间）。覆盖率按「评论过的文章数 ÷ 站点文章数」计算，在同一篇下连发多条不会虚增。
- **页脚在线访客只显示人数**：点击展开的访客明细列表已移除——它会把每位在线访客的昵称、脱敏 IP、所在城市和**当前正在浏览的页面**公开给所有人。接口相应精简，不再为每位访客做 2-3 次数据库查询。

### 修复

- **Coding 页混入了关注者的动态**：动态列表里会出现你在 GitHub 上关注的人的提交，把自己的记录挤掉。这个行为默认开启且后台没有开关，站长既没开过也关不掉。现已默认关闭，并在「页面 → Coding」新增开关。

- **分类 / 标签 / 影视的详情页显示成了列表页**：访问某个分类（如 `/categories/trade`）时，页面显示的是全部分类的列表而不是该分类下的文章，标签和影视详情页同样如此。

- **博主评论会暴露常驻位置**：博主的每条评论都显示归属城市，等于公开自己的行踪。现在对访客隐藏博主的地理位置（后台仍可查看），访客自己的归属地不受影响。
- **评论者等级和累计评论数一直是假的**：所有人都显示 Lv.1、累计 1 条评论——这两个值在代码里是写死的常量，从未真正统计过。现在按邮箱（登录用户按账号）汇总实际已通过的评论数换算等级，10 档门槛为 1/3/6/10/20/35/60/100/160/250 条。
- **Azure 主题文章页侧边目录没有样式**：目录相关的样式类在全局样式里没有定义，Azure 也没有自己写，导致目录只剩一列没有容器和层级的链接。现在补齐卡片边框、标题栏、限高滚动与当前位置高亮。

### 新增

- **Renascent 主题首页 Hero 重做**：左栏为常驻城市、大标题（可用 `*星号*` 标记斜体强调词）、简介与档案表；右栏是一张 DISPATCH 卡片，含世界地图、常驻地列表、最新动态条目与版本信息。城市、档案表、项目列表在「主题 → 首页 Hero」里配置，留空的板块不显示，未配置时退化为「大标题 + 简介」，仍是完整版面。世界地图为内联绘制，不依赖外部地图库。

### 优化

- **Renascent 主题**：文章页正文顶部不再重复显示 AI 摘要（标题下方已有同样内容）；正文区右侧不再固定空出一块，文字行宽限制在最佳阅读宽度，图片与代码块可铺满整栏；字号统一到设计规范的刻度上；弹层与卡片阴影收敛到规范层级；正文链接补上悬停反馈。

### 修复

- **Coding 页选中的组织仓库不显示**：后台选了 10 个仓库前台只出现 8 个，且没有任何提示。仓库列表只从个人名下拉取，不包含组织仓库，选中的组织项目在过滤时被静默丢弃——恰好是最想展示的两个项目。现在会单独补齐这类仓库，拉取失败也会记入日志。

## [1.6.0] - 2026-08-09

### 新增

- 暂无。

### 优化

- 暂无。

### 修复

- **AI 评论审核实际从未生效**：审核排在「评论需要审核」这个总开关之后，而该开关默认关闭时会先把评论标记为已通过，导致审核条件永远不成立——站长打开「启用 AI 审核」、配好模型、测试通过，线上却一条都没有真正审过。现在审核与该开关解耦，只要启用就会执行。
- **AI 审核会误杀正常评论**：模型只要没有严格按 `{"passed": true, "confidence": 0.95}` 的格式回复（例如省略置信度、用字符串 `"true"`、字段名写成 `pass`），一律被判定为不通过，而默认动作是直接标记为垃圾评论，访客那边却显示「已提交，审核通过后显示」。现在这些常见写法都能正确识别；置信度不足时按「未审核」处理而不是拒绝；解析不出结果时同样不再误判。
- **AI 调用失败无迹可循**：模型超时、未配置服务商、返回空内容三种情况此前既不记录日志也不提示，站长会误以为审核在正常工作，实际每条评论都在静默跳过。现在这些失败都会记入 AI 日志与服务日志。
- **AI 回复可能发出空内容**：队列里回复正文为空时，点「发布」会插入一条只有「AI 辅助回复」标记、没有正文的评论。现在为空时直接拒绝发布。
- **后台 AI 统计看不到自动调用**：统计只算管理员手动触发的那几类，而评论审核、自动回复、AI 陪读、语义搜索记录的调用者为空，全部被过滤掉——线上实测 16 条日志里有 12 条不可见，而它们恰恰是唯一无人值守、唯一会持续产生费用的调用。同时补上评论侧调用缺失的 Token 计数，此前这两类的 Token 消耗恒为 0。
- **审核结论无处追溯**：审核结果原本只写进 AI 回复队列，而队列只在同时启用「AI 智能回复」时才有记录，只开审核的站点判定结果完全不留痕，用户反馈评论发不出来时无法区分是关键词、频率还是 AI 拦的。现在每次审核都会单独记录判定结果与最终状态。
- **AI 回复限流在配置延迟时形同虚设**：限流统计的是调用日志，而日志要等 AI 返回后才写入——配了延迟发布（最长 1 小时）时，窗口内涌入的评论全部通过检查；后台「重新生成」还与访客评论共享同一份配额。现在改为统计入队记录，入队即计数，后台操作不再挤占访客侧限额。
- **并发提交可能生成两条 AI 回复**：去重是先查询后插入、两步之间无锁，双击或客户端重试会给同一条评论各生成一次回复。现在由数据库唯一约束兜底。
- **删除评论后 AI 回复队列残留孤儿记录**：全新安装的数据库缺少外键，硬删评论后队列记录原地残留，点「发布」会插出一条回复对象已不存在的评论。升级时自动清理孤儿并补上级联删除。
- **进程重启导致 AI 回复永久卡住**：延迟等待挂在进程内存里，重启或部署会让该窗口内的回复永远停留在「待审核」且没有任何后续。现在启动时和每 10 分钟扫描一次，把确认中断的记录标记为错误并说明原因，可在后台一键重新生成。判定时间随配置的延迟自适应，不会把还在正常等待的记录误标。
- **垃圾关键词误杀正常评论**：英文词此前按子串匹配（sex 命中 Essex、adult 命中 adulthood），中文单字「药」把中药、药店等正常讨论全部拦截，且命中即定为垃圾、后续 AI 审核无从平反。英文改为按词边界匹配，中文换成明确的垃圾短语。
- **被自动过滤拦下的访客看到误导性提示**：评论被判为垃圾时前台仍显示「审核通过后将显示」，被误杀的用户会一直等一条永远不会出现的评论。现在如实提示未通过自动过滤，并给出联系站长的途径。
- **自动回复会覆盖管理员的拒绝**：延迟发布期间管理员若已拒绝该条回复，延迟结束后仍会照常发出，并把状态改回已通过。现在发布前会重新确认状态。

### 移除

- **下线段落点评**：读者对文章单个段落做批注的功能整体移除，包括前台弹窗、后台「段落点评」管理页与相关接口。升级时会**删除 `ul_annotations` 表**；如果站点用过这个功能且想留存数据，升级前请先备份：

  ```bash
  set -a && . ./.env && set +a
  PGPASSWORD="$DB_PASSWORD" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
    -t "${DB_PREFIX}annotations" > annotations-backup.sql
  ```

## [1.5.1] - 2026-07-31

### 新增

- 暂无。

### 优化

- **通知邮件的视觉统一为直角、去掉符号图标**：状态标记原先是方块里放对号、省略号、垃圾桶等符号，各家邮件客户端的字形和基线差异很大，垃圾桶在部分 Windows 客户端还会渲染成彩色图案；现在一律改为「已通过」「待审核」这样的中文字样。头像此前在回复通知里是圆形、新评论通知里是方形，连同卡片、按钮、徽章一起统一为直角。按钮也收敛成同一套规格——此前正文按钮与审核按钮的内边距、字重各写各的，四个按钮排在一起宽窄不齐，描边的那个还会比实心的高出一点。
- **后台回复评论会说明通知结果**：回复成功后的提示里一并说明邮件通知的去向——发出去了显示通知给了谁，没发则说明原因（对方没留邮箱、已退订、被回复的是管理员自己，或发信失败的具体报错）。此前无论发没发都只显示「回复成功」。

### 修复

- **前台回复评论不发通知**：文章页下的回复此前完全没有邮件提醒——无论访客之间互相回复，还是博主在文章页下直接回复，被回复的人都收不到任何消息，只有后台评论管理页的「回复」按钮才会发信。现在两条路径一致：任何人回复一条留了邮箱的评论，对方都会收到通知（自己回复自己、对方已退订、被回复的是博主本人时除外，博主另有新评论提醒）。待审核的评论不发，避免把未公开的内容提前漏出去。
- **已通过的评论仍显示「通过」按钮**：新评论通知里的一键审核按钮只看链接是否存在，不看评论当前状态，于是自动通过的评论也会带一个点了没有任何作用的「通过」按钮。现在按状态给：已通过只留「标记垃圾」，已是垃圾只留「通过」用于恢复，待审核两个都给，回收站里的不给审核入口。
- **全站浏览量把鼠标悬停也算成了一次访问**：前台链接会在鼠标划过时预取目标页面，而预取会执行页面的取数逻辑，恰好也是浏览量累加的地方——在首页扫一眼文章列表，一篇没点也能记下十几次浏览。现在预取不再计数，只有真正打开页面（含刷新）才算，与文章阅读量口径一致。已经累计的历史数字保持不变。
- **回复通知的发信失败被静默丢弃**：管理员在后台或 Telegram 回复评论时，通知邮件一旦发送失败就被直接忽略，既不提示也不记录，事后无法判断对方是否收到。现在失败会写入服务日志，后台还会直接显示原因。

### 移除

- 暂无。

## [1.5.0] - 2026-07-27

### 新增

- **PostgreSQL 版本可选**：安装器新增 `PG_MAJOR` 环境变量，可指定本机自动安装的 PostgreSQL 主版本。
- **站点图标自动生成整套 PNG 与 PWA manifest**：后台上传 Favicon 时，除原有的多尺寸 `.ico` 外，另按各客户端约定生成 `favicon-16x16`、`favicon-32x32`、`apple-touch-icon`（iOS 添加到主屏）、`android-chrome-192x192`、`android-chrome-512x512`，全部由同一张原图渲染，一次上传全部更新。同时提供 `/site.webmanifest`（亦响应 `/manifest.json`），站点名、描述、主题色随后台设置变化，图标列表只列磁盘上真实存在的文件。
- **评论通知邮件支持一键审核**：新评论通知里新增「通过」「标记垃圾」两个按钮，点开是确认页，确认后才生效。链接带签名，评论 ID、动作、有效期一并签入，改任一参数即失效，有效期 7 天。之所以不做成点开即生效：邮件网关会自动预取链接做安全扫描，那样垃圾评论会在站长看到邮件前就被扫描器自动通过。
- **评论标注友链好友**：评论者填的网址命中友链库时，昵称后显示一枚方形标记，悬停显示对方站名。域名比对忽略协议、`www`、端口和路径，友链填子域、评论填主域也认得出；`github.io`、`vercel.app` 这类托管平台下的不同子域不会互相误认。
- **从历史评论匹配友链邮箱**：友链页新增「从评论匹配邮箱」，按域名把评论者留下的邮箱聚合到对应友链，列出出处与条数供逐条确认后保存，不自动写入。同一域名出现多个邮箱时会标出以便人工判断。
- **友链站点图标本地缓存**：「刷新 ico」由刷新浏览器缓存改为真正抓取——解析对方页面的图标声明，回退到 `/favicon.ico`，转成 64 像素 WebP 存在本站。友链与订阅页的头像依次取手填图标、邮箱对应的 Gravatar、本地缓存图标，都没有时才回落到外部 favicon 服务。
- **顶部导航进度条**：点击站内链接后，视口最上沿显示一条跟随主题色的细进度条，走满后淡出，补上此前站内切换毫无反馈的空档。150 毫秒内完成的导航不显示，避免一闪而过；五个主题共用同一实现，不需要各自改导航栏。

### 优化

- **默认数据库升级到 PostgreSQL 19**：一行安装、`scripts/deploy.sh` 与 CI 默认改装 PostgreSQL 19 + pgvector；19 的服务端包只在 PGDG 的 `-pgdg-testing` 套件里，脚本会按需自动启用并按主版本号限定组件，不影响其它 PGDG 包。19 目前仍是 beta，官方不建议用于生产，装机时用 `PG_MAJOR=18` 即可退回上一个正式版。
- **依赖瘦身**：移除 4 个未被引用的依赖，并删除若干无引用的静态资源与一次性维护脚本。
- **全站浏览量统一口径**：后台概览与 Telegram `/stats` 改用同一个统计函数，不再一处按访问日志、另一处按文章阅读量求和，同名指标在两处显示同一个数字。
- **全站浏览量改为按页面加载计数**：页脚的总浏览量改由服务端在渲染公开页时累加，与文章阅读量同一口径——打开算一次、刷新算一次，不再做时间窗口去重与频率限制，也不再依赖浏览器脚本，此前关闭脚本或被拦截插件挡下的访问会整个漏计。独立访客数仍按浏览器标识去重，访客明细的去重与限流保持不变。
- **首屏体积减小三分之一**：页面数据不再重复携带整份站点上下文。此前根路由与页面路由各返回一份，菜单、分类、标签、归档统计（含整年热力图）、站点设置会被完整序列化两遍；文章页由此从 101.6 KB 降到 65.9 KB，其中内嵌数据脚本从 79.3 KB 降到 42.6 KB。压缩后传输差异有限，省下的主要是浏览器解析和建对象的开销。

### 修复

- **评论接口向匿名访客返回了邮箱与 IP（建议尽快升级）**：公开的评论列表接口把评论表整行下发，其中包含每条评论的邮箱、IP、客户端标识，无需登录即可读取。现按登录状态分流，匿名访客拿不到这些字段；头像仍正常显示，因为 Gravatar 地址由服务端算好后下发，不需要暴露邮箱。友链的邮箱字段同样收口，只对后台可见。
- **订阅页显示的文章数与实际不符**：页面统计的是订阅库里的全部条目，而不少站点的 RSS 输出的是全站历史文章，导致显示上千篇、实际近期更新只有一百来篇。现在时间线与计数统一只看最近 30 天内发布的文章，并按发布时间而非抓取时间过滤。
- **文章阅读量口径统一为页面加载量**：阅读量在文章详情页读取时同步 +1，页面上的数字就是这次访问之后的值；点进来算一次、刷新一次算一次，不再做时间窗口去重（只挡爬虫 UA）。累计数与按天明细由同一次判定写入，两个数字必然对得上；浏览器 `/track` 不再碰任何文章维度统计，只负责访客明细和全站访问量。
- **文章详情页被公共缓存冻结**：文章页不再下发共享缓存头，是否属于文章详情按站点当前的固定链接结构判断，不再写死 `/archives/` 前缀；分类、标签、归档等页面的缓存保持不变。
- **后台首屏体积下降**：侧边栏 33 个动效图标改用 CSS 动画，移除了整个动画库依赖，布局代码块从 194 KB 降到 68 KB。此前该库随侧边栏进入首屏必经路径，连登录页也会一并下载。其中 7 个图标的描边生长效果受 CSS 能力限制，降级为缩放或旋转。
- **后台页面切换更快**：侧边栏链接改为悬停即预取目标页面的代码与数据，此前要等点击后才开始下载。单个页面的代码只有几 KB，但一次网络往返在跨境访问时要半秒以上，这半秒原本每次切换都要等。预取结果缓存 30 秒，来回切换不重复请求。
- **后台表格操作按钮统一**：列表行里的编辑、删除、通过、精选等操作收敛为同一个组件，按语义分五档配色（中性 / 危险 / 成功 / 警示 / 次要），平时保持中性、悬停时才显示语义色，避免整行按钮各自彩色喧宾夺主；已激活的状态（如已精选、已隐藏）常驻显色。此前 60 余处按钮各自手写颜色，同一种操作在不同页面深浅不一。
- **后台浮层阴影减轻**：对话框、下拉菜单、通知面板等浮层此前使用框架默认的重阴影（最大 20 像素扩散），现统一收敛为两档规范阴影。
- **后台卡片去掉阴影**：卡片此前边框与阴影同时存在，现只保留 1 像素描边。后台整体维持直角视觉，头像、开关、状态圆点、侧边栏折叠按钮等正圆元素不受影响。
- **第三方服务凭据支持一键测试**：Mapbox、GitHub、Google 地图、高德、腾讯地图、TinyPNG 六项凭据各自新增「测试连接」按钮，会真实调用对方的官方接口校验，而非只检查格式——密钥被吊销、配额用尽、限制来源等情况只有实际请求才能发现。失败时给出可直接排查的原因（如未启用对应 API、被限流、网络不通），成功时附带额度信息。输入框留空则测试已保存的配置。GitHub 与 TinyPNG 会在打开页面时自动显示剩余额度——这两家把用量放在响应头里；其余几家的配额只在各自控制台，接口不返回。同时移除了 Mapbox API 地址设置项，四处消费点均已内置默认地址。
- **后台图标按钮尺寸统一**：方形图标按钮新增 32 像素与 28 像素两档，表格行与密集列表不必再各自覆盖默认的 40 像素；站内 66 处手写覆盖已收进组件。同时移除仅做名称映射、不提供额外能力的按钮兼容层，全站只保留一个按钮实现。
- **后台设置页标签栏没有选中态**：设置页与 AI 设置页的标签栏，当前所在的标签与其它标签看起来完全一样。原因是选中态样式挂在 `data-selected` 上，而组件库实际输出的是 `aria-selected`，样式一直没有生效。现在选中标签为主色文字加下边框，标签栏在窄屏改为横向滚动，不再换行挤压表单。
- **老库缺列导致统计整体停摆**：补上 `access_logs` 的访客标识等字段迁移，并把文章日维度统计拆成独立事务，单张统计表出问题不再连带访客明细和全站访问量一起回滚。
- **首屏封面图闪一下模糊**：图片效果的相关属性改为随首屏 HTML 一起下发，不再等前端脚本补写。此前 `html[data-img-effect]` 由客户端脚本在 hydration 后才写入，淡入规则晚一步生效，慢网络下首屏封面会出现「图已显示 → 突然模糊 → 再清晰」。
- **部分主题的封面图没有淡入**：Renascent 的文章封面、Utterlog 的上/下篇缩略图与相关文章卡片，主题样式里各自声明的 `transition: transform` 特异性高于全局淡入规则，简写又把 `filter`、`opacity` 的过渡一并覆盖，导致模糊到清晰是瞬间跳变。这几处的悬停缩放统一交给全局 `.cover-zoom`。
- **封面图不再显示加载圆圈**：文章卡片封面、上/下篇缩略图和相关文章缩略图去掉了转圈指示器，只保留淡入。转圈表达的是「还没加载好」，而封面几乎总是命中缓存，圆圈在那种情况下只是噪音；且它的隐藏依赖前端脚本改写加载标记，页面脚本稍慢，圆圈就会盖在已经画好的图上，调延迟也堵不住。图片未就绪时由容器的浅灰底色占位。
- **相关文章缩略图无视动画时长设置**：三处组件的行内过渡时长由硬编码 0.5s 改为读取 `--img-effect-duration`，后台「图片处理 → 动画时长」对这些图同样生效。
- **评论回复通知的文案分行**：原本「你好 XX，YY 回复了你在《文章标题》的评论」挤成一句，标题一长就折成三行，要读到最后才知道发生了什么。现在称呼与主句合并为一行，文章标题降为下方的附属信息单独成行。
- **通知邮件恢复排版模板**：验证码、密码重置、评论回复、新评论通知、测试邮件此前都退化成没有样式的纯文本片段，现已恢复统一外壳——站点标识、卡片式排版、操作按钮、页脚，评论回复邮件保留退订入口。评论相关的通知补上了头像、评论时间与状态标记，站点 Logo 填相对路径时会自动补成绝对地址（邮件客户端无法解析相对路径）。用户填写的内容一律转义，评论正文无法注入 HTML。

### 移除

- **下线安全中心（不可逆，升级前请先备份）**：后台「安全」页及其全部功能移除——IP 封禁、安全事件时间线、CC 防护、GeoIP 地域封锁、全站 API 速率限制与 `require_login` 全站登录墙。请求链上的安全中间件一并摘除，`/api/v1/security/*` 接口不再存在。

  升级会**删除** `ul_ip_bans`、`ul_security_events`、`ul_ip_reputation` 三张表（第三张自上线以来就无代码引用）。应用一启动即执行，无法回滚，需要留档请在升级前导出：

  ```bash
  set -a && . ./.env && set +a
  PGPASSWORD="$DB_PASSWORD" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
    -t "${DB_PREFIX}ip_bans" -t "${DB_PREFIX}security_events" -t "${DB_PREFIX}ip_reputation" \
    > security-tables-backup.sql
  ```

  受影响的防护能力请在反向代理层补齐，Nginx 用 `limit_req`、Caddy 用 `rate_limit`，登录接口尤其需要——原先 `/auth/login` 有 10 次/分钟的暴力破解限制。GeoIP 数据源选择（访客统计、评论归属地、足迹等仍在使用）已迁到「设置 → 第三方服务」，原有取值不变。

## [1.4.0] - 2026-07-24

### 新增

- **Bun 主机部署**：新增 systemd 应用服务、后台更新监听单元和统一的 Bun 更新脚本。

### 优化

- **部署链路统一**：安装、更新、Makefile、远程同步、CI、发布构建和文档统一使用 Bun 1.4；默认监听端口统一为 9260。
- **后台一键升级**：改为请求受限的 systemd 更新任务，依次拉取源码、校验构建、重启服务并执行健康检查。
- **统一统计入口**：文章阅读量改为仅在客户端访问通过统计校验后递增，Umami 可通过 `utterlog:pageview-tracked` 事件复用同一可信访问结果。
- **后台通知轮询**：隐藏标签页暂停请求，重新可见后立即同步通知数量，减少长期打开后台产生的无效请求。
- **公开内容页缓存**：文章、分类、标签、归档等对所有访客一致的页面允许 CDN 短期缓存，减少重复回源；首页与分页含访客个性化内容，仍不缓存。
- **图标库升级**：FontAwesome 升级至 7.3.1。

### 修复

- **伪装浏览器爬虫刷量**：恢复迁移时遗漏的 30 秒同页去重和行为限速；同一访客 60 秒内达到 8 次访问后暂停统计一小时，并对同 IP 轮换身份增加独立保护。
- **后台登录过期错误**：过期访问令牌改为返回 401，并对并发请求合并刷新，修复仪表盘与通知接口持续 500、重复刷新和无法回到登录页的问题。
- **后台路由预加载异常**：关闭后台意图预加载，规避懒加载路由切换时读取 `_nonReactive` 的竞态错误。
- **首页标题缺少副标题**：首页浏览器标签只显示站点名称，现恢复为「站点名称 - 副标题」；其他页面标题格式不变。

### 移除

- 移除旧应用打包、编排、镜像发布与镜像同步文件，生产运行方式收敛为 Bun + systemd。

## [1.3.8] - 2026-07-16

### 新增

- **TanStack Start 全栈架构**：完成前台、后台、服务端 API、认证、安全中间件和静态资源路由迁移，统一由 TanStack Start + React 19 + Bun 提供服务。
- **AI 配置能力**：支持手动输入模型名称、兼容自定义服务地址、更新文章与聊天提示词，并增加文章 AI 伴读开关。

### 优化

- **后台加载性能**：减少仪表盘往返请求、选项重复加载和非必要轮询，地图等重资源改为按需加载。
- **品牌图片处理**：Logo、深色 Logo 与 Favicon 上传后自动压缩并转换为现代图片格式。
- **Codex 前端开发规范**：补充颜色、字号、间距、组件与图标等设计约束，统一后续界面修改标准。

### 修复

- **腾讯 EdgeOne 访客地址**：正确读取真实客户端 IP，修复天气和页脚访客位置显示 CDN 或服务器地址的问题。
- **后台与资源路由**：修复后台入口、品牌资源、Favicon、主题样式和历史图片资源的路由及缓存问题。
- **Azure 移动端页脚**：总浏览量与在线人数改为同一行，版权、访客信息、备案号和快捷按钮统一居中。

### 移除

- 移除 Hono 网关兼容层及已完成迁移的旧服务路径，运行时统一使用 TanStack Start。

## [1.3.7] - 2026-06-24

### 新增

- **Bun 单进程运行时**：以 Bun + Hono 替代 Go API，合并网关、管理后台与博客 SSR。
- **Azure 中国红配色**：删除独立 Chred 主题，改为 Azure `data-accent=red`。
- **路由模块化**：拆分 `telegram` / `security` / `footprints` / `extensions` 等路由模块。

### 优化

- **部署拓扑**：默认仅需 `app + postgres`，移除 Redis 运行时依赖。
- **组织 Profile README**：更新为 Bun 技术栈说明。

### 修复

- **compat 路由**：修复提取脚本损坏的 WXR / RSS 辅助函数。

### 移除

- 删除 `api/` Go 后端与 Chred 独立主题目录。

## [1.3.6] - 2026-05-18

### 新增

暂无。

### 优化

- **Typecho 插件独立仓库化**：`typecho-plugin/UtterlogSync` 已拆分到 [`utterlog/UtterlogSync`](https://github.com/utterlog/UtterlogSync)，主仓库只保留 Utterlog 服务端 / 前端代码。
- **镜像同步覆盖升级 sidecar**：`scripts/sync-mirrors.sh` 新增 `docker:27-cli` 同步项，与 `pgvector` / `redis` / `caddy` 一起每日凌晨 3 点从 Docker Hub 镜像到 `registry.utterlog.io`。

### 修复

- **国内服务器一键升级在 sidecar 启动阶段卡死**：后台升级用的 `docker:27-cli` sidecar 之前直连 Docker Hub，国内 ISP 普遍不可达，导致 `升级请求 已收到` 之后停在 `Unable to find image 'docker:27-cli' locally` 并以 `exit status 125` 失败。改为从 `registry.utterlog.io/utterlog/docker:27-cli` 拉取，镜像由 `scripts/sync-mirrors.sh` 每日自动同步、内容字节一致。

### 移除

- 移除主仓库内的 `typecho-plugin/UtterlogSync` 插件源码，避免插件与主项目重复维护。

## [1.3.5] - 2026-05-17

### 新增

- **官网 pull-only 安装文件纳入仓库**：新增 `deploy/site/`，保存发布到 `utterlog.io` 的 `install.sh` / `docker-compose.yml` / `.env.example` / README，明确它与根目录源码安装脚本分工，避免后续发布把线上国内优化脚本覆盖回旧版本。
- **镜像同步维护脚本**：新增 `scripts/sync-mirrors.sh`，用于在 registry 主机把 `pgvector/pgvector:pg18`、`redis:8-alpine`、`caddy:2-alpine` 同步到 `registry.utterlog.io`，降低国内用户安装时卡在 Docker Hub 的概率。

### 优化

- **`utterlog.io/install.sh` 默认国内友好**：Docker 缺失时默认走 Docker 官方脚本的 Aliyun mirror；fresh host 自动写 Docker Hub `registry-mirrors` 到 `https://registry.cn-hangzhou.aliyuncs.com`；`docker compose pull` 拆成基础镜像与应用镜像两段并加超时；`POSTGRES_IMAGE` / `REDIS_IMAGE` 可覆盖，应用镜像从 `registry.utterlog.io` 拉取失败时 fallback 到 GHCR。
- **Docker 发布 / 安装 / 升级链路系统化兜底**：GHCR 明确作为权威应用镜像源，`registry.utterlog.io` 作为可探测镜像源；官网安装脚本与后台一键升级会先用 20 秒 manifest 探测选择可读源，并把选中的 `UTTERLOG_IMAGE_PREFIX` 写回 `.env`，避免 `pull` 和 `up` 使用不同镜像源。
- **Docker workflow 改为 GHCR 阻塞发布源**：`docker-publish.yml` 推送并校验 GHCR 目标 tag manifest；`registry.utterlog.io` 降级为安装 / 升级时可探测镜像源，不再因为 registry 代理层卡顿拖死正式发布。
- **Docker 镜像标签兼容 Git tag**：发布 `v1.3.5` 时同时保留 `1.3.5` 与 `v1.3.5` 两种镜像标签，避免校验脚本或服务器固定版本部署因为 tag 形式不同失败。
- **README 快速开始改用官网安装入口**：默认推荐 `curl -fsSL https://utterlog.io/install.sh | bash`，把 GitHub raw 源码安装保留为源码 / 内置 Caddy HTTPS 场景。
- **前台请求拦截迁移到 Next 16 Proxy 约定**：`web/middleware.ts` 按官方迁移方式改为 `web/proxy.ts`，导出函数从 `middleware` 改为 `proxy`，消除 Next 16 构建时的弃用警告。
- **Nebula 页脚快捷入口对齐 Azure 布局**：Utterlog logo 与音乐入口移到页脚最左侧，Utterlog 使用整颗 logo 铺满显示；RSS 从页脚移到 header 右侧 actions，并复用 header 圆形透明按钮风格。

### 修复

- **后台升级成功后按钮仍卡在“升级中...”**：API 重建会清空后端内存里的升级状态，但日志已经写入 `升级应用 [Utterlog] 成功 [TASK-END]`。`SystemUpdatePanel` 现在识别日志终止标记并归一化状态，成功时立即停止轮询、释放按钮、强制刷新版本信息并触发 `admin:version-changed`，不再依赖手动刷新页面。
- **Nebula 文章页 TOC / 回到顶部定位偏差**：目录高亮从 `IntersectionObserver` 改为按实际滚动容器坐标计算，点击目录时区分 `.blog-main` 与 window 的偏移；页脚右侧“回到顶部”也会先确认 `.blog-main` 真正可滚动，避免点了没有回到顶部。
- **后台关注站点无法正确保存**：旧 `ul_followers` 约束按本地用户 `follower_id` 去重，但远程站点关注使用 `source_site` + `0` 占位，导致只能写入第一条或被外键拦截。启动迁移现在移除旧约束，改为按远程站点 URL 去重，并让关注接口返回真实保存错误。
- **前台 / 后台 npm 依赖安全审计漏洞**：后台 lockfile 升级 `axios` 到 1.16.1；前台 lockfile 升级 `next` 到 16.2.6、`axios` 到 1.16.1、`dompurify` 到 3.4.4、`@xmldom/xmldom` 到 0.8.13、`follow-redirects` 到 1.16.0，并通过 `overrides.postcss` 固定安全版 `postcss`，`npm audit --audit-level=moderate` 已清零。

### 移除

暂无。

## [1.3.4] - 2026-05-16

### 新增

- **`/sitemap.xml` 端点**：`api/internal/handler/seo.go` 新增 `SitemapXML` handler，含首页 + 14 个静态索引页（about / archives / films / moments / footprints / coding / links / albums / music / books / games / movies / goods / feeds）+ 全量 publish post 与 video（按 admin permalink_structure 渲染，video 永久指向 `/films/<slug>`）+ 全量 category / tag。`<lastmod>` 按 `site_timezone` 输出 RFC3339 带偏移。`robots.txt` 之前引用但未实现，现在终于兑现。
- **文章 OpenGraph + Article JSON-LD**：`/posts/<slug>` 注入 `BlogPosting` 微数据（headline / author / datePublished / dateModified / image / publisher / mainEntityOfPage）+ OpenGraph `article:published_time` / `article:modified_time` / `authors`。`/films/<slug>` 的 Movie & TVSeries JSON-LD 加 `dateModified`，`datePublished` 没填年份时回落到文章发布时间。Google / 微信 / 微博等社交分享卡片现在能拿到准确日期。
- **后台站点时区选择器升级**：从原本 15 项硬编码 IANA 下拉，升级为 input + datalist 90+ 城市，每行显示「城市 · UTC±N · IANA」（如「北京 / 上海 · UTC+8 · Asia/Shanghai」「巴黎 · UTC+1 · Europe/Paris」「洛杉矶 · UTC−8 · America/Los_Angeles」）。偏移用 `Intl.DateTimeFormat` 实时计算，自动跟随夏令时。支持自由键入任意合法 IANA 名，后端 `siteclock.IsValid` 兜底校验。
- **评论时间绝对值 tooltip**：评论列表的「X 分钟前」hover 显示完整绝对时间（按 `site_timezone` 格式化为 `YYYY-MM-DD HH:MM`），覆盖 5 份 CommentList 副本（shared + Azure / Chred / Flux / Utterlog）。
- **Web `<Button>` 组件用 .btn 类体系**：`web/components/ui/button.tsx` 从 inline CSSProperties 重写为 className composer。`web/app/globals.css` 已有的 `.btn / .btn-primary / .btn-secondary / .btn-danger / .btn-ghost` 体系扩展出 `.btn-sm` / `.btn-lg` / `.btn-spinner`，hover / `:focus-visible` 双层焦点环 / `:disabled` / `:active` 全在 CSS 层一次定义。
- **Nebula 主题 hero_tiles 后台配置**：「主题 → 首页图块」tab 现在能正确显示（之前因 `sync-theme-styles.mjs` 只同步 css 不同步 theme.json，运行时 manifest 缺 `hero_tiles` 声明）。脚本扩展为同步 `styles.css` + `theme.json`，6 主题的 adminPanels 字段更新后自动生效。

### 优化

- **全站时区一致性大改**：`site_timezone` 选项现在贯穿整条链路 ——
  - **后端**：`crud.go` RSS pubDate / `analytics.go` 日活分桶 / `analytics_rollup.go` 全套（含 oldestDay / yesterday / rollupCutoffDate / dateOnly / formatYMD 新增 `dayStartInSite` helper）/ `analytics_breakdown.go` periodWindow today + jan1 / `coding.go` rolling365Range + emptyCodingContributions + buildCodingContributions + fetchCodingGitHubData / `footprint.go` parseFootprintDate / `seo.go` LlmsFullTxt Generated 时间 — 全部由 `siteclock.Location()` 统一切日。之前 `_total` 维度走 site_tz、breakdown 维度走 UTC，跨午夜数据错配，现在两路对齐。
  - **前端**：`FootprintsClient` / `coding/page.tsx` todayContributionCount + rollingDays / `archives/Heatmap.tsx` + Nebula NebulaHeatmap（接收 timeZone prop，UTC 步长 + site_tz 切日，跟后端 heatmap 分桶口径对齐）/ `GitHubRepoCard` 推送时间 / `BlockAnnotation` 批注时间 / `MomentEmbed` 说说嵌入时间 全部走 `useThemeContext().timeZone` + `formatDateInTimeZone` / `datePartsInTimeZone`。
  - **评论问候**：5 份 CommentForm 副本的「早上好 / 晚上好」按 `site_timezone` 当前小时算（Intl.DateTimeFormat 取 hourCycle:'h23'），跨时区站长 / 访客都跟站点一致。
  - **Admin**：13 处 `toLocaleString*` 切到 `formatWithAdminTimeZone`（SyncSitesPanel / SystemUpdatePanel 3 处 / NotificationBell / AiLogs / Assistant 2 处 / Analytics / Footprints / Profile 2 处 / Security）；新增 `adminDateYMD` / `adminDateYMDHM` helper，PostEdit / PostCreate / PageEdit 的 `<input type="datetime-local">` 初值按 `site_timezone` 渲染，跟后端 `parsePostPublishedAt` 的 `siteclock.Location()` 解析往返一致；SystemStatusPanel 左下角时钟按 `site_timezone` 跳动，远程站长能看到「站点所在地」的当前时间。
- **影视模式标题层级收敛**：`VideoPostBody` 不再渲染 h1，h1 统一由 6 主题各自的 PostPage 渲染。Renascent 双 h1 / Utterlog meta 倒置 / Nebula 缺过渡 / Azure-Chred-Flux 缺 hero 替代物 都修好。`web/styles/video-post.css` 删掉无用的 `.ul-video__title` 规则。
- **AIReaderChat 颜色透主题**：写死的 Azure 蓝 `#0052D9` / `#e8f0fe` / `#fafafa` 等换成 `var(--color-primary)` / `var(--color-bg-soft)` / `var(--color-border)` / `var(--color-text-sub|dim)`。陪读卡片现在在 Chred 红 / Flux 绿 / Nebula 深紫 / Renascent 黑灰主题下都跟随主题色。
- **Schema.org Movie/TVSeries 微数据增强**：`/films/<slug>` JSON-LD 新增 `dateModified`，`datePublished` 没填 `meta.year` 时回落到 `postDateInput(post)`。

### 修复

- **RSS pubDate 错位**：之前一律取 `created_at` 而非 `published_at`，草稿先建后发的文章订阅源里日期错位（13 号入草、16 号发布会显示 13 号）。改为 `published_at` 优先、`created_at` 兜底，与列表排序 `COALESCE(published_at, created_at)` 口径一致。
- **`/coding` 今日 commit 计数偏移**：原本用 `new Date().toISOString().slice(0, 10)` 取「今日」键，浏览器本地与 UTC 跨午夜时格子错位。改为 `datePartsInTimeZone` 按 `site_timezone` 切日。
- **足迹 visited_at 解析错位**：`footprint.go:parseFootprintDate` 之前 `ParseInLocation(layout, value, time.Local)` 用容器时区（通常 UTC），+0800 用户填的「今天」被算成「站点时区今天 08:00」错位一整天。改为 `siteclock.Location()`。
- **Nebula「首页图块」后台 tab 失踪**：根因是 `sync-theme-styles.mjs` 只同步 css 不同步 theme.json，源码加 `"hero_tiles"` 到 `adminPanels` 后，运行时 `web/public/themes/Nebula/theme.json` 一直是老版本。脚本扩展为同步两类文件，6 主题的 manifest 也一并修齐。
- **分析 / 编码热力图跨午夜数据错配**：之前 logAccess 实时 UPSERT `ul_analytics_daily._total` 用 UTC 日期键，但 daily rollup 也用 UTC 日期键。+0800 站长晚上 8 点写文章会落到 UTC 次日，跟前端按站点自然日预期不符。所有 daily 分桶（含 ul_visitor_dates / ul_stats_post_daily）现在统一走 `siteclock.Location()`。

### 移除

- `web/components/blog/PostCard.tsx`：无任何调用方（6 主题都有自己的 PostCard 副本），死代码。
- 旧的 `<Button>` inline CSSProperties 实现：伪类写不出来 hover / focus / active 全失效，重写为 className composer 后由 `.btn` 类接管所有状态。
- 后台时区选择器的硬编码 15 项 `COMMON_TIME_ZONES` 数组与 `buildTimeZoneOptions()` 函数：被新 `TimezoneCombobox` 组件取代。

## [1.3.3] - 2026-05-16

### 新增

- **专业影视模式**：文章新增 `type='video'` 类型，承载多集 / 多线路可在线播放的影视内容（电影 / 剧集 / 综艺 / 动漫 / 纪录片）。复用 `ul_posts` 整套基础设施（评论 / SEO / RSS / 搜索），新增 `ul_post_episodes` 表（每集 `video_url` / `embed_url` / `platform` / `alt_sources` 多线路 / 时长 / 集封面）+ `ul_posts.meta` JSONB 列（影视元数据：导演 / 主演 / 类型 / 地区 / 年份 / 总集数 / 语言 / 豆瓣评分 / 豆瓣 URL / IMDb / 温馨提示）。
- **后台「娱乐 → 影视」管理**：左侧导航新增「影视」子项，独立 `/films` 列表页（status 过滤 / 搜索 / 海报缩略图 / 元信息 / 编辑 / 删除）+ 「新建影视」入口。`/films/create` 和 `/films/edit/:id` 复用 PostCreate / PostEdit 全屏布局，按 `type=video` 切换 UI：上方一整张「影视元数据」卡片 + 中间「剧集列表」（添加 / 上下移 / 删除 / 备线折叠 / 批量粘贴）+ 下方 Markdown 简介编辑器。
- **豆瓣 / NeoDB 链接一键导入**：元数据卡片右上角「链接导入」按钮调 `/media/parse`。后端 Douban 解析器升级为 JSON-LD + `#info` 块抓取，自动填充导演 / 主演 / 类型 / 上映年 / 时长 / 评分 / 制片国家 / 语言 / IMDb / 集数；NeoDB 走自家公开 API。封面 / 标题 / 简介按「字段为空才填」语义合并，不覆盖用户已手填的内容。
- **前台 `/films` 海报网格 + 筛选**：访客侧新增 `/films` 列表页，类型 tab（全部 / 剧集 / 电影 / 综艺 / 动漫 / 纪录片）+ 已筛选 chip（年份 / 地区可移除）+ 2:3 海报网格（集数徽章 + 豆瓣评分徽章 + 类型徽章）+ 上 / 下页分页。`/films/<slug>` 详情页复用主题 PostPage，自动按 type=video 切到 VideoPostBody 渲染：左海报 + 右元信息 + 16:9 自适应播放器 + 主线 / 备线 chip 切换 + 集数网格切集 + 温馨提示。播放器支持 YouTube / Bilibili / 腾讯 / 优酷 / 爱奇艺（iframe）和 mp4 / webm / m3u8（HLS 按需懒加载 hls.js，Safari 走原生）。
- **影视专属 SEO（schema.org/Movie & TVSeries）**：`/films/<slug>` 注入 JSON-LD 微数据（name / director / actor / genre / countryOfOrigin / datePublished / numberOfEpisodes / aggregateRating / image / inLanguage），Google 显示「电影卡片」rich snippet。OpenGraph 用 `video.other` type + 海报当 og:image。
- **影视 RSS 订阅**：`/api/v1/feed?type=video` 单独订阅影视、`?type=all` 混合两类、不带参数保持原行为（只发文章）兼容现有订阅者。

### 优化

- **`/posts/<slug>` 自动 308 redirect 到 `/films/<slug>`**：影视类型的 post 遇到走错门口的外链 / 旧书签时永久重定向，避免 `/posts/<slug>` 和 `/films/<slug>` 两套 URL 同时被搜索引擎收录（duplicate content）。
- **影视编辑页全宽布局**：`/films/create` 和 `/films/edit/:id` 加入 `fullWidth` 路由集合，与 `/posts/create` 享受同一套全屏（隐藏 main 滚动条 + 编辑区自接管内部滚动），不再被 1280px 居中容器卡住。
- **`getPosts` 前端 API helper 扩展**：新增 `type` / `video_type` / `region` / `year` / `genre` 参数，后端 `PostsListOptions` 用 JSONB `->>` 等值过滤 + `@>` 数组包含过滤；普通 `/posts` 调用不传新参数即可保持原行为。

### 修复

暂无。

### 移除

暂无。

## [1.3.2] - 2026-05-16

### 新增

- **Typecho 同步功能 + 完整 Typecho 插件**：后台「工具」新增「Typecho 同步」tab（与「WordPress 同步」并列），共享同一套同步基础设施。`ul_sync_sites` 加 `platform` 列区分两类站点；服务端 `/api/v1/sync/typecho/*` 是 `/api/v1/sync/wordpress/*` 的别名（同一组 handler），保证协议平台无关。同时新增 `typecho-plugin/UtterlogSync/`（Plugin.php / Action.php / lib/Exporter.php / lib/Client.php / lib/Logger.php / panel.php + README）—— 与 WordPress 版功能对齐：后台设置页、测试连接、网络诊断（4 路 cURL 探针）、AJAX 分批推送（categories → tags → posts → pages → comments）、实时进度条 + 日志、断点重试。
- **Nebula 主题首页 Hero 4 个图块自定义入口**：后台「主题管理 → 首页图块」配置 icon（FontAwesome / 图片 URL / 内联 SVG / 上传图片）+ 标题 + 链接，按数组顺序填充第 1-4 位。未配置时仍显示原内置默认图块（影音 / 代码 / 旅行 / 日常）保持 OOB 体验。图片走 `<span>` + background-image 渲染（不是 `<img>`），右键不会出现「查看图像」「另存为」；并跟随 tile 15px 圆角裁切。
- **全站统一图片放大灯箱（FLIP 缩放）**：新增 `Lightbox.tsx` 共享组件，文章内图 / 说说图片 / 多主题图块 全部走同一份代码。打开时图片从被点缩略图位置以 FLIP（First, Last, Invert, Play）技术连续放大到全屏；关闭时反向飞回原位。Esc / ←→ 键盘导航、滚动锁定、UI 工具栏（上一张 / 下一张 / 关闭 / 计数 1/N / 加载指示）全部内置。说说页之前的简陋 `position: fixed` 层已替换。
- **2 处 DB 迁移**：（1）legacy `coding_github_token` 自动合并到 `github_access_token` 后删除；（2）`ul_links.name` / `ul_rss_subscriptions.site_name` 等 4 张表的 HTML 实体（`Kevin&#039;s` 这类脏数据）启动期一次性 unescape；写入路径加 `textutil.NormalizeDisplayName` 兜底防新数据。

### 优化

- **默认主题切换为 Azure**：新装站点首屏渲染主题从 Utterlog 改回 Azure（6 处硬编码 fallback 同步更新：后端 fallback / 前端 `DEFAULT_THEME` / web/admin API client 等）。已激活其他主题的现有站点不受影响。
- **Coding 页面同步策略调整**：缓存 TTL 30 分钟 → 60 分钟，配合现有 30 天 stale-while-revalidate 模型，等同于「最多 1 小时数据延迟，平时永不阻塞用户」的 feed 订阅体感。GitHub API 调用频率减半。
- **GitHub Token 配置去重**：之前「设置 → 第三方服务 → GitHub」和「页面 → Coding」两处都有 Token 输入，互相覆盖让用户困惑。Coding 弹窗移除 Token 输入框，只保留 URL；Token 唯一入口移到设置页，弹窗内显示 Token 状态指示 + 跳转链接。
- **全站 FontAwesome 单源加载**：移除 `web/app/layout.tsx` 的 4 个 woff2 preload 标签 + `web/app/globals.css` / `api/admin/src/styles/globals.css` 的 12 个 `@font-face` 覆盖声明，统一只引官方 `https://static.utterlog.com/libs/fontawesome/7.2.0/css/all.min.css`。移动端弱网下不再被多源解析判定为重复源拖慢首屏。
- **Admin loading 视觉彻底统一为 `fa-spinner fa-spin`**：之前 6 种 loading 视觉混杂（Button 内 96×96 齿轮 SVG、5 处 `fa-circle-notch`、4 处手写 SVG 12 圆点环、vinyl-spin 死代码……）现在全部收敛到 FontAwesome 自带 spinner 动画。Button.loading / Spinner 组件 / 散写位置外观一致。
- **Admin 全站按钮收敛为方形 icon-only + tooltip**：主题管理 / 插件管理 / 友链管理 / 足迹管理 / 媒体管理 / 相册管理 / 文章管理 / 分类管理 / 标签管理 / 页面管理 / 同步授权页等 30+ 个工具栏按钮统一改成 `btn-square` + FontAwesome icon + `title` hover 提示。搜索按钮全站蓝色 magnifier 风格一致。
- **CSS 冗余清理**：删除 `body {}` 在 globals 里的 3 块重复声明（合并为 1）、各主题 21 处冗余 `box-sizing: border-box`（Tailwind preflight 已覆盖）、Renascent 主题 typography 重复字段、4 处过时 `-webkit-transition` + 3 处 `-webkit-overflow-scrolling: touch`（iOS 13+ 已无需）+ 2 处 transition 列表里的 `-webkit-filter`。
- **图片懒加载真正跟随滚动淡入**：之前 fade 只看 `data-loaded`，但 Chrome 原生 `loading="lazy"` 默认在视口外 ~3000px 就预拉图，导致用户滚到时图早就清晰摆好没有 fade 体感。现在引入 `data-img-visible` 维度（IntersectionObserver 标记），CSS 要求 `data-loaded=1 AND data-img-visible=1` 才解模糊。视口外图保持模糊，进视口才淡入。文章内图（`.blog-image`）走同一规则，删了与全站冲突的 `.loaded .blog-image img` 旧规则。
- **文章编辑工具栏点击不再滚回顶部**：所有 toolbar 按钮加 `onMouseDown={(e) => e.preventDefault()}` 防 textarea 失焦；helper 函数 `wrap` / `linePrefix` 等保存 `scrollTop` 并用 `focus({preventScroll: true})` 二层防御。包括文章编辑 + 页面编辑。
- **下载卡片视觉收尾**：`[download]` shortcode 渲染按钮改造 —— `<a>` 不再被全局 ExternalLink 套上 favicon / 外链 icon / hover preview（在 `components.a` 拦截 `md-download-btn` className 透传原生 `<a>`），主题 prose 链接的下划线 + 链接色用 `!important` 强制覆盖。卡片 `border-radius` 8px → 4px 与全站直角风格收口。
- **Nebula 主题文章正文粗体可见性**：`strong` / `b` 颜色从 `--nebula-white`（与正文同色 off-white）改为纯白 `#FFFFFF`，配合 700 weight 在 PingFang SC 等中文字体下视觉对比明显。

### 修复

- **文章编辑「自定义封面 URL」清空保存后端不更新**：后端 `UpdatePost` 的 `CoverURL` 字段改为 `*string` 指针，区分「没传字段」（nil 不动）和「传了空串」（清空到 NULL）；前端去掉 `coverUrl || undefined` 永远发送字符串。现在删 URL 保存能正确清空。
- **「主题切换」toast 文字误导**：之前失败提示「访客下次访问后生效」，实际是 Next.js options ISR 60s 缓存到期才刷新。文案改为「约 1 分钟后自动刷新」贴合实际。
- **Azure 文章页「友链更新」tab 可点 + 显示**：Azure 文章页 PostNavigation 友链 tab 因永久 disabled + tab 区可见性判断都用 `tab.items.length`（feeds 数据实际在 `data.feeds` 另一字段）一直点不动；本次把判断特殊化 feeds 数据源，并补上 `randomCoverUrl + LazyImage` 让友链卡片展示风景封面。
- **主题 CSS 改完前台不生效**：`web/themes/<T>/styles.css` 与 `web/public/themes/<T>/styles.css` 是「源 + 服务」双份机制；记忆里加了改源后必须跑 `docker compose exec -T web npm run sync:themes` 的规则。
- **Admin 文案改了不生效**：`t('key', 'fallback')` 的 fallback 仅在 i18n JSON 没此 key 时才用；记忆里加了「改 admin 文案要同时改 `api/internal/i18n/locales/*.json` 3 个语言文件并重启 api 让 embed.FS 重新加载」的规则。
- **HTML 实体显示问题**：友链 `Kevin&#039;s` 这种串前台原样显示。一次性迁移把 4 张表的脏数据 unescape，写入路径加 `NormalizeDisplayName` 兜底。
- **所有 toast emoji 装饰移除**：`✨ ℹ️ ⚠️` 不再出现在系统通知。`feedback_no_emoji_code.md` 规则扩展覆盖整个站点 UI。

### 移除

- Tools 页面「导入工具」tab —— WordPress XML 一次性导入已被「同步」插件流程完全取代，且没有 Typecho XML 标准，去掉避免误导。
- `coding_github_token` DB 选项 + 后端兼容读取分支（迁移到 `github_access_token`）。
- `vinyl-spin` keyframe + `.vinyl-spinning` / `.vinyl-paused` CSS 类（admin 无消费者，孤儿代码）。
- 4 处手写 SVG 12 圆点环 loading + Button 内 96×96 齿轮 SVG + 5 处 `fa-circle-notch fa-spin`（全部统一为 `fa-spinner fa-spin`）。

## [1.3.1] - 2026-05-09

### 修复

- **后台升级"提示了升级失败"但实际升级成功**：`SystemUpdatePanel.tsx` 的 `pollStatus()` 调 `verifyUpgradeApplied(expected, 60)` 写死 60s 超时，但真实升级流程包括 sidecar 拉镜像（~30s）+ 重建容器（~5s）+ 新 api 启动 + DB 初始化 + cron 启动（~15s）+ utterlog.io 缓存同步（~10s），总计经常 60-90s。导致升级实际还在跑，UI 已经报"升级未生效"。本次超时 60s → 240s（verify 内部命中任一成功信号就立即 return，加长只惩罚真失败，不延后真成功的反馈）。
- **错误语气分级**：之前所有 verify 失败都用红色 `toast.error('升级未生效 — ...')` 吓到用户。改成三档语气：
  - 网络/鉴权报错 → red error 保留（真坏了）
  - api 在响应、commit 已变（升级 OK，仅版本号字串没匹配，比如 docker label `version=main` 跟 BuildVersion `v1.2.3` 不对齐） → blue **info** "升级已应用，commit 已更新到 xxxxxxx，但版本号自动确认超时"
  - api 在响应、版本号没变（registry 没同步）→ yellow **warning** "升级超时未确认，等几分钟刷新再看"
  - 容器仍在旧版本（真没升级成功）→ red error 保留

## [1.3.0] - 2026-05-08

### 修复

- **后台升级在自定义安装路径下"未找到 docker-compose 文件"**：v1.2.5 加的 `probeComposeWorkingDir()` (用 docker compose label 自动探测真实安装目录) 实际从来没被触发，因为 `docker-compose.yml` 默认 `UTTERLOG_INSTALL_DIR=${UTTERLOG_INSTALL_DIR:-/opt/utterlog}` 让 env 变量永远非空，老逻辑「env 优先 → 非空就直接用 → label 探测被跳过」导致用户装在 `/opt/utterlog-custom/`、`/root/my-blog/` 等任何非 `/opt/utterlog` 路径时升级一律拿到错的 `/opt/utterlog` 然后报错。本次调整优先级 → docker compose label > env 变量 > `/opt/utterlog` 兜底。compose label 是 docker compose 自己起容器时打上的最权威路径，永远准确；env 变量退到 fallback（万一 label 探测失败 / docker socket 不可用时仍能用）。日志里也明确标出来源（`(来自 compose label)` / `(来自 UTTERLOG_INSTALL_DIR env)` / `(兜底默认)`）方便排查。

## [1.2.9] - 2026-05-08

### 优化

- **coding 缓存键加版本号 `v2` —— 强制让旧形态缓存失效**：本次后端 contributions 数据从「自然年 Jan-Dec」形态改成「rolling 365 天」形态，但 Redis 缓存保留 30 天 stale-while-revalidate，旧 key 命中会继续返回旧形态数据 → 用户升级后看到的还是 ~19 周老视图。`coding.go` 加 `codingCacheVersion = "v2"` 常量并把它前缀到 cache key 上 (`v2:<usernames>:<repos>:<token>`)，旧 `<usernames>:<repos>:<token>` 形态的 key 全部失配，新代码冷启动就拉新数据，30 天 stale 期里那些条目自然 TTL 失效不再占用。未来 contributions 形态再调时把版本 bump 到 v3 / v4 即可。
- **后端 coding contributions API 改成 rolling 365 天（修复"数量不对"）**：v1.2.7 前端把热力图改成 GitHub-style "今天落在最右、往前 1 整年"（53 周 / 12 个月）排版，但后端 `coding.go` 的 `currentYearContributionRange` / `emptyCodingContributions` 一直只取「自然年 Jan 1 到今天」(年中访问时只 ~18 周数据)，前端 `rollingDays` 过滤后只剩这一小段 → 热力图实际只渲染 ~18 列，看起来"数量不对，没有完整显示出来"。本次新增 `rolling365Range(now)` helper 返回 `[今天 - 364, 今天]`，`fetchGitHubContributionCalendar` 改用它向 GitHub 拉数据；`emptyCodingContributions` 同步改成 365 天 rolling 占位底盘。前端 53 周自动撑满，跨年边界正常。GraphQL `contributionsCollection` 接受任意 from/to 区间，跨年没问题。
- **coding 热力图等分页面宽度（12 个月 / 53 周）**：v1.2.8 / v1.2.9 一直用 `min-width / max-width 720~740 + gap 3-4px` 的 grid 布局，整张图被强制锁在 720~740px，跟页面内容区宽度脱节；某些容器里 cell 还会被拉到 60+px。本次彻底重写：`globals.css` 的 `.coding-heatmap` 改成 flex 布局，`.coding-heatmap-week { flex: 1 0 0 }` 53 个 week 等分父级宽度，cell 走 `width: 100%; aspect-ratio: 1` 自然变方块。整张图自动撑满页面内容区不留白边、不出现横滚（Nebula 960px 容器 cell ~15px / Azure ~1300px 容器 cell ~22px / 各主题随自己页面宽度变化），跟 archive 页 `.nebula-heatmap` 同款行为，cell 尺寸跨页面自动一致。各主题之前 v1.2.9/v1.3.0 加的尺寸覆写（Azure / Chred / Flux / Nebula / Renascent / Utterlog 6 份各自的 `min-width / max-width / gap !important`）全部移除。`page.tsx` 在 `.coding-heatmap` 元素上 inline 设的 `gridTemplateColumns` 在 flex 容器下被自动忽略，无需改 React。
- **Nebula 通用页宽度回到 960px**：v1.2.8 把 tags / categories / archive / search / links 这些页的容器从 960 临时拉到 1200，但跟 Nebula 首页 / 文章页 / coding 页统一的 960px 内容栏宽度对不上，破坏了全站视觉统一感。本次回退到 960px，跟其他页面对齐。tags / categories 多 chip 时换行多一些，但视觉一致优先。
- **Nebula footer 默认高度跟 header 对齐（64px）**：v1.2.8 footer 用 `min-height: 86px`，跟 header 的 `.nebula-header-inner height: 64px` 不齐。本次 footer `min-height: 86 → 64`、`padding 10/10`（v1.2.8 是 16/13）—— 默认无备案号 / 单行内容时跟 header 完全对齐；有备案号 / 多行内容时 min-height 不限制上界，内容自然撑开。

### 修复

暂无。

### 移除

暂无。

## [1.2.8] - 2026-05-08

### 修复

- **全主题 coding 页热力图尺寸 GitHub-style 收口**：globals.css 之前 `.coding-heatmap` 只有 `min-width: 920px` + `width: 100%`、没有 `max-width`，53 列 cell 在 Azure 1304px 内容区里被拉到 ~20px 巨型方块，远比 GitHub 真实贡献图（~11px）大。Nebula 之前自己写了一份 `min-width: 720 + max-width: 740 + gap: 3` 的覆写绕过这个问题，但其他主题没动。本次把 GitHub-style 紧凑（`min-width: 740 / max-width: 740 / gap: 3px`、`.coding-heatmap-week` 同 gap 3px）写进 globals.css，全主题共用一份；Nebula 那份覆写删掉避免漂移，仅保留绿色阶梯颜色覆写。
- **非 Nebula 主题（Azure / Chred / Flux / Renascent / Utterlog）的友链页 / 订阅页错位**：v1.2.2 把这两个共享客户端组件 (`web/app/(blog)/feeds/FeedsClient.tsx` / `web/app/(blog)/links/LinksClient.tsx`) 重做成 toolbar + className 驱动的新布局（`feeds-toolbar` / `feeds-view-toggle` / `feed-card-*`、`links-toolbar` / `links-view-btn` / `links-group-tab`），但相关 CSS 只在 `web/themes/Nebula/styles.css` 里写了，没给其他主题留 baseline。Azure / Chred / Flux 等渲染时拿不到任何样式 → toolbar 按钮散落 + 卡片裸奔。修复：把每个客户端组件拆成 `Nebula*View`（v1.2.x 新版本）+ `Legacy*View`（v1.2.1 inline-style 版本），原 `FeedsClient` / `LinksClient` 改成 `useThemeContext()` 主题分发器，Nebula 走新版、其他主题走老版。老版纯 inline 样式不依赖任何主题 class，跨主题安全；Nebula 版的视觉特性 (toolbar / 视图切换 / 随机骰子) 完全不污染其他主题。

### 移除

暂无。

## [1.2.7] - 2026-05-07

### 新增

暂无。

### 优化

- **升级流程 compose 文件双源拉取**：sidecar 之前只从 `utterlog.io/docker-compose.yml` 拉，下载失败就跳过。现在 utterlog.io 不可达时自动 fallback 到 `https://raw.githubusercontent.com/utterlog/utterlog/main/docker-compose.yml`；两源都不可达才放弃刷新（仍能继续后续的镜像拉取流程）。新封装 `try_fetch_compose()` 助手函数统一处理 HTTP/合法性校验，日志里清晰标出主源 / 兜底源命中情况。
- **升级流程镜像拉取双源策略**：默认 `registry.utterlog.io/utterlog/utterlog-{api,web}`；若 `docker compose pull` 失败（注册中心维护、网络抖动、限流），sidecar 自动 `export UTTERLOG_IMAGE_PREFIX=ghcr.io/utterlog` 重试一次 —— GHA 的 `docker-publish.yml` workflow 把每个 release 的镜像同时推到这两个 registry，GHCR 能完整顶替 registry.utterlog.io。注意要 `export`（不只是赋值）这样后面 `docker compose up -d` 子进程才会读到同一个 prefix，避免「拉了 ghcr 的但 up 时又去找 registry.utterlog.io」的不一致。两源都失败才报 `[TASK-END]` 退出。
- **Nebula coding 热力图视觉压缩回到 v1.2.6 紧凑感**：v1.2.7 把日期范围从「自然年 1/1~12/31」改成 rolling 365 天，年中访问从 ~20 周变成满 53 周，整张图占满 960px 内容区，视觉上比之前大得多。Nebula 加覆写：`.coding-heatmap` 的 `min-width` 920 → 720、`gap` 4px → 3px、加 `max-width: 740px` 不让它再撑满全宽；`.coding-heatmap-week` 同步把 gap 改 3px。单格回到 GitHub-style 的 ~11px，整体视觉跟 v1.2.6（部分年渲染）的紧凑感对齐。功能（rolling 365 天）保留不变。
- **Nebula footer 整体降 10%**：v1.2.7 用 `min-height: 96px` + `padding 18/14`（总 32px）解决「无备案号站点 footer 看着像被踩扁」，但放在已经有备案号 / 多行内容的站点上偏高了。本次 `min-height` 96 → 86、`padding-top` 18 → 16、`padding-bottom` 14 → 13（总 29px）—— 三个值各降约 10%，无备案站点底线仍稳定不踩扁，有备案 / 内容多的站点不再显得头重脚也重。
- **Nebula 首页"最新评论者头像墙"屏蔽管理员**：`LatestCommenters.tsx` 之前用 `exclude_admin=0` 把博主自己的评论也算进来，头像墙第一个永远是博主，喧宾夺主。改成 `exclude_admin=1`（API 端按 admin email + `user_id != 1` 双重过滤），只展示访客社区氛围；`per_page` 同步从 40 提到 60 留缓冲，dedup 后仍能稳定凑齐 20 个去重头像。

- **Nebula tags / categories / archive / search 等通用页 max-width 960 → 1200**：之前 960px 在 tags 页 chip 多时被迫频繁换行；archive / search / links 在大屏上左右留白偏宽。统一拉到 1200px，文章页（`.nebula-article` / `.nebula-post`）保持自己的窄栏不受影响。
- **Nebula 短内容页页脚贴底**：之前 `.nebula-main` 是默认 block 布局，短内容页（tags 空、categories 几个、search 无结果）`<Footer>` 浮在页面中部，下面一大片黑。改成 `display: flex; flex-direction: column`，`.nebula-frame` 加 `flex: 1 0 auto` 占满剩余高度把 footer 顶到视口底；内容长时 frame 自然撑开不影响。
- **全主题：侧栏 / 首页分类导航过滤掉 0 篇文章的分类**：之前侧栏 / 首页中部 hero tabs / 分类筛选条都直接 `categories.map` 渲染，新建但还没分配文章的分类（count = 0）会作为"空目录"留在 UI 上喧宾夺主。覆盖范围：Azure / Chred / Flux 的 `Sidebar.tsx`「文章分类」区（全部为空时整段隐藏）、Azure / Chred / Flux 的 `HomePage.tsx` hero 左侧 tabs、Nebula 的 `nebula-category-strip` 中部分类筛选条、Renascent 的 `renascent-category-strip` —— 统一在渲染前 `filter(c => (c.count || 0) > 0)`，并把 `allTabs` / `tabCount` / 自动轮播下标基数 / 边框最后一项判定 等所有依赖原 `categories.length` 的地方改成 `visibleCategories.length`，保证活跃 tab 索引、auto-rotate cycle、hero 高度全部跟实际渲染对齐。Azure 自定义 sidebar 路径里 admin 配进菜单的 0 count 分类也单独 `return null` 跳过。

- **Nebula 足迹页 Mapbox 底图改暗色 (dark-v11)**：之前 `FootprintMap.tsx` 把 style 写死 `mapbox/light-v11`，在 Nebula 暗主题里像页面中间嵌了一块大白板，跟周围撞色刺眼。改成 `useThemeContext()` 读 `theme.name`，命中 Nebula 时切到 `mapbox/dark-v11`；高亮国家的填充色 `#4f9cff → #80cfff` (Nebula sky 系)，描边色 `#0052d9 → #80cfff` 并把 opacity 从 0.18/0.38 提到 0.22/0.55，确保深底上仍能看清。`mapStyle` 加进 `useEffect` 依赖数组，主题切换会重建地图。Nebula CSS 同步加 `.footprint-mapbox-popup` 适配：popup tip 小三角（mapbox-gl 默认写死白色）按 8 个 anchor 方向各自翻成 `var(--nebula-card)`、popup 内容外层换蓝细边 + 更深的阴影、卡片分隔线翻深、hover 用 sky 蓝半透。
- **Nebula 通用页标题字体改 PingFang SC 栈**：`.blog-page-title-text` 之前用 `var(--nebula-font-display)`（Google Sans Display 英文优先 + 系统字体 fallback），中文标题在 macOS 上回退到 SF/Helvetica 字形偏单薄。改成 `'PingFang SC', -apple-system, ..., 'Microsoft YaHei', 'Noto Sans SC'` 栈，中文标题字形规整紧凑跟 macOS / iOS 系统字体一致；Windows / Android 走 YaHei / Noto SC 兜底；`.coding-page-title` 仍保留自己的 display 字体（页面定调不一样）。

### 修复

- **Nebula 首页文章每页数量没跟 admin `posts_per_page` 设置走**：`web/themes/Nebula/HomePage.tsx` 顶部写死 `const PER_PAGE = 10`，server 端 `/app/(blog)/page.tsx` 已经按 admin 选项 `posts_per_page` 拉了 SSR 首屏数据并把 `perPage` 作 prop 传过来，但 Nebula 完全忽略这个 prop。后果：admin 配 6 篇/页时 SSR 首屏 6 篇 + totalPages 按 6 算，但点分类筛选 / 翻页时 AJAX `fetchPage` 用 PER_PAGE = 10 重新拉 → 数量对不上、totalPages 也错位。修复：删掉模块级常量，析构 `perPage = 10`（fallback 跟 server 一致）作 prop，`fetchPage` 和 PostCard `index={(page-1) * perPage + index + 1}` 全部改用 prop 值。
- **Renascent 首页 PostCard 序号跨页冲突**：`(page - 1) * posts.length + index + 1` 在末页只显示 N 篇时（N < perPage），从下一页第一条会重新从前面的小数字开始，跟前页编号撞车。`posts.length` 是当前页实际数量不是固定值，根本不能当步长。改用 `perPage` 作步长，类型上 `perPage?: number` 早就声明了但一直没解构进函数体；这次解构 + 替换。
- **Nebula 说说工具栏"说说"标题客户端导航后变深灰看不见**：`MomentsClient.tsx` 的 `<span>说说</span>` 写的是 inline `color: #1a1a1a`，Nebula CSS 用 `[style*="color:#1a1a1a"]` 属性选择器翻成白。SSR 直接进 `/moments` 时 HTML 串里就是 `#1a1a1a` 选择器命中没问题；但用户从首页客户端路由跳过去时，React 在 DOM 上重设 inline style，浏览器把它规范化成 `rgb(26, 26, 26)` —— 原选择器失配 → "说说" 仍是 #1a1a1a 深灰，跟 Nebula 暗背景撞色几乎看不见，必须强制刷新才白。修复跟 v1.2.7「moments-tag-chip / moments-month-chip / moments-year-btn 改用类钩子」同思路：`<span>说说</span>` 加 `className="moments-toolbar-title"`，Nebula 用 `[data-theme="Nebula"] .moments-toolbar-title { color: var(--nebula-white) !important; }` 强覆盖；inline-style 属性匹配保留作兜底，并补 `rgb(26, 26, 26)` / `rgb(26,26,26)` 两种规范化形态，万一旧 SSR 缓存 / 旧 client 的 HTML 没带 class 也能命中。

### 修复

暂无。

### 移除

暂无。

## [1.2.6] - 2026-05-07

### 新增

- **后台升级日志改成模态框**：之前内联在升级面板中部，体验像"在页面里塞了一段终端"。改成 `<Modal size="xl">`，自带顶部状态条（spinner / ✓ / ✗ + start time）+ 60vh 高度可滚动正文 + 底部蓝色扫光进度条。模态框关闭后页面留一个"查看升级日志"按钮，状态还在的话能随时重开。
- **升级日志动态滚动 + 飘入动画**：每条新行 `class="upgrade-log-line"` 触发 `upgradeLogLineIn` 关键帧（opacity 0→1 + translateX -4px→0，0.28s ease-out）；`useEffect` 在 `log_tail` 变化时调 `scrollIntoView` 平滑滚到末尾哨兵，最新一行始终在视口里（docker / k8s logs 经典体验）。`prefers-reduced-motion: reduce` 用户偏好下自动关掉动画。
- **Nebula 菜单声明从 `footer` 改成 `category`（中部分类导航）**：admin 在「主题 → 菜单 → 分类导航」配的菜单项现在驱动首页中间的分类筛选条；不配时仍回退到自动列出所有分类（向后兼容）。

### 优化

- **Coding 页面热力图改成 rolling 365 天**：之前按"自然年 1/1 ~ 12/31"排版，5 月落在中间不符合 GitHub 风格。改成今天落在最右、往前数 365 天。
- **Nebula 文章 `<strong>` 加粗效果**：`font-weight: 600` → `700`（系统字体 / Google Sans Display / Noto Sans SC 都加载了 700 weight），`<b>` 标签也加进选择器。之前 600 + 颜色跟正文同色 `--nebula-white`，加粗几乎看不出。
- **评论提交后页面无感更新**：CommentList 的 `fetchComments` 加 `mode` 参数（initial / switch / silent），提交回复后走 silent 模式 —— 列表保持显示、新数据无缝替换、不显示 loading 骨架、不强制 smooth-scroll 到顶部。WordPress 风格"原地多一条卡片，其它结构不动"。
- **Nebula footer 没备案号时高度偏低**：`.nebula-footer` 加 `min-height: 96px` + flex 垂直居中，`.nebula-footer-row` 上下 padding 提到 18/14。无备案号站点 footer 不再像被压扁了。
- **后台版本号实时同步**：VersionBadge 之前用模块级 in-memory cache TTL 10 分钟，升级成功后左上角 pill 仍显示旧版本号要等 10 分钟或刷新页面。新增事件总线 `admin:version-changed`：SystemUpdatePanel 升级成功时 dispatch，VersionBadge 监听后立即清缓存 + 重拉。
- **后台铃铛红点实时同步**：之前 NotificationBell 60s 轮询，审批评论后红点不消失要等下一轮。新增事件 `admin:notifications-changed`：Comments 页面 `fetchCounts` 完成后 dispatch（覆盖审批 / 拒绝 / 删除 / 移到垃圾箱 / 恢复 全场景），铃铛立即重拉。保留 60s 轮询作为兜底。
- **后台路由切换不再全屏闪**：Suspense fallback 从 `<Spinner overlay />`（全屏遮罩）改成 `<RouteFallback />`（仅顶部 2px 蓝色不定进度条 + 透明主区域）。1.7MB 的 Analytics chunk 加载中也只有顶部一道扫光，侧栏 / 头部保持可见，体感顺滑。
- **Nebula 说说工具栏图标初始灰色 bug**：CSS 写的 `[style*="color:#7a7670"]`（无空格）跟 React 实际序列化的 `color: #7a7670`（带空格）匹配不上 → 图标保持原色 #7a7670 灰，强制刷新才白。修复：每条 inline-style 选择器都补带空格的版本 + 加 `i` 大小写不敏感标志。
- **Nebula 说说标签 / 月份弹出卡片配色**：之前用 inline-style 字符串匹配（不可靠），改用类钩子 `.moments-tag-chip` / `.moments-month-chip` / `.moments-year-btn`（含 `.is-active`），CSS 用类选择器强覆盖。默认半透白底 + 半透白字、选中态用 sky 蓝底 + navy 深字。
- **Changelog 渲染支持 GFM 表格 + 分隔线**：admin 后台和 utterlog.io/changelog 同步修复，`renderChangelog()` 加 GFM table parser → 输出 `<table class="changelog-table">`（紧凑边框 + 表头浅灰底 + zebra 行）；`---` 分隔线 → `<hr/>`。
- **后台"更新内容"标题只显示版本号**：`{info.latest.name || info.latest.version}` → `{info.latest.version}`。GitHub release name 经常带长描述，标题里啰嗦。
- **utterlog.io 静态版本代理**：utterlog-landing 站构建期生成 `public/api/version.json` + `public/api/releases.json`，所有用户的 utterlog 后台改成查 `https://utterlog.io/api/version.json`，不再直接打 GitHub API。N 个用户共享同一份 CDN 缓存，配额从 60/h（匿名共享 IP）→ 实质无限。GitHub API 仍是 fallback。
- **`version_source_url` admin 选项**：私有部署 / 企业 fork 可指向自己的 mirror（指 `<url>/api/version.json` 兼容 schema）。

### 修复

- **管理员评论 / 回复邮件诊断日志**：之前修复了管理员评论早返回不发邮件，但用户报告偶尔仍发。在 `sendCommentNotifications` 增加两条 `log.Printf` 诊断日志：命中 admin 跳过时输出"skipped — sender is admin"，没跳过时输出 `role / user_id / senderIsAdmin` 完整字段。下次出现可以直接看日志定位是 DB JOIN 没拿到 role 还是别的代码路径。

### 移除

- 暂无。

## [1.2.5] - 2026-05-07

### 新增

- **版本检查走 utterlog.io 自家代理（不再依赖 GitHub API）**：之前每个用户的 admin 后台都直接打 `api.github.com/repos/utterlog/utterlog/releases/latest`，匿名 60/h 配额（按 IP 计）经常爆 → 403 → 升级面板看不到新版本号。新架构：utterlog-landing 站构建期跑 `scripts/build-api-cache.js`，用 GitHub Actions 的 `GITHUB_TOKEN` 拉一次 release 列表，写到 `public/api/version.json` 和 `public/api/releases.json` 静态文件 → next build 自动导出 → Cloudflare CDN 缓存。所有用户的 utterlog 后台改成查 `https://utterlog.io/api/version.json`，**单一 token 在 landing 上，N 个用户共享同一份缓存，永远不会 rate-limit**。用户**不用配任何 GitHub Token**，开箱即用；国内访问也比直连 `api.github.com` 快得多。GitHub API 仍然是 fallback，主路径失败时自动切换。
- **`version_source_url` admin 选项**：私有部署 / 企业 fork 想用自己的 mirror，可以在 admin options 加 `version_source_url`（如 `https://your-mirror.example.com`），代码会自动去 `<url>/api/version.json` 拉取。空 → 用默认 utterlog.io。

### 优化

- **升级日志输出格式参考 1Panel**：原 `[2026-05-07T15:30:20Z] sidecar starting in /opt/...` 改成 `2026/05/07 23:30:20 升级应用 [Utterlog] 任务开始 [START]` 风格 —— 时间戳本地时区 + 中文动作 + `[对象]` + 状态/`[标记]`，每一步语义清晰。容器名（`[utterlog-app-1]`）、安装目录、镜像 tag、digest 全部动态显示在日志里，肉眼能确认探测正确。
- **后台升级日志面板高亮**：`SystemUpdatePanel.tsx` 新增 `highlightLogLine(line)` 函数，按语义着色：时间戳 → 暗灰 / `[START]` `[TASK-END]` → 琥珀加粗 / `[xxx]` 容器名/路径/镜像 → 天蓝 / `成功` → 亮绿 / `WARN` → 黄 / `ERROR` `失败` → 红。容器外观也调整：背景 `#0f172a` → 更深的 `#0a0e1a`（终端感）+ 圆角 6px + 顶部状态徽标分割线 + max-height 280 → 360px。
- **GFM 表格在 changelog 渲染中支持**：admin 后台 `SystemUpdatePanel.tsx` 的 `renderChangelog()` 之前不识别 `| col1 | col2 |` + `|---|---|` 表格语法，release notes 里的对比表都显示成原文 raw 字符。补上 GFM table parser → 输出 `<table class="changelog-table">`，新增 CSS（紧凑边框 + 表头浅灰底 + zebra 行）。`---` 分隔线 → `<hr/>` 也补上。utterlog-landing 的 `app/changelog/page.tsx` 同步修复。
- **后台升级面板"更新内容"标题只显示版本号**：`{info.latest.name || info.latest.version}` 改成 `{info.latest.version}`。GitHub release name 经常是 `v1.2.5 — upgrade works on any compose project name` 这种长描述，标题里啰嗦。现在固定显示 `更新内容 — v1.2.5`。

### 修复

- 暂无。

## [1.2.4] - 2026-05-07

### 修复

- **后台一键升级在自定义 compose 项目名下静默失败**：sidecar 脚本写死 `docker inspect utterlog-api-1`，但 docker compose 给容器命名是 `<project>-<service>-<index>` —— 项目名取决于安装目录的 basename（或 `COMPOSE_PROJECT_NAME` env / `name:` 字段）。装在 `/opt/utterlog-custom/`（1Panel 默认）/ `/root/my-blog/` 等任何非 `/opt/utterlog/` 路径，容器都叫 `utterlog-custom-api-1` / `my-blog-api-1`，全部 `docker inspect` 调用都拿不到容器，健康检查 120s 干等到超时，admin UI 报 "升级未生效"。
- **修复方案**：`api/internal/handler/system_version.go` 新增 `apiContainerName()` 助手 —— api 进程用 `os.Hostname()`（docker 默认把 hostname 设成短 ID）+ `docker inspect <id>` 反查自己的真实容器名；`webContainerName(api)` 通过 `com.docker.compose.project` label 反查同项目里的 web 容器。所有原本写死 `utterlog-api-1` 的地方（`probeComposeWorkingDir` / `probeAPIUploadsMountSource` / sidecar 健康检查 loop / sidecar 终态 digest 输出）改成用动态名字；sidecar 启动时通过 `API_CONTAINER` / `WEB_CONTAINER` 环境变量传递。
- **覆盖面**：未来任何用户不管装在哪个目录、用什么 compose project 名（`utterlog` / `utterlog-custom` / `my-blog` / 大写小写下划线），后台升级按钮都能找到自己的容器、正确执行 pull / recreate / health check。
- **GitHub API 403 rate-limit**：`api/internal/handler/system_version.go` 三个 GitHub API 调用（`releases/latest` / `releases?per_page=20` / `commits/{tag}`）都没鉴权，云出口共享 IP 的 60/h 匿名配额一打就爆。新增 `applyGitHubHeaders(req)` 助手，admin 配了 `github_access_token` / `coding_github_token` 时自动加 `Authorization: Bearer ...`，配额从 60/h 涨到 5000/h。403 错误信息也明确化（提示去后台填 token），不再是裸的 "github API 403: ..."。
- **后台升级面板"升级未生效"误报**：`SystemUpdatePanel.tsx` 的 `verifyUpgradeApplied` 之前只看 version 字符串严格相等，dev 安装（BuildVersion='dev' 永不变）/ 生产 `:latest` 还没同步 / 用户 compose 锁定具体 tag 这些场景都会被卡 60s 然后误报 "升级未生效"。改成三层成功信号（version 等式 / commit 变化 / built_at 变化）任一命中即成功，超时 60s → 180s，错误信息显示实际拿到的 version + commit。
- **生产 named volume 模式下 sidecar 日志看不到**：`docker-compose.prod.yml` 用 `uploads:/app/public/uploads`（命名卷），api 读卷里的 upgrade.log；sidecar 写到 `$INSTALL_DIR/uploads/upgrade.log`（宿主目录），两个完全不同的物理文件，admin 看不到 sidecar 真实输出。新增 `probeAPIUploadsMountSource()` 探测 api 容器 `/app/public/uploads` 的实际挂载源（bind 返宿主路径 / volume 返卷名），api 启动 sidecar 时把同一个源也挂载给 sidecar（`-v <source>:/api-uploads` + `API_UPLOADS_DIR=/api-uploads`），双方写读同一个文件。
- **安装目录写死 `/opt/utterlog`**：`runUpgrade()` 之前默认 `installDir = /opt/utterlog`，1Panel 装在 `/opt/utterlog-custom/` 或自定义路径直接报"找不到 docker-compose 文件"。新增 `probeComposeWorkingDir()` 用 `com.docker.compose.project.working_dir` label 自动探测真实路径，环境变量 / 兜底逻辑保留。
- 停留在 v1.2.4 及更早版本的用户需在服务器上手动跑一次 `docker compose pull && docker compose up -d` 摆脱旧容器名探测 bug，后续升级恢复一键。

## [1.2.3] - 2026-05-07

### 新增

- **Nebula 顶部进度条 `<TopProgress />`**：拦截全站 `<a>` 点击 + `popstate`，路由切换时顶部 2px 蓝色进度条带流光动画爬到 90%、`usePathname` 变化后跳到 100% 淡出；10s 兜底超时；支持 capture 阶段拦截，避免被业务 `stopPropagation` 截掉。
- **首页分类 tabs stagger fade-in**：切分类时旧卡片留位 + `.is-loading` 半透明，新数据回来用 `nebulaListItemIn` 关键帧错峰 30ms 飘入；按钮 hover `translateY(-1px)`、`:active` `scale(0.96)` 弹簧反馈；`prefers-reduced-motion` 自动关掉动效。
- **Nebula footer 回到顶部按钮**：贴在 footer 右内边距 20px、垂直居中、container 之外，36×36 squircle + 毛玻璃 + 蓝细边；滚动 ≤ 400px 时 visibility:hidden 占位不抖动；hover scale(1.12)。
- **Header logo / 站名 hover 中心放大**：logo 图块 / 渐变 mark / 纯文字站名都加 `transform-origin: center` + 弹簧 cubic-bezier 过渡，hover 1.15x；纯文字模式 `display: inline-block` 让 transform 生效。
- **/search 搜索结果页与 header 弹出搜索框样式统一**：input 44px 胶囊形 + 左 leading 放大镜 + sky 蓝胶囊 submit 按钮（深底字），共用一套 Nebula 视觉语言。
- **Nebula 段落点评弹窗改 `position: fixed`**：基于 trigger `getBoundingClientRect` 实时计算 `left/top`，监听 `.blog-main` + window 滚动 + resize 同步跟随；视口右溢出自动左移、最左 12px 安全边距。彻底脱离文档流，不被父级 overflow 裁切，绝不影响段落 box。
- **OG / Twitter Card 图片兜底**：`/[...permalink]` 路由原本只设 title/description，没 og:image —— 社交平台分享出来一直是占位卡片。现在跟 `/posts/[slug]` 一样用 `post.cover_url` 优先 + `randomCoverUrl(post.id)` 兜底，X / Telegram / 微信抓出来都有大图特色封面。

### 优化

- **代码块底色 `#0a0d14`**：之前 `--nebula-input` 是 `#121212`，跟文章卡片底色 `#131314` 仅差 1 个亮度档，代码块边界肉眼看不出来。改成更深的蓝调近黑（GitHub-style 嵌入感）。Prism token 配色（蓝/绿/橙/黄）在新底色上对比度更高、更易读。
- **页脚四个图标按钮统一成"logo 框"风格**：音乐 / RSS / Utterlog logo / 登录 全部 24×24 squircle + `border: 1px solid rgba(128,207,255,0.2)` + 半透深底，图标 16×16 居中。RSS 图标从 `fa-square-rss` 换成 `fa-rss`（外层方框已由按钮自身提供，避免方中带方）；登录占位 `fa-light fa-user` → `fa-solid` 跟其它视觉重量对齐。删掉了之前重复声明 `.nebula-footer-auth-btn` 的旧规则（让登录按钮用统一规则）。
- **Footer 已登录菜单对齐**：`.nebula-footer-login-menu-item` 全部规则加 `!important`（特异性 0,2,0），覆盖 `.nebula-footer-links a` (0,2,1) 偷过来的 `padding: 4px 8px / gap: 4px / font-size: 12px`。现在 `<Link>(a)` 和 `<button>` 两种 tag 视觉完全一致：相同 padding/gap、图标固定 16px 列宽、基线对齐。
- **ICP 备案盾形 icon 默认翻灰**：之前 `fill: var(--nebula-blue-accent) !important` 永久覆盖成蓝色，跟旁边备案号"默认灰、hover 高亮"的一致体验对不上。现在默认 `fill: rgba(225,231,238,0.5)` + hover 才恢复天蓝，加 `transition: fill 0.2s` 平滑淡入。
- **AIReaderChat 折叠卡片样式精炼**：右侧多余的 `fa-message-bot` 图标删掉；卡片 `border-radius: 12px` + `backdrop-filter: blur(20px) saturate(160%)` 毛玻璃 + 蓝细边；折叠态 hover 上抬 1px + 蓝边亮档 + 蓝光阴影；AI 角标 / 用户气泡 / 发送按钮全部翻 sky 蓝底 + navy 深字（跟"提交评论"按钮一致的对比策略）；推荐问题按钮加 hover 反馈。
- **AIReaderChat / AIChatBubble 取最后一个 `<footer>`**：Nebula 的 PostPage 里有内嵌的 `<footer class="nebula-post-foot">` 装文章 tags，DOM 顺序在主 `.nebula-footer` 之前。`querySelector('footer')` 拿到它就让陪读卡片去躲那个内层 footer，结果反而被推到视口顶部。改成 `querySelectorAll('footer')` 取最后一个。
- **AIReaderChat scroll-aware lift 加上限**：用 `cardRef` 实测卡片高度，`maxLift = viewportH - cardH - 16` 双向 clamp；`rect.top` 用 `Math.max(0, ...)` 兜底。在小视口 / footer 巨大 / footer 已滑过视口顶部等极端场景下卡片不再消失。
- **Nebula AI 聊天气泡（AIChatBubble）暗色适配**：用类钩子（`.ai-chat-bubble-fab` / `-panel` / `-msg--user|assistant` / `-input` / `-send` 等）整体翻深；浮标和发送按钮用 sky 蓝 + navy 深字；assistant 气泡半透蓝调 + 蓝细边。
- **段落点评弹窗暗色 + 抬升一档**：`.block-annotation-panel` 用 `#1a1d22`（比 `#121212` 浮起一档）+ 蓝细边 + 双层阴影 + 毛玻璃；输入框单独翻 `rgba(0,0,0,0.35)` 避免再次撞色。
- **LatestCommenters 头像去重**：之前用 `(author_name || author || author_email || id).toLowerCase()` 单一兜底字段，同一人不同评论里 name 大小写 / 空白 / 空缺不一致就 dedup 失效。改成 `email + name + avatar_url` 三键交叉判断，任一命中就跳过。
- **代码高亮 Prism token 配色**：之前 `pre code { color: var(--nebula-white) !important }` (specificity 0,4,2) 把 prism-tomorrow 所有 `.token.x` (0,2,0) 都吞掉，代码块一片白。去掉 white 强制覆盖 + 新增 Nebula 蓝调专属 token 调色板（keyword/string/number/property/tag/operator 各自配色）。
- **首页"边读边聊"卡片下沉避让 footer**：之前用静态 `footer.offsetHeight` 当 bottom，卡片永远悬浮在半空 + 滚到底盖住 footer 顶部（吃掉回到顶部按钮）。改成跟 MiniMusicPlayer 一致的 scroll-aware lift：默认 `bottom: 24` 贴底，footer 进入视口才上推。
- **字体托管全部转到 static.utterlog.com**：`Google Sans` / `Google Sans Text` → `Google Sans Display`（一套字重）；`Noto Sans SC` 也从 Google Fonts 换成自托管。Nebula 主题不再依赖 fonts.googleapis.com，国内访问更快。

### 修复

- **博主回复评论会发邮件**：`sendCommentNotifications` 的 reply 路径只检查 parent 是否 admin、不检查 sender 是否 admin。改成算完 `senderIsAdmin` 后直接 early-return，admin 的所有评论 / 回复一律跳过两条邮件路径。
- **评论邮件里访客信息不全**：原代码 `go LookupAndStoreGeo(...)` 和 `go sendCommentNotifications(...)` 两个 goroutine 并行起跑，邮件几乎一定先于地理查询完成 → 模板里 `{{.IPLocation}}` / `{{.CountryCode}}` 全空。改成同一个 goroutine 串行，邮件能拿到完整 IP + 国旗 + 城市/省份。
- **AIReaderChat × 关闭按钮无响应**：组件订阅了 `dismiss()` 但没读 store 的 `dismissed` 状态，也没调 `mount()`。补上 `useReaderChatStore(s => s.dismissed)` 订阅 + `mount()/unmount()` 生命周期 + `if (dismissed) return null`。点 × 立刻消失，强制刷新或切文章才会重新出现。
- **博主评论显示等级标签**：`comment.level && comment.level > 0` 没排除 admin —— 博主自带 crown 角标，又叠一个 `Lv.x` 标签视觉冗余。所有 5 处 CommentList 加 `!comment.is_admin` 排除。
- **首页 AIChatBubble 整体浅色**：组件 inline 写死白底 + #1a1a1a 字 + 蓝按钮白字，跟 Nebula 暗主题撞色。补上类钩子 + Nebula 暗色覆盖。
- **footer ICP 盾形图标默认显示蓝色**：`.nebula-footer-icp-icon path { fill: blue !important }` 之前永久覆盖，hover 没有变化。改成默认灰、hover 才蓝。
- **CommentForm 提交按钮蓝底白字看不清**：Nebula 主题的 `--color-primary` 是浅蓝 `--nebula-blue-accent`，浅蓝底上白字对比度差。加 `className="comment-submit-button"` 钩子 + Nebula 翻成 navy 深字。

### 移除

- **`<footer>` "重新打开陪读" 浮动按钮**：原本点 × 关闭后 footer 出现一个圆形 message-bot 按钮重新唤起卡片。按用户要求改为"关闭后只有强制刷新才重显"，简化交互。

## [1.2.2] - 2026-05-07

### 新增

- **Nebula 暗色科技主题**：电紫强调 + 深蓝表面 + 玻璃质感卡片 + 蓝调发光阴影。覆盖 Header（Alimama 方圆体 logo + admin `site_brand_mode` 联动）、首页（说说磨砂胶囊 + 4 个爱好图块 hover 弹跳 / 文字徽章 + 评论者头像墙 hover 弹评论详情 + 分类切换不变 URL + 统计 inline 在 § ARTICLES 行）、文章页（横幅嵌标题 + 思源宋体 h2-h6 + 苹方正文 + Google Sans Code 代码 / Prism + 右侧 fixed sticky TOC + H2 蓝胶囊徽章 + h3-h4 蓝方块前缀 + 表格行列双向网格 + 表头大写字距 + 评论 thread 包裹主评和回复气泡 + @mention popup 翻深色 + 边读边聊浮窗整套深色适配）、底部多行结构页脚（建站天数 + 总浏览 + 实时在线 + 最近访客地）。
- **足迹国旗装饰**：文章封面右下角自动显示该文涉及国家国旗（Nebula 主题 36×36 圆角，其他主题 50×50 不变）。
- **PostNavigation 友链卡随机封面**：RSS 拉不到友链文章特色图，改用 `randomCoverUrl(hashFeedSeed(link))` 取稳定的 img.et 占位图，每条 feed 用 djb2 哈希链接得到不同的整数 seed，刷新不闪、4 张卡 4 张图。
- **首页"最新评论者头像墙"**：首页底部一排圆头像（10–20 个，按昵称去重），hover 弹出磨砂玻璃 popup 显示该用户最新评论内容 + 文章标题 + 时间，点击跳到对应评论锚点。

### 优化

- **`randomCoverUrl` regex 放宽**：`[?&]r=\d+` → `[?&]r=[^&#]*`。之前 admin 设置 `r=abc` 等非数字 seed 时 regex 不匹配，会去 else 分支追加第二个 `r={id}` 参数，img.et 收到两个同名参数行为不可预测。现在任何 `r=<value>` 都会被替换成 `r={post.id}`，每篇文章拿到稳定唯一的随机封面。
- **AISummary 图标**：`fa-wand-magic-sparkles`（魔法棒） → `fa-microchip-ai`（AI 微芯片），更切题。共享组件，所有主题受益。
- **评论列表头像方→圆**：CommentList 三处 inline `borderRadius: 0` 全部改 `'50%'`，跟现代 UI 风格一致。共享组件。
- **PostNavigation 友链 tab 也按 `pageSize` 切片**：之前 feeds tab 不分页全部渲染，现在跟其他 tab 一样切片，Nebula 传 `pageSize={4}` 时友链卡也只显示 4 张。
- **CommentList / CommentForm / AIReaderChat 加 className 钩子**：`comment-card` / `comment-card--reply` / `comment-thread` / `comment-form` / `ai-reader-chat--collapsed` / `ai-reader-chat--open`，便于主题精准 override 而无需改 inline style。共享组件不动 inline 样式，其他主题不受影响。

### 修复

- 友链 tab 多张卡片可能拿到同一张占位图：原因是 `randomCoverUrl` 直接把整段 link URL 当 `r=` 传给 img.et，长 URL 被服务端截断或归一化后彼此变成相同 seed。修复见上面"`randomCoverUrl` regex 放宽" + 友链卡新加的 `hashFeedSeed()` djb2 哈希。

### 移除

- 暂无。

## [1.2.1] - 2026-05-05

### 优化

- **统计表前缀统一为 `ul_stats_`**:`ul_analytics_daily` → `ul_stats_daily`、`ul_visitor_dates` → `ul_stats_visitor_dates`、`ul_visitor_post_dates` → `ul_stats_visitor_post_dates`。`ul_stats_global` / `ul_stats_post_daily` 已是该前缀,本次对齐;`ul_access_logs` 不变(语义为"原始日志"非"聚合统计")。InitDB 自动 ALTER TABLE RENAME(IF 老表存在 + 新表不存在),老库平滑升级。
- **三个层面的"总访问量"统一口径**:footer `ArchiveStats` / 后台 `DashboardStats` / 后台数据统计页 `period=all` 全部走新增的 `handler.GlobalStats()` helper,直接读 `ul_stats_global` 单行 O(1)。之前 `DashboardStats` 用 `COUNT(*) FROM ul_access_logs` 会随 90 天 prune 而"变小"。
- 前端 `PageViewTracker` 删掉 `isAdmin` gate。v1.2.0 起后端"管理员也计入访问"是用户明确决定;前端再 gate 反而让管理员的浏览只 +view_count(走 SSR `?track=1` 路径)而不写 `access_logs`,造成"明细看不到管理员、但 view_count 涨了"的不一致。前后端口径统一为「全部都计入」。

### 移除

- `AccessLogger` middleware:函数体已退化为 `path filter + c.Next() + _ = path` 实际无副作用(v1.2.0 时为防与 `/track` 双计已停止写 access_log)。`main.go` 同步删 `r.Use(handler.AccessLogger())` 调用,以及只此一处用到的 `skipLogPrefix` / `assetExt` 常量。
- `CleanupBotLogs` / `CleanupBotLogsPreview` handler 与对应的两条 admin 路由(`POST /admin/analytics/cleanup-bots`、`GET /admin/analytics/cleanup-bots/preview`)。这是为旧版 `AccessLogger` 双写产生的"visitor_id 空、UA 真实"行清理用的工具,middleware 不再写,这种行也不再产生,无前端调用。
- `EnrichGeoIP` handler 与 `POST /analytics/enrich-geoip` 路由。`logAccess` 已经在写入时异步补 GeoIP,没有积压需要批量回填,亦无前端调用。
- `InitStatsSync()` 空 hook(v1.2.0 起只剩函数声明)以及 `main.go` 里的调用。
- `web/next.config.js` 的 `experimental.staleTimes` 配置:Next 16.2.4 默认 `staleTimes.dynamic = 0`,显式写 0 是 no-op,删除以保持配置最小化。

## [1.2.0] - 2026-05-05

### 新增

- **永久不丢失的实时统计系统**。新增 3 张永久不可删表：
  - `ul_stats_global`：1 行站点级累计计数器（`total_views` / `total_uniques` / `first_event_at`），footer "总访问" 现在 O(1) 读这里。
  - `ul_stats_post_daily`：每篇文章每日 PV/UV，文章历史曲线的来源。
  - `ul_visitor_post_dates`：每篇文章每日访客唯一去重表，per-post UV 的真相源。
- 站点 PV、文章 view_count、日聚合（`_total` 维度）现在事务化原子写入，单次访问一个事务，不再依赖每日 cron。
- 首次启动自动从历史数据回填 `ul_stats_global`：现存 `ul_access_logs` 行数 + `ul_analytics_daily` 中 prune 早期日期的 `_total` 聚合 + `ul_visitor_dates` 累计 distinct 访客。

### 优化

- footer "总访问量" 不再随 30 天 prune 而"变小"。`ArchiveStats` 接口由 `COUNT(*) FROM ul_access_logs` 改读 `ul_stats_global.total_views` 单行 O(1)。
- 站点 PV / UV / 维度日聚合改为**写入时实时累加**（UPSERT），不再等 cron。今日数字立刻可见。
- `rollupRetentionDays` 由 30 天提升至 90 天（`ul_access_logs` 热数据保留期）。永久数字现已在 `ul_stats_global` / `ul_analytics_daily`，`access_logs` 仅作"最近访客 / 维度 breakdown"的明细。
- 取消 `logAccess` 的 30 秒去重 + 60 秒速率闸（≥8 hits 拒绝），刷新就 +1。
- 取消管理员 skip：管理员自己访问也计入 PV / view_count。
- 取消文章 SSR `?track=1` 路径上的 `IsBot` UA 检查 —— 该路径 UA 永远是 Next.js 的 `node`，原检查导致每个真实访客的 SSR 渲染都被拦下不计数。bot 护栏保留在浏览器 `/track` 路径（UA 真实可信）。

### 修复

- 修复 `ul_posts.view_count` 与 `ul_stats_post_daily.views` 漂移的双计 bug：旧版 `logAccess`（浏览器 /track）和 `IncrPostViews`（SSR `?track=1`）都在累加 daily.views，一次 F5 文章被 +2。现 daily.views 由 SSR 路径独占。

### 移除

- 删除死代码 `IncrTotalViews()` / `GetTotalViews()` / Redis `stats:total_views` —— PV 真相已迁移到 SQL。
- `analytics_rollup` 不再聚合 `_total` 维度（由 `logAccess` 实时写入）；维度 breakdown（browser / os / device / country）仍保留 cron 滚动。

## [1.1.9] - 2026-05-04

### 优化

- **阅读数改为 WordPress 风格的服务端同步 +1**:文章详情页 SSR 拉取数据时(`/api/v1/posts/:id?track=1`)后端在同一请求里完成 `UPDATE view_count = view_count + 1` 并返回 +1 后的值,渲染出来的 HTML 数字就是新数字。
- **不再依赖客户端 /track 异步路径** 来统计阅读数,关 JS / 浏览器拦截 / 网络抖动也能正常计数,刷新页面就 +1 不丢。
- **整个数据流减少一次客户端请求**:文章卡片不再走客户端 fetch 实时拉数字(v1.1.8 的 `LiveViewCount` 客户端组件删除),完全靠 SSR 同步 +1 后的值。
- 后端 `/track` 现在只负责访客明细 / 在线访客 / 全站 PV 统计,不再 IncrPostViews,数据流更清晰。

### 修复

- 修复"点击进文章 → 阅读数 +1 → 回首页阅读数仍然是旧值"的体验问题。改造后:点击进文章时服务端就 +1,首页 SSR 直接读 DB 拿最新值;Router Cache / 浏览器缓存还可能让首页延迟刷新,但即便延迟,**数据本身是真实的**,而不是 v1.1.8 之前那种"客户端 +1 没成功 → DB 没真的改"的错位。
- 移除 4 个主题(Azure / Flux / Chred / Utterlog)文章页 cosmetic `+1` 显示逻辑(SSR 已经拿到 +1 之后的值,不再需要乐观补 1)。

### 移除

- 删除 `web/components/blog/LiveViewCount.tsx`(v1.1.8 引入的客户端 fetch 组件,被服务端 +1 取代)。

## [1.1.8] - 2026-05-04

### 修复

- 接续 v1.1.7 的修复。v1.1.7 设的 `experimental.staleTimes.dynamic = 0` 在 Next 16.2.4 实际是默认值,等于无操作,文章卡片在首页仍可能显示旧的阅读数。改成更直接的方案:新增客户端组件 `LiveViewCount`,每次卡片 mount 都向 `/api/v1/posts/<id>` 发一次 `cache:'no-store'` 的请求并把数字替换为最新值。Azure / Flux / Chred / Utterlog 四个主题的 `PostCard.tsx` 全部接入。无论 Router Cache、bfcache 还是浏览器其它隐性缓存,数字都会被客户端兜底更新。

### 移除

暂无。

## [1.1.7] - 2026-05-04

### 修复

- 修复点击进入文章后再回首页,文章阅读数 / 评论数显示不更新的问题(必须强制刷新才能看到新数字)。原因是 Next.js 客户端 Router Cache 默认对动态路由保留 RSC payload,导航回首页直接 replay 缓存,绕过服务端拉数据。`web/next.config.js` 加 `experimental.staleTimes.dynamic = 0`,强制每次导航重新拉数据;静态页面继续保留 5 分钟缓存。后端 view_count 和 /track 完全正常,本次只是前端缓存策略调整。

### 移除

暂无。

## [1.1.6] - 2026-05-04

### 新增

- 数据统计支持 6 个时间窗口:**24 小时 / 7 天 / 30 天 / 当年 / 近一年 / 全部**。后台 → 数据统计页右上角切换器对应新增 3 个长周期。
- 新增 `/api/v1/analytics/breakdown?period=&dimension=` 统一接口,返回任意时间窗口内的访问次数 / 唯一访客 / 浏览器 / 操作系统 / 设备 / 国家分布(含每项 ratio 比例)。`dimension=all` 一次性返回 4 个维度。

### 优化

- 数据保留架构改为分层:`ul_access_logs` 仅保留**最近 30 天**原始行,超期前会被聚合到永久表 `ul_analytics_daily`(每天每维度一行,带 visits + unique_visitors)。"全部 / 当年 / 近一年" 等长周期查询走 UNION(daily 聚合 + 最近 30 天 raw),保证历史数据永不丢失。
- 唯一访客在跨日窗口的精度问题:新增 `ul_visitor_dates(visitor_id, date)` 永久表,记录每位访客每天是否访问过。任意时间窗口的"唯一访客数"= `COUNT(DISTINCT visitor_id) WHERE date BETWEEN`,精确而非过计。
- 数据统计→**最近访客** 卡片限制为最近 7 天 + 上限 1000 条,卡片标题副文字加"最近 7 天 · 上限 1000 条"。
- 概览面板的浏览器 / 操作系统 / 设备 / 国家分布列表项 JSON 字段统一为 `{name, code, count, ratio}`(原先 devices 用 type、countries 用 country,字段名不一致),前端 IconStatList / CountryRow 同步更新。
- 启动时新增 `StartAnalyticsRollupCron()`,每 24 小时把昨天及更早的数据聚合到 daily 表,然后删 30 天前的 raw 行。幂等(走 ON CONFLICT DO UPDATE),重跑安全。

### 修复

暂无。

### 移除

暂无。

## [1.1.5] - 2026-05-04

### 新增

- 新增评论邮件支持 bilibili 表情:`[:slug:]` 标记现在会渲染为对应的表情图(共 40 个),适用于"新评论""待审核评论""评论回复"三类邮件,图片走站点 `/emoji/bilibili/` 静态路径。
- 新增评论邮件展示访客来源:昵称同行右侧显示国旗 + IP + 归属地(省市),邮箱 / 网址独立两行,正文下方右下角显示完整时间戳(`2026-05-04 11:32:18`)。昵称如果填了网址会变成可点击链接。
- 新增密码重置邮件展示申请来源:申请来源块在重置按钮下方,显示触发请求的 IP、归属地、国旗与精确时间,便于账号主人核对是否本人发起。
- 新增评论回复邮件的退订能力:回复通知邮件页脚左侧"不想再收到回复通知?点击此处退订",链接走 HMAC 签名的 `/api/v1/unsubscribe/comment-reply?e=…&t=…`,handler 验签后写入 `comment_reply_optouts_v1` option,后续给该邮箱的回复通知会被自动跳过。退订成功 / 链接无效都会渲染独立确认页。
- 新增 Azure 主题侧栏欢迎卡片右侧无缝衔接:卡片往右溢出 1px 覆盖 sidebar 灰色 border-right,蓝色卡片不再有"分割线撞文章"的视觉断层。

### 优化

- 邮件模板整体重设计:卡片 4px 圆角、隐藏右上角域名、品牌 logo + 站点标题首行加 `aria-hidden`/`user-select:none`,屏幕阅读器与系统朗读会跳过 brand 行直接读正文;站点标题使用阿里妈妈方圆体,英文 fallback 链使用 Ubuntu;Powered by 改为单行居中、`Utterlog!` 加粗带链接(指向 utterlog.io)。
- 邮件链接全部加 `target="_blank" rel="noopener noreferrer"`,在 webmail 里点击不会替换掉邮件视图。
- 邮件正文移除装饰 emoji(⚠ / 🔗 / 📝 / 🔐 / ⏳ / 🎉),由文本和颜色承担语义;`verify_code` 邮件的提示 ℹ 改为内联 SVG。
- 待审核评论邮件标题加上文章名(链接到对应文章),meta 行结构跟新评论邮件统一,删除底部冗余的"文章 / IP 归属 / 提交时间"卡。
- 邮件主题去掉装饰 emoji(💬 / 🔐),保留纯文本主题。
- `model.LookupGeo` 导出供非评论场景(如密码重置)直接拿 IP 归属信息,不再误调 `LookupAndStoreGeo` 写入 commentID=0。

### 修复

暂无。

### 移除

暂无。

## [1.1.4] - 2026-05-03

### 新增

暂无。

### 优化

暂无。

### 修复

- 修复文章评论中深层回复链被多次重复渲染的问题(后台数据库正常,只在前端显示)。原因是 `CommentRow` 在每一层都重新调用 `flattenReplies` 扁平化,深度为 n 的子评论会被渲染 2^(n-1) 次;现把扁平化只保留在顶层 `depth === 0`,递归层不再二次扁平。Azure / Flux / Chred / Utterlog 四个主题以及公共 `components/blog/CommentList` 五处统一修正。

### 移除

暂无。

## [1.1.3] - 2026-05-03

### 新增

暂无。

### 优化

- 优化文章页底部「友链更新」板块，后端改为从 RSS 订阅缓存随机抽取 5 条，前端卡片重新布局为左上角站点名、右上角发布时间、底部悬停显示文章标题与「阅读原文」入口；卡片复用 16:10 网格槽位，没有真实封面时使用渐变底色与 RSS 水印保持视觉一致。
- 优化文章页底部相关板块的「换一批」按钮在友链更新 tab 下的行为，改为重新调用导航接口拉取新的随机 5 条订阅，比单纯翻页更符合换一批的语义。

### 修复

- 修复文章页底部「友链更新」tab 一直显示为禁用、有订阅缓存数据时也无法点击进入的问题。原因是 tabs 的启用判断使用了占位空数组的长度，feeds 实际数据走独立变量被忽略；现改为统一通过 `count` 字段判断，feeds 的 count 直接取真实订阅条数。

### 移除

暂无。

## [1.1.2] - 2026-05-03

### 新增

暂无。

### 优化

- 优化前台说说散落布局，未激活的卡片硬限制最高 280px 并裁掉超长内容，无论文字多长、配图多大都不会跨行覆盖下一行卡片；点击卡片激活后解除限制查看完整内容，配合鼠标悬停升顶逻辑保证视觉层次清晰。
- 优化前台说说卡片正文截断显示，配图说说限 2 行、纯文字说说限 6 行，配合外层硬限高让卡片高度真正可控。
- 优化 Coding 页面 GitHub 数据缓存策略，新鲜期从 1 小时调整为 30 分钟，过期后的容忍期从 6 小时延长到 30 天。30 分钟内访问命中内存 / Redis 缓存毫秒返回；过 30 分钟在 30 天内访问立即返回旧数据并后台异步刷新接力，避免冷启动或长间隔访问时同步等待 GitHub 接口造成 4-5 秒卡顿。

### 修复

暂无。

### 移除

暂无。

## [1.1.1] - 2026-05-03

### 新增

- 新增前台说说发布弹窗的推荐标签按最近使用动态聚合，默认展示 8 个，按每个标签最近一次使用时间倒序，不再写死 4 个固定关键词。
- 新增 `GET /api/v1/moments/recent-tags?limit=8` 接口，从已发布的说说聚合最近使用过的 mood 标签。
- 新增前台说说卡片散落布局的鼠标悬停自动升顶逻辑，光标移到哪张卡片，那张就自动浮到最上层，避免相邻卡片视觉遮挡正在阅读的内容。

### 优化

- 优化前台说说卡片单图显示，统一按卡片宽度的 16:9 比例渲染，不再跟随原图高度撑高卡片导致溢出行高、压住下一行卡片；点击图片仍按原始比例弹出大图查看。
- 优化说说发布与编辑流程，提交时新出现的 mood 标签会自动合并进后台 `moment_tags` 选项，管理员后台标签管理器无需手工维护即可看到全部用过的标签。

### 修复

暂无。

### 移除

暂无。

## [1.1.0] - 2026-05-03

### 新增

暂无。

### 优化

- 优化全站中文 UI 文案排版，统一按中文排版规范处理：中文相邻的省略号 `...` 全部改为 `…`、中文后紧跟的半角冒号 `:` 全部改为全角 `：`、中文上下文里的半角括号 `()` 改为全角 `（）`，覆盖 5 套博客主题与管理后台共约 200 处字符串。

### 修复

暂无。

### 移除

暂无。

## [1.0.9] - 2026-05-03

### 新增

暂无。

### 优化

- 优化前台文章、分类、标签、日期和分页等列表型链接的预取策略，减少 Next.js 自动生成的 `_rsc` 预加载请求数量。
- 优化前台首页 Hero 区数据加载，取消打开首页时把所有分类和模式组合一次性预拉的逻辑，改为切换 tab 时按需懒加载并把结果缓存在内存中复用，首屏减少大量 `/posts?per_page=1` 重复请求。
- 优化前台 Azure 主题首页 Hero 自动轮播，循环范围跟随后台配置的 sidebar 分类，不再切到 sidebar 之外的隐藏分类，避免出现"左侧 tab 没有反应但文章在切换"的错觉。
- 优化博客主题（Flux / Utterlog / Renascent / Chred）所有内部链接的预取行为，统一关闭 Next.js 默认 prefetch，避免视口可见或鼠标悬停时大量 `?_rsc` 请求触发。
- 优化前台 Coding 页面 SHIPPING LOG 分段显示，按"最近 3 天 / 本周 / 更早"三段分组，每段单独标题与天数计数，便于快速浏览近期与历史活动。
- 优化前台 Coding 页面所有日期与时间按后台设置的站点时区渲染，避免浏览器本地时区影响分组边界与时间显示。
- 优化公安备案图标改为使用本地静态资源 `/images/beian/ghs.png`，不再每次远程请求 `beian.mps.gov.cn`，加载更快也避免外部依赖。

### 修复

- 修复生产 `docker-compose.prod.yml` 在 `.env` 缺少数据库密码或 JWT 密钥时被 Compose 拒绝启动的问题，改为允许空值并把宿主机 `.env` 挂入容器，使 Web 安装向导写入的配置在重启后可被读取，外部数据库 / 外部 Redis 模式下的安装流程现在能完整跑通。

### 移除

暂无。

## [1.0.8] - 2026-05-02

### 新增

- 新增第三方服务里的高德地图和腾讯位置服务 Key 配置，为后续国内地理编码和说说位置反查提供统一配置入口。
- 新增同源位置反查接口，说说前台定位优先通过后端读取 Mapbox 配置解析城市名，并可使用高德、腾讯位置服务作为后续国内兜底。

### 优化

- 优化 Markdown 编辑器代码相关按钮图标，区分行内代码和代码块语言选择器。
- 优化说说来源显示，网页发布统一显示为 `网页`，兼容旧数据中的 `local`、`web` 和 `browser`。
- 优化关于页面配置弹窗的模板操作按钮间距，避免按钮文字贴近边框。

### 修复

- 修复新建草稿发布为正式文章时可能因 slug 唯一约束冲突导致发布失败的问题。
- 修复草稿从文章列表快捷发布时分类、标签和足迹等关联信息丢失的问题。
- 修复草稿编辑页会把草稿创建时间写入发布时间，导致首次发布不能使用当前发布时间的问题。
- 修复新建文章发布时后台选择的发布时间没有写入数据库的问题。
- 修复发布时间解析没有使用站点时区的问题，`datetime-local` 输入现在按后台时区设置解析。
- 修复旧数据补全 `published_at` 时会错误写入未发布草稿的问题，并自动清理负数草稿 ID 上的发布时间残留。
- 修复公开文章列表、归档、日期页、搜索结果和主题文章卡片仍按草稿创建时间展示或排序的问题，统一优先使用发布时间。
- 修复文章创建和编辑时不能稳定从正文第一个 H1 自动识别标题的问题。
- 修复文章创建、编辑和列表快捷状态切换失败时只显示笼统错误，无法看到后端具体原因的问题。
- 修复前台说说位置反查失败时直接保存经纬度的问题，无法识别城市时改为提示手动填写，不再把坐标写入位置字段。
- 修复关于页面默认模板和自定义 Markdown 模式没有严格互斥的问题，并在保存设置后同步刷新 `/about` 页面缓存。

### 移除

暂无。

## [1.0.7] - 2026-05-01

### 新增

- 新增后台数据库清理按钮，可清理媒体库缺失文件记录、失效相册关联、孤儿文章关联、孤儿评论、足迹残留和过期授权数据。

### 优化

- 优化 Coding 页面 Hero 顶部间距，删除标题上方多余空白。
- 优化 Coding 页面 GitHub 数据缓存，支持 Redis 持久缓存、过期旧数据立即返回和后台刷新，减少打开页面时等待 GitHub API 的情况。
- 优化 Coding 页面前端数据缓存，后台保存设置时会同步刷新 Coding 页面缓存。

### 修复

暂无。

### 移除

暂无。

## [1.0.6] - 2026-05-01

### 新增

暂无。

### 优化

暂无。

### 修复

- 修复后台保存主题菜单或站点设置后 `/api/revalidate` 没有转发到 Next.js，导致前台菜单需要等待 options 缓存过期才生效的问题。

### 移除

暂无。

## [1.0.5] - 2026-05-01

### 新增

- 新增 Coding/GitHub 内置页面，支持从个人资料社交链接自动识别 GitHub 地址，也可在页面管理中单独配置 GitHub 用户名或主页地址。
- 新增 Coding/GitHub 页面 GitHub Token 配置，用于贡献统计 GraphQL 查询和提升 GitHub API 速率。

### 优化

- 优化 Coding/GitHub 页面热力图，改为当前自然年贡献口径；配置 GitHub Token 后优先通过 GraphQL 读取授权可见贡献数据，并补齐全年网格避免格子比例异常。
- 优化 Coding/GitHub 页面最近仓库列表，仓库标题只显示项目名，不再重复显示用户名。
- 优化 Coding/GitHub 页面项目展示方式，后台可从 GitHub 公开仓库中选择要展示的项目，前台按项目展示且每个项目最多显示 5 条最近动作。
- 优化 Coding/GitHub 页面 GitHub 组织账号支持，组织项目改用组织公开仓库接口读取，并按项目拉取最近动作。
- 优化 Coding/GitHub 页面用户来源解析，填写 GitHub 用户地址时会自动合并该用户所属组织的公开仓库，仍不读取私有仓库。
- 优化 Coding/GitHub 页面多 GitHub 地址支持，可同时配置多个用户或组织地址并汇总公开项目。
- 优化 Coding/GitHub 页面标题区，移除 `View on GitHub` 链接，改为直接展示贡献数、仓库数和关注者统计。
- 优化 Coding/GitHub 页面标题栏统计样式，避免统计项换行撑高标题栏，保持与其他页面标题栏高度一致。
- 优化 Coding/GitHub 页面标题内容，标题改为 `@用户名`，副标题显示 GitHub 简介，并将 GitHub 头像移动到热力图右侧。
- 优化 Coding/GitHub 页面标题栏排版，用户名和 GitHub 简介改为同一行显示。
- 优化 Coding/GitHub 页面结构，移除中间重复的 GitHub 资料卡。
- 优化 Coding/GitHub 页面标题栏用户名，改为 GitHub 链接并保持标题原色和无下划线样式，同时使用页面 serif 标题字体。
- 优化 Coding/GitHub 页面 Hero 文案和版式，改为更清晰的 GitHub Journal 标题区与右侧数据摘要。
- 优化 Coding/GitHub 页面贡献统计，标题栏 `total contributions` 改为全部历史贡献数，热力图图例明确显示当前自然年贡献数。
- 优化 Coding/GitHub 页面 Hero 右侧数据摘要，改为显示今天的 GitHub contributions 数值。
- 优化 Coding/GitHub 页面 Hero 文案，改为中英双语标题和说明。
- 优化 Coding/GitHub 页面 section 编号，活动和项目区改为 `§ 01`、`§ 02`。
- 优化 Coding/GitHub 页面项目元信息样式，移除语言、Star 和 Fork 的外边框，改为轻量 inline 信息。
- 优化 Coding/GitHub 页面 Hero 区域，移除 `GitHub Journal` 标签并压缩上下留白。
- 优化 Coding/GitHub 页面活动短标签，明确区分 `PUSH`、`COM`、`CMT` 等事件类型，避免 commit 和 comment 缩写混淆。
- 优化 Coding/GitHub 页面活动短标签样式，不同 GitHub 事件类型使用不同的低饱和标签颜色。
- 优化 Coding/GitHub 页面 Projects 区块，改为按日期聚合的 Shipping Log，按天展示涉及仓库和动作数量，并适配移动端单列阅读。
- 优化 Coding/GitHub 页面 Shipping Log 卡片，移除与 `ACROSS / REPOS` 和徽章重复的中文文字总结。
- 优化 Coding/GitHub 页面配置提示，明确组织仓库需要填写组织地址或仓库 URL，项目列表固定只读取公开仓库。
- 优化后台文章管理导航结构，分类和标签从左侧子菜单移入文章模块顶部 tabs，左侧只保留文章一级入口。
- 优化项目 README 文案，改为更偏产品介绍和使用场景的表达，减少过多技术细节。
- 统一后台设置页与 AI 设置页的 tabs、section、卡片和表单行风格，沉淀为同一套 settings 设计组件与样式 token。

### 修复

- 修复 Coding/GitHub 页面配置中填写 GitHub 仓库 URL 时只截取 owner，导致组织仓库筛选混乱的问题；仓库 URL 现在会自动解析为 owner 来源和项目筛选。
- 修复关于页面编辑器在站点记录条目过多时弹窗内容不能滚动，导致上方配置区域被挤出视窗的问题。

### 移除

暂无。

## [1.0.4] - 2026-05-01

### 新增

- 新增 Renascent 主题，基于学术极简风格提供 serif 标题、黑白灰排版和克制蓝色强调。
- 新增文章内嵌说说短代码 `[moment id="123"][/moment]`，文章编辑器插入说说时改为引用原始说说 ID，并在前台使用独立卡片样式渲染。
- 新增 Markdown GitHub 仓库链接自动卡片化，正文中单独一行 `https://github.com/owner/repo` 会展示项目名称、描述、语言、版本号、Star、Fork 和作者头像。
- 新增 Markdown X/Twitter 帖子自动嵌入，正文中单独一行 X 或 Twitter 状态链接会使用官方 widgets 渲染帖子。

### 优化

- Renascent 主题改为独立组件和独立样式结构，按学术极简设计系统重写首页、文章页、页头、页脚和文章卡片，不再复用 Azure 的页面结构。
- Renascent 首页进一步对齐 `lixiaolai.com` 的 Reborn 风格，改为文字驱动的 Hero、编号指标列表、CURRENTLY 信息条和文章目录式列表。
- Renascent 文章页深度重构为出版式阅读版式，新增文章编号区、元信息侧栏、正文主栏、目录栏、封面题注、AI 摘要、上下篇、相关文章和评论区的统一视觉层级。
- 主题菜单和资料卡设置文案改为通用描述，适配多套具备侧栏功能的主题。
- 后台仪表盘最近文章 / 最新评论改为左右逐行严格对齐，并把 30 天访问趋势的日期标签改为月份加粗 + 日期两行、跨月才显示月份的紧凑布局。
- 优化文章页边读边聊入口的显示时机，默认隐藏，阅读进度超过 40% 后再显示。
- 优化 GitHub 仓库卡片的数据加载时机，改为页面加载完成后异步拉取仓库信息，并增加 5 秒兜底和加载状态。
- 优化 GitHub 仓库卡片右侧视觉区，移除重复内容的 OpenGraph 预览图，改为 GitHub 用户头像和按语言占比渲染的全宽色条。
- 优化 GitHub 仓库卡片元信息展示，新增 latest release 或最新 tag 版本号。
- 优化 X/Twitter 帖子嵌入样式，恢复官方原始 widgets 渲染，不再对 iframe 做高度裁切和缩放。
- 优化统计页面最近访客卡片的分页体验，翻页时保留表格和页面位置，只替换访客列表内容。
- 优化 GitHub 仓库卡片为固定高度，描述改为单行省略，右侧视觉区改为轻量头像展示。
- 优化 GitHub 仓库卡片头像定位，避免主题正文图片样式干扰，头像始终显示在右侧区域正中心。
- 优化 GitHub 仓库卡片悬浮状态，保留边框和阴影反馈，不再产生位移。

### 修复

- 修复后台仪表盘最新评论卡片不显示评论者昵称的问题（JSON 字段 `author` 被错误读为 `author.name`）。
- 修复 Azure 主题评论提交或回复后整块评论区进入加载状态，导致页面出现重载感的问题。
- 修复本地单端口开发时 Next.js HMR WebSocket 被开发源校验和 Go 反代升级处理阻断，导致控制台持续出现 `/_next/webpack-hmr` 连接失败的问题。
- 修复 Renascent 切换后仍输出大量 Azure 组件结构和样式类名的问题。
- 修复后台评论管理、文章预览、仪表盘最近文章和最新评论中的文章链接仍写死 `/posts/slug` 或跳转编辑页的问题，统一跟随站点固定连接打开真实文章页，并在基础设置保存后刷新后台站点链接缓存。
- 修复 GitHub 仓库卡片被主题文章链接样式覆盖，导致卡片标题、描述和元信息出现下划线的问题。
- 修复 GitHub 仓库卡片右侧视觉区被内容高度拉伸导致布局异常的问题。

### 移除

暂无。

## [1.0.3] - 2026-04-29

### 新增

- 关于页面新增结构化个人主页模板，支持个人资料、MBTI、兴趣爱好、音乐偏好和站点更新记录。
- 关于页面支持在默认模板与自定义 Markdown 正文之间切换，Markdown 内容单独保存。

### 优化

- 友情链接分类管理支持上移/下移调整分类顺序，前台友链页按后台分类顺序展示。
- 后台系统页面的关于页编辑改为填表式配置，并继续兼容旧版自定义 HTML 内容。
- 页面管理中内置关于页的操作按钮明确指向关于页面配置编辑器。

### 修复

- 修复 WordPress 同步分类和标签时按大小写敏感 slug 查重，导致 `Debian` / `debian` 等同名标签重复生成 meta 的问题，并在再次同步时合并已产生的来源重复项。
- 修复主题自定义头部按钮和页脚图标时，Azure 固定随机访问按钮与固定 RSS 按钮可能被覆盖或挤出的问题。

### 移除

暂无。

## [1.0.2] - 2026-04-29

### 新增

- 新增 `content/` 运行时内容目录，后台上传主题统一保存到 `content/themes/`，插件统一保存到 `content/plugins/`。

### 优化

- 优化最近访客统计口径，同一访客会话只显示入站页面，并将会话内后续页面停留时间合并为总时长。
- 优化相册管理页「新建相册」和空状态「创建第一个相册」按钮宽度与水平留白。
- 优化 Utterlog 网络状态卡片的手动推送按钮宽度和水平留白，避免长文字贴近按钮边缘。
- 安全设置防御配置重构为统一表单行样式，访问控制、CC 防御和 GeoIP 封锁统一由底部「保存设置」提交，并补充个人博客使用提示。
- 安全设置的防御设置保存按钮文案统一为「保存设置」。
- 主题和插件管理改为优先读取 `content/` 目录，同时兼容旧版根目录 `themes/`、`plugins/`，避免升级后隐藏已有扩展。
- `/themes/*` 资源路由改为先读取用户上传主题资源，再回退到内置主题资源，内置主题源码继续保留在 `web/themes/` 参与前端构建。
- Docker 开发与生产编排新增 `content` 持久化挂载，系统备份与恢复同步覆盖 `content/` 运行时扩展目录。

### 修复

- 修复统计页面选择「全部」时间范围时国家/地区和来源聚合 SQL 条件拼接错误，导致已有国家数据也显示为空的问题。
- 修复数据统计访客地图在低缩放级别关闭世界复制时横向边界被夹住，导致只能上下拖动不能左右拖动的问题。
- 修复前台访问统计组件在部分运行时拿不到 zustand persist hydration API 时导致页面崩溃的问题。
- 修复 API 生产 Docker 镜像构建时因 `api/public/` 目录没有跟踪文件导致 CI 无法复制 public 目录的问题。
- 修复 `/themes/*` 的 `HEAD` 请求可能落到 Next.js 回退路由并返回异常的问题。
- 修复主题静态资源路由可能暴露点文件的问题。

### 移除

- 移除安全设置中的 IP 信誉功能，后台不再显示 IP 信誉 tab，后端不再记录本地风险评分或按评分自动封禁。
- 移除 API 侧重复的内置主题截图文件，内置主题静态资源统一由 web 侧构建产物提供。

## [1.0.1] - 2026-04-29

### 新增

- 后台安全设置新增 GeoIP 数据源选择，可在默认 `api.ipx.ee` 与 `cnip.io` 之间切换。
- 友情链接分类新增持久化配置，每个分类可单独选择卡片式或图标式显示。
- 友情链接新增图标式展示样式，分类可按需切换为紧凑的一行多列布局。

### 优化

- Azure 主题文章页 banner 恢复为与首页文章卡片一致的宽屏显示比例，避免 16:9 在文章页占用过高。
- Azure 主题侧边栏资料卡改为贴边满宽直角样式，并接管原首页顶部社交 icon 到卡片右下角显示。
- Azure 主题侧边栏排序调整，资料卡下方优先显示最新评论，文章、说说和友链统计卡片下移。
- 访客统计、评论归属地、GeoIP 封锁、WordPress 导入评论归属地和服务器出口 IP 识别统一使用同一套 GeoIP provider。
- 内置页面标题统一跟随后台页面名称，补齐说说、订阅、友链、相册、音乐等页面的浏览器标题。
- 后台纯图标操作按钮统一为正方形边框样式，图标居中显示。
- 版本线整理为正式发布版：历史版本合并为 `1.0.0`，当前版本作为 `1.0.1` 正式发布。

### 修复

- 修复友情链接新增空分类刷新后丢失的问题，并允许默认分类修改显示名称。
- 修复友情链接没有链接的分类仍在前台显示的问题。

### 移除

暂无。

## [1.0.0] - 2026-04-29

旧版本详细更新说明已归档到 [RELEASE_HISTORY.md](./RELEASE_HISTORY.md)，用于保留 `1.0.x` 到 `1.5.x` 整理前的历史记录。

### 新增

- 初始发布 Utterlog，提供博客发布、后台管理、前台展示和 Docker 部署基础。
- 新增后台、前台、主题系统、安装、登录、文章、页面、分类、标签、评论、媒体、备份和工具等核心基础能力。
- 新增 Utterlog、Azure、Chred、Flux 内置主题和主题系统基础能力。
- 新增找回密码、SEO、robots.txt、llms.txt、站点标题显示方式和固定链接设置。
- 新增 AI provider、AI 内容摘要、关键词、Slug、排版、封面图、智能评论审核和智能回复能力。
- 新增文章页 AI 陪读卡片、全站浮动 AI 聊天气泡和通用 AI 对话接口。
- 新增系统语言基础设施，后台可选择站点语言，语言包独立为标准翻译文件，内置简体中文、英语和俄语。
- 新增站点时区设置，前后台时间显示按站点时区统一。
- 新增「足迹」功能，支持文章加入足迹页、后台足迹管理、Mapbox token 配置、地理编码、地图和时间线展示。
- 新增文章公开编号规则，草稿使用临时编号，发布后按成功发布文章顺序分配公开编号。

### 优化

- 建立前后端分离架构、主题目录结构、插件目录结构和基础配置体系。
- 优化安装、登录、文章、页面、分类、标签、评论、媒体和主题管理等基础后台流程。
- 优化首页 Hero、文章页随机封面、站点标题字体、Logo/Favicon 上传预览和常规设置结构。
- 主题视觉组件独立化，Utterlog、Azure、Chred、Flux 可分别调整评论、内容、导航、文章信息和 AI 陪读等 UI。
- Azure 主题移动端、Header、搜索、全局 loading、灯箱、hero loading、Logo 悬浮、菜单悬浮和页脚评论表单重新适配。
- 后台主题菜单管理重构，主题可声明菜单位置，Azure Hero 固定分类 tab 保持写死样式。
- 统一文章字数统计，文章页、首页汇总和归档页使用同一套字数口径。
- 优化 AI 相关后台交互、图片生成流程、默认提示词和模型按用途分发。
- 优化文章页相关文章、分类文章、全文搜索 fallback、Markdown 下载卡片和相关文章 pageSize 配置。
- 支持 `site_url` 变更后迁移 cover/media URL，减少附件、品牌资源、RSS/feed 和固定链接中的跨环境写死地址。
- 邮件链接关闭 SES click tracking，管理员回复评论只通知被回复评论者。
- 文章访问统计按后台固定链接规则反向解析路径，支持多种 permalink 模板。
- 文章浏览量改为每次访问或刷新都计数，文章页和首页列表展示数据库真实阅读数。
- 后台按钮图标与文字间距、表单行、AI 设置和常规设置样式统一。
- Web 端 Next.js patch 升级到 `16.2.4`。

### 修复

- 修复早期部署、后台管理、主题切换、封面图展示、站点 URL 迁移和设置保存相关问题。
- 修复生产环境主题样式丢失导致页面样式全失效和大图覆盖文章页的问题。
- 修复生产 Docker 构建复制开发 symlink 后生成断链，导致 uploads 目录创建异常的问题。
- 修复 feeds 订阅页卡片展开时顶动布局、登录密码错误提示被 token 刷新重试冲掉、favicon 和 logo 升级后丢失等问题。
- 修复 AI 提取关键词或摘要时因旧提示词缺少占位符而失败的问题。
- 修复 dashboard 访问统计被 SSR 和前端 `/track` 双计，以及历史访问统计清理无法精准清理重复浏览器访问记录的问题。
- 修复相关文章列表在标签命中较多时丢内容、相关文章与分类文章来源混淆的问题。
- 修复文章页友链更新日期显示为 1970-01-01、PostNavigation 渲染期间触发 setState 的问题。
- 修复评论默认排序不响应后台设置、评论管理员身份显示、管理员回复邮件额外发送给管理员、AI 评论审核/回复未生效等问题。
- 修复 Utterlog 主题相关文章样式、分类 icon、文章页 TOC 和边界文章封面显示异常。
- 修复深色 Logo key 读取错误、Utterlog 和 Flux 主题不渲染上传 Logo 的问题。
- 修复固定链接变更后 RSS feed 仍输出旧默认地址的问题。
- 修复自定义固定链接下文章浏览量一直不增加的问题。
- 修复后台 Logo 与 Favicon 上传后预览框空白的问题。
- 修复友情链接新增时 ID 总是 `1`、排序不连续和默认编号异常的问题。
- 修复草稿占用公开文章编号、新发布文章编号不连续的问题。
- 修复新部署站点残留默认站点信息、关键词文章计数异常等问题。
- 修复站点域名或 `site_url` 变更后部分附件与品牌资源写死绝对地址导致迁移失效的问题。
- 修复后台首页访问按钮在本地端口测试时使用写死站点地址的问题。
- 修复默认 CC 频率限制误启用的问题，新安装默认关闭。
- 修复连续图片自动网格预处理吞掉图片组后的空行，导致紧跟的 Markdown `> ` 引用块被当作普通 `&gt;` 文本输出的问题。
- 修复后台通知铃铛待审核评论入口仍跳转旧 `/dashboard/comments/pending` 的问题，并统一后台相关回跳到 `/admin` 路径。

### 移除

暂无。

[Unreleased]: https://github.com/utterlog/utterlog/compare/v1.3.8...HEAD
[1.0.0]: https://github.com/utterlog/utterlog/releases/tag/v1.0.0
[1.0.1]: https://github.com/utterlog/utterlog/compare/v1.0.0...v1.0.1
[1.0.2]: https://github.com/utterlog/utterlog/compare/v1.0.1...v1.0.2
[1.0.3]: https://github.com/utterlog/utterlog/compare/v1.0.2...v1.0.3
[1.0.4]: https://github.com/utterlog/utterlog/compare/v1.0.3...v1.0.4
[1.0.5]: https://github.com/utterlog/utterlog/compare/v1.0.4...v1.0.5
[1.0.6]: https://github.com/utterlog/utterlog/compare/v1.0.5...v1.0.6
[1.0.7]: https://github.com/utterlog/utterlog/compare/v1.0.6...v1.0.7
[1.0.8]: https://github.com/utterlog/utterlog/compare/v1.0.7...v1.0.8
[1.0.9]: https://github.com/utterlog/utterlog/compare/v1.0.8...v1.0.9
[1.1.0]: https://github.com/utterlog/utterlog/compare/v1.0.9...v1.1.0
[1.1.1]: https://github.com/utterlog/utterlog/compare/v1.1.0...v1.1.1
[1.1.2]: https://github.com/utterlog/utterlog/compare/v1.1.1...v1.1.2
[1.1.3]: https://github.com/utterlog/utterlog/compare/v1.1.2...v1.1.3
[1.1.4]: https://github.com/utterlog/utterlog/compare/v1.1.3...v1.1.4
[1.1.5]: https://github.com/utterlog/utterlog/compare/v1.1.4...v1.1.5
[1.1.6]: https://github.com/utterlog/utterlog/compare/v1.1.5...v1.1.6
[1.1.7]: https://github.com/utterlog/utterlog/compare/v1.1.6...v1.1.7
[1.1.8]: https://github.com/utterlog/utterlog/compare/v1.1.7...v1.1.8
[1.1.9]: https://github.com/utterlog/utterlog/compare/v1.1.8...v1.1.9
[1.2.0]: https://github.com/utterlog/utterlog/compare/v1.1.9...v1.2.0
[1.2.1]: https://github.com/utterlog/utterlog/compare/v1.2.0...v1.2.1
[1.2.2]: https://github.com/utterlog/utterlog/compare/v1.2.1...v1.2.2
[1.2.3]: https://github.com/utterlog/utterlog/compare/v1.2.2...v1.2.3
[1.2.4]: https://github.com/utterlog/utterlog/compare/v1.2.3...v1.2.4
[1.2.5]: https://github.com/utterlog/utterlog/compare/v1.2.4...v1.2.5
[1.2.6]: https://github.com/utterlog/utterlog/compare/v1.2.5...v1.2.6
[1.2.7]: https://github.com/utterlog/utterlog/compare/v1.2.6...v1.2.7
[1.2.8]: https://github.com/utterlog/utterlog/compare/v1.2.7...v1.2.8
[1.2.9]: https://github.com/utterlog/utterlog/compare/v1.2.8...v1.2.9
[1.3.0]: https://github.com/utterlog/utterlog/compare/v1.2.9...v1.3.0
[1.3.1]: https://github.com/utterlog/utterlog/compare/v1.3.0...v1.3.1
[1.3.2]: https://github.com/utterlog/utterlog/compare/v1.3.1...v1.3.2
[1.3.3]: https://github.com/utterlog/utterlog/compare/v1.3.2...v1.3.3
[1.3.4]: https://github.com/utterlog/utterlog/compare/v1.3.3...v1.3.4
[1.3.5]: https://github.com/utterlog/utterlog/compare/v1.3.4...v1.3.5
[1.3.6]: https://github.com/utterlog/utterlog/compare/v1.3.5...v1.3.6
[1.3.7]: https://github.com/utterlog/utterlog/compare/v1.3.6...v1.3.7
[1.3.8]: https://github.com/utterlog/utterlog/compare/v1.3.7...v1.3.8
