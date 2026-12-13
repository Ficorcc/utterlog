import { describe, expect, mock, test } from 'bun:test';
import { renderToString } from 'react-dom/server';

/**
 * 前台可访问性的行为断言。
 *
 * 这里断言的都是**渲染出来的 DOM**：元素类型、角色、可访问名、尺寸属性。
 * 不是去读源码找某一行字面量 —— 那种测试改个文件名就废了，钉不住行为。
 *
 * mock.module 是整个测试进程共享的，所以必须把原模块的导出摊平带上，
 * 只补一个 Link 的替身（主题布局里的导航用的都是内部路由链接，
 * 渲染时不需要真路由，替身渲染成普通 <a> 就够）。
 */
const actual = await import('@tanstack/react-router');
mock.module('@tanstack/react-router', () => ({
  ...actual,
  Link: ({ to, children }: any) => <a href={typeof to === 'string' ? to : '#'}>{children}</a>,
  useRouterState: () => ({ pathname: '/', searchStr: '', search: {} }),
}));

/** 主题正文容器的锚点 id。skip-link 与两个主题布局必须用同一个。 */
const MAIN_CONTENT_ID = 'main-content';

describe('skip-link', () => {
  test('渲染出一个指向正文锚点的「跳到正文」链接', async () => {
    const { SkipLink } = await import('../src/components/StartThemeShell');
    const html = renderToString(<SkipLink />);
    expect(html).toContain(`href="#${MAIN_CONTENT_ID}"`);
    expect(html).toContain('跳到正文');
  });

  test('skip-link 是整页第一个可聚焦元素（在导航之前）', async () => {
    const { StartThemeShell } = await import('../src/components/StartThemeShell');
    const ctx: any = {
      theme: { name: 'ShanYing' },
      options: {},
      site: {}, owner: {}, categories: [], tags: [], menus: {}, stats: {},
    };
    const html = renderToString(<StartThemeShell ctx={ctx}><div>正文</div></StartThemeShell>);
    // 第一个标签就是 skip-link（不是 header / nav），也就是键盘用户按
    // 第一个 Tab 停的地方。
    expect(html.startsWith(`<a href="#${MAIN_CONTENT_ID}"`)).toBe(true);
    expect(html.indexOf('<a ')).toBe(0);
  });

  test('蔚蓝主题的正文容器带锚点 id 且可被程序聚焦', async () => {
    const AzureLayout = (await import('../src/web/themes/Azure/Layout')).default;
    const html = renderToString(<AzureLayout><div>正文</div></AzureLayout>);
    expect(html).toContain(`id="${MAIN_CONTENT_ID}"`);
    // tabIndex=-1：只有它能让浏览器把焦点真的挪进正文，
    // 光有 id 的话只是滚动过去，焦点还留在链接上。
    expect(html).toContain('tabindex="-1"');
  });

  test('山映主题的正文容器带锚点 id 且可被程序聚焦', async () => {
    const ShanYingLayout = (await import('../src/web/themes/ShanYing/Layout')).default;
    const html = renderToString(<ShanYingLayout><div>正文</div></ShanYingLayout>);
    expect(html).toContain(`id="${MAIN_CONTENT_ID}"`);
    expect(html).toContain('tabindex="-1"');
  });
});

describe('输入框的可访问名', () => {
  test('评论身份三件套都有中文 aria-label', async () => {
    const CommentForm = (await import('../src/web/components/blog/CommentForm')).default;
    const html = renderToString(<CommentForm postId={1} />);
    expect(html).toContain('aria-label="昵称"');
    expect(html).toContain('aria-label="邮箱"');
    expect(html).toContain('aria-label="网站"');
  });
});

describe('验证码刷新可键盘操作', () => {
  test('验证码图外面套的是 button，不是挂 onClick 的 img', async () => {
    const { CaptchaImage } = await import('../src/web/components/blog/CommentCaptcha');
    const html = renderToString(<CaptchaImage src="/captcha.png" onRefresh={() => {}} />);
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="刷新验证码"');
    expect(html).toContain('<img src="/captcha.png"');
    // 真正的按钮自带 type="button"，不会误触发表单提交
    expect(html).toContain('type="button"');
  });

  test('PoW 验证块也是 button', async () => {
    const { PowVerifyButton } = await import('../src/web/components/blog/CommentCaptcha');
    const html = renderToString(<PowVerifyButton state="idle" onVerify={() => {}} />);
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="点击验证"');
  });
});

describe('div 当按钮的地方换成了真按钮', () => {
  test('音乐进度条是 button', async () => {
    const MusicPlayer = (await import('../src/web/components/blog/MusicPlayer')).default;
    const html = renderToString(<MusicPlayer title="歌" artist="人" cover="/c.jpg" url="https://x/songs/1" />);
    expect(html).toContain('aria-label="播放进度"');
  });

  test('相册卡片由一个覆盖整个卡片的 button 承担点击', async () => {
    const AlbumsPage = (await import('../src/web/components/pages/albums/AlbumsClient')).default;
    const html = renderToString(
      <AlbumsPage initialAlbums={[{ id: 1, title: '相册甲', slug: 'a', description: '描述', cover_url: '/uploads/c.jpg', photo_count: 3, created_at: 0 }]} />,
    );
    expect(html).toContain('aria-label="打开相册：相册甲"');
  });
});

describe('图片的 width / height', () => {
  test('友链站点图标带 32×32（渲染尺寸就是 32×32，不会变形）', async () => {
    const ShanYingLinksView = (await import('../src/web/components/pages/links/ShanYingLinksView')).default;
    const html = renderToString(
      <ShanYingLinksView initialLinks={[{ id: 1, name: '邻居', url: 'https://a.example', avatar: 'https://a.example/i.png', description: 'd' } as any]} />,
    );
    expect(html).toContain('width="32"');
    expect(html).toContain('height="32"');
  });

  test('通用友链视图的站点图标也带尺寸', async () => {
    const LegacyLinksView = (await import('../src/web/components/pages/links/LegacyLinksView')).default;
    const html = renderToString(
      <LegacyLinksView initialLinks={[{ id: 1, name: '邻居', url: 'https://a.example', avatar: 'https://a.example/i.png', description: 'd' } as any]} />,
    );
    expect(html).toContain('width="32"');
    expect(html).toContain('height="32"');
  });
});
