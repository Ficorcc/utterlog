import { expect, test } from 'bun:test';
import { renderToString } from 'react-dom/server';
import CommentAvatar from '../src/web/components/CommentAvatar';

/**
 * 第四轮审计 P3-2：/about 与 /dashboard 上的 <img> 全部缺 width/height，
 * 图片到达时把周围内容顶一下（CLS）。
 *
 * 这里断言的是共享头像组件**渲染出来的 <img>**：带着 width/height，
 * 且等于请求的 size。
 *
 * 关于页 / 音乐播放器 / 头部 / 页脚里的 <img> 是用户上传图或运行时才知道
 * 的图，尺寸只能按容器给，那部分约定由静态守卫（app/start/lint）盯住。
 */

test('CommentAvatar renders an img with width/height equal to size', () => {
  const html = renderToString(
    <CommentAvatar name="访客" candidates={['https://img.ficor.net/avatar/abc?s=64&d=mp']} size={32} alt="" />,
  );

  expect(html).toContain('<img');
  expect(html).toContain('width="32"');
  expect(html).toContain('height="32"');
});

test('CommentAvatar keeps width/height in sync with the requested size', () => {
  for (const size of [20, 26, 34, 40]) {
    const html = renderToString(
      <CommentAvatar name="访客" candidates={['https://img.ficor.net/avatar/abc?s=64&d=mp']} size={size} alt="" />,
    );
    expect(html).toContain(`width="${size}"`);
    expect(html).toContain(`height="${size}"`);
  }
});
