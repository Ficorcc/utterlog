# Utterlog Plugins

Place plugin directories here. Each plugin should have:

```
plugins/
  my-plugin/
    plugin.json    — manifest（name、version、description、author、hooks、settings）
```

## plugin.json format

`hooks` 是一个**对象**：键是 slot 名，值是要注入的 HTML。slot 名与页面上真实的
注入点一一对应：

| slot | 注入位置 | 生效方式 |
|---|---|---|
| `head_scripts` | `<head>` 内 | 客户端 `useEffect` 插入 `document.head` |
| `footer_scripts` | `</body>` 前 | 服务端渲染 |

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "A sample plugin",
  "author": "Author Name",
  "hooks": {
    "head_scripts": "<script async src=\"https://example.com/script.js\"></script>"
  }
}
```

## 插件 settings

`settings` 描述插件自己的配置项（后台插件页目前不提供编辑表单）：

```json
{
  "settings": [
    { "key": "tracking_id", "label": "Tracking ID", "type": "text" },
    { "key": "provider", "label": "统计平台", "type": "select", "options": ["google", "umami"], "default": "google" }
  ]
}
```

hook 的 HTML 里写 `{{tracking_id}}`，渲染前会被替换成 options 表里
`plugin_{插件名}_{key}` 的值；取不到时用 `settings[].default`。

## 启用

在 options 表的 `active_plugins` 里放插件名的 JSON 数组：

```json
["analytics", "copyright"]
```

## 已知限制

- 注册表是**静态导入**的：只有本目录下的内置插件在册。后台上传的插件
  （`content/plugins/`）虽然能出现在后台插件页、也能被启用，但它的 hooks
  不会被注入 —— 前台查不到它的 manifest。
- `head_scripts` 走客户端插入，**爬虫抓不到**：服务端返回的 HTML 里没有这段。
  站点验证类的 meta 需要能被爬虫读到，得走 `__root.tsx` 的 SSR head 配置。
