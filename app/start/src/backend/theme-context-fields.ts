/**
 * 主题上下文字段白名单。
 *
 * 归档页的 SSR 注水载荷里，主题上下文曾占到 103KB：
 *   options    整表 201 个键，17.9KB
 *   tags       248 行 × 18 列，80.6KB
 *   categories 4 行 × 18 列，2.2KB
 *
 * 白名单按「前台代码真实引用」生成，不是按数据库现有行生成 —— 两个方向都会错：
 *   - 有些键线上没有对应行但代码会读（site_timezone_effective 是合成键，
 *     owner_* / site_description / shanying_scene 这些是「配了才有」的键）；
 *   - 有些键线上有行但前台根本不读（ai_* / tg_* / backup_* / slot_* 这些
 *     是后台与机器人专用键，跟主题上下文无关）。
 */

/**
 * 前台按字面量引用的 option 键。
 *
 * 每一项都对应一处真实读取；新增键必须同时在代码里被读到，
 * 否则它会静默地从前台消失。
 */
export const THEME_OPTION_KEYS: readonly string[] = [
  // 插件与代码注入
  'active_plugins',
  'custom_head_code',
  // 评论排序
  'comment_order',
  // 足迹地图
  'footprint_enabled',
  'footprint_default_center',
  'footprint_default_zoom',
  'footprint_mapbox_token',
  'mapbox_access_token',
  'mapbox_api_url',
  'amap_js_api_key',
  'amap_js_security_code',
  // 图片显示
  'image_display_duration',
  'image_display_effect',
  'image_lazy_load',
  'image_lightbox',
  // 友链分组
  'link_groups',
  // 关于页
  'page_about_config',
  'page_about_markdown',
  // 永久链接
  'permalink_structure',
  // 随机封面
  'random_image_api',
  'random_image_enabled',
  // 首页社交与发现链接
  'shanying_discover_links',
  'shanying_hero_social_links',
  'shanying_jieqi_enabled',
  'shanying_scene',
  // 站点
  'site_brand_mode',
  'site_timezone',
  'site_timezone_effective',
  'social_links',
  // 头部按钮
  'theme_header_buttons',
  // 侧栏资料卡
  'azure_sidebar_profile_avatar',
  'azure_sidebar_profile_bio',
  'azure_sidebar_profile_enabled',
  'azure_sidebar_profile_mood',
  'azure_sidebar_profile_name',
  'azure_sidebar_profile_tagline',
  'azure_sidebar_profile_welcome',
  'azure_sidebar_social_links',
  // 侧栏天气
  'azure_sidebar_weather_enabled',
];

/**
 * 前台按前缀整表扫描的 option 键族。
 *
 *   social_  社交链接。既包括 social_links 里显式配的键，也包括服务端
 *             expandSocialLinks 从 social_links 派生出来的键（派生规则是
 *             运行时算的，静态白名单列不出来）。
 *   plugin_  插件设置项，键名由插件名与设置项名拼出来，同样是运行时算的。
 */
export const THEME_OPTION_PREFIXES: readonly string[] = ['social_', 'plugin_'];

const THEME_OPTION_KEY_SET = new Set(THEME_OPTION_KEYS);

/**
 * 公开 option 接口额外允许的键。
 *
 * 这几个键不是主题上下文要的，是前台直接 GET /api/v1/options 读的 ——
 * 页脚要显示站点名、备案号与页脚图标（见 web/themes/Azure/Footer.tsx）。
 * 漏掉它们，收紧之后页脚会空掉。
 */
export const PUBLIC_OPTION_EXTRA_KEYS: readonly string[] = [
  'beian_gongan',
  'beian_icp',
  'site_title',
  'theme_footer_icons',
];

const PUBLIC_OPTION_EXTRA_KEY_SET = new Set(PUBLIC_OPTION_EXTRA_KEYS);

/**
 * 公开接口的 option 键是否允许下发。
 *
 * 白名单与主题上下文同源：前台真的读到的键才允许出现在公开响应里。
 * 公开接口不能靠「后缀像密钥」来黑名单 —— 微信 OpenID、Telegram 会话 id、
 * 站长邮箱、SMTP 主机名、AI 服务配置这些都不以密钥后缀结尾，却都能被
 * 匿名访客原样取走。
 */
export function isPublicOptionName(name: string) {
  const key = String(name || '').trim();
  if (!key) return false;
  if (THEME_OPTION_KEY_SET.has(key) || PUBLIC_OPTION_EXTRA_KEY_SET.has(key)) return true;
  return THEME_OPTION_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * 从整张 options 表里挑出公开接口允许下发的那些键。
 */
export function pickPublicOptions(options: Record<string, string>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const [key, value] of Object.entries(options)) {
    if (isPublicOptionName(key)) picked[key] = value;
  }
  return picked;
}

/**
 * 从整张 options 表里挑出前台真正会读的那部分。
 *
 * 注意 menu_ 前缀不在白名单里：菜单在服务端已经解析进 ctx.menus，
 * 原始 JSON 再塞回 ctx.options 只是重复一份。
 */
export function pickThemeOptions(options: Record<string, string>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const [key, value] of Object.entries(options)) {
    if (THEME_OPTION_KEY_SET.has(key) || THEME_OPTION_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      picked[key] = value;
    }
  }
  return picked;
}

/**
 * 分类下发的列。
 *
 * 归档页的分类卡片要显示描述文字，seo_keywords 只被默认归档页读，
 * 其余九列（type / color / parent_id / order_num / seo_title /
 * seo_description / created_at / updated_at / source_*）前台一处都不读。
 */
export const THEME_CATEGORY_FIELDS: readonly string[] = [
  'id',
  'name',
  'slug',
  'icon',
  'count',
  'description',
  'seo_keywords',
];

/**
 * 标签下发的列。
 *
 * 标签云只显示名称和数量，描述 / 图标 / SEO 列一处都不读。
 */
export const THEME_TAG_FIELDS: readonly string[] = ['id', 'name', 'slug', 'count'];

/**
 * 按列白名单裁剪 meta 行。
 *
 * listMetas 已经按同样的列取过数据，这里再裁一次是保险：
 * 万一以后 SQL 那边放开了列，这个函数仍然保证下发的是白名单里的列。
 */
export function pickThemeMetas<T extends Record<string, unknown>>(
  rows: readonly T[],
  fields: readonly string[],
): Record<string, unknown>[] {
  return rows.map((row) => {
    const picked: Record<string, unknown> = {};
    for (const field of fields) {
      if (row[field] !== undefined) picked[field] = row[field];
    }
    return picked;
  });
}
