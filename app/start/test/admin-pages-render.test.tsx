import { describe, expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * 后台页面的渲染断言。
 *
 * 后台是 SPA（无 SSR），页面逻辑全在组件里。以前这一层没有任何断言，
 * 页面改坏了只有点进去才发现。这里用 react-dom/server 把页面**渲染出来**，
 * 断言渲染结果本身 —— 标签、输入框、按钮类型、跳转链接。
 *
 * 页面里用到的路由钩子在 SSR 下没有上下文，渲染前先替身掉。
 */

const actual = await import('@tanstack/react-router');
mock.module('@tanstack/react-router', () => ({
  ...actual,
  Link: ({ to, children }: any) => <a href={typeof to === 'string' ? to : '#'}>{children}</a>,
  useRouter: () => ({ navigate: () => {}, state: {} }),
  useNavigate: () => () => {},
  useParams: () => ({}),
  useSearch: () => ({}),
  useRouterState: () => ({ location: { pathname: '/' } }),
}));

describe('后台登录页', () => {
  test('渲染出一个真正的登录表单', async () => {
    const Login = (await import('../../admin/src/pages/Login')).default;
    const html = renderToStaticMarkup(<Login />);

    expect(html).toContain('<form');
    expect(html).toContain('type="email"');
    expect(html).toContain('type="password"');
    // 提交按钮是真的 submit
    expect(html).toContain('type="submit"');
    expect(html).toContain('登录');
  });

  test('「找回密码」是普通按钮 —— 点它不该把登录表单提交掉', async () => {
    const Login = (await import('../../admin/src/pages/Login')).default;
    const html = renderToStaticMarkup(<Login />);
    const forgot = html.match(/<button[^>]*>找回密码<\/button>/)?.[0] || '';
    expect(forgot).toContain('type="button"');
    expect(forgot).not.toContain('type="submit"');
  });

  test('密码框不是自动填充的明文框', async () => {
    const Login = (await import('../../admin/src/pages/Login')).default;
    const html = renderToStaticMarkup(<Login />);
    const passwordInput = html.match(/<input[^>]*type="password"[^>]*>/)?.[0] || '';
    expect(passwordInput).not.toContain('autocomplete="off"');
  });
});

describe('后台概览页', () => {
  test('概览页把各项统计的标题渲染出来', async () => {
    const DashboardHome = (await import('../../admin/src/pages/DashboardHome')).default;
    const html = renderToStaticMarkup(<DashboardHome />);

    for (const title of ['文章', '评论', '浏览量', '今日访问', '分类', '标签', '总字数', '建站天数']) {
      expect(html).toContain(`>${title}<`);
    }
    // 数据没加载出来时是占位符，不是假数据
    expect(html).toContain('—');
  });

  test('概览页挂着最近文章、最近评论、说说评论三个区块', async () => {
    const DashboardHome = (await import('../../admin/src/pages/DashboardHome')).default;
    const html = renderToStaticMarkup(<DashboardHome />);
    expect(html).toContain('最近文章');
    expect(html).toContain('最新评论');
    expect(html).toContain('说说评论');
  });
});

describe('后台 404 页', () => {
  test('渲染出提示与返回概览的链接', async () => {
    const NotFound = (await import('../../admin/src/pages/NotFound')).default;
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain('页面未找到');
    expect(html).toContain('返回概览');
    expect(html).toContain('href="/"');
  });
});
