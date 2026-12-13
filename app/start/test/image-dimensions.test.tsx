import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import CommentAvatar from '../src/web/components/CommentAvatar';

/**
 * 第四轮审计 P3-2：/about 与 /dashboard 上的 <img> 全部缺 width/height，
 * 图片到达时把周围内容顶一下（CLS）。
 *
 * 这里锁两件事：
 *   1. 共享头像组件 CommentAvatar 渲染出的 <img> 带 width/height，且等于 size；
 *   2. 关于页 / 音乐播放器 / 头部 / 页脚里的 <img> 仍然带着尺寸属性
 *      （这些是用户上传图或运行时才知道的图，尺寸只能按容器给，
 *        所以用源码断言把约定钉住）。
 */

function sourceOf(relative: string) {
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}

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

test('about page images carry explicit dimensions', () => {
  const about = sourceOf('../src/web/components/pages/about/AboutContent.tsx');
  // hero 头像：容器固定 112×112
  expect(about).toContain('className="about-avatar" width={112} height={112}');
  // 好物封面：容器 aspect-ratio 4/3，最小列宽 140
  expect(about).toContain('width={140} height={105}');
});

test('about music player images carry explicit dimensions', () => {
  const player = sourceOf('../src/web/components/pages/about/AboutMusicPlayer.tsx');
  // 唱臂素材固有尺寸 305×555
  expect(player).toContain('tonearm.png" alt="" width={305} height={555}');
  // 唱片封面：内圈 200×200 正方形
  expect(player).toContain('width={200} height={200}');
});

test('theme header and footer images carry explicit dimensions', () => {
  const header = sourceOf('../src/web/themes/ShanYing/Header.tsx');
  expect(header).toContain('alt="" width={30} height={30}');

  const footer = sourceOf('../src/web/themes/ShanYing/Footer.tsx');
  // 场景图固有尺寸 1774×887
  expect(footer).toContain('width={1774} height={887}');
  // 在线访客小头像 30×30
  expect(footer).toContain('alt="" width={30} height={30}');
});
