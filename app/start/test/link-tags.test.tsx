import { describe, expect, test } from 'bun:test';
import { renderToString } from 'react-dom/server';
import {
  LINK_TAG_DEFS, linkTagColor, linkTagDef, linkTagDefs, parseLinkTags, serializeLinkTags, splitLinkTags,
} from '../../shared/link-tags';
import ShanYingLinksView from '../src/web/components/pages/links/ShanYingLinksView';

describe('友链彩色标签', () => {
  test('预设 5 个标签与参考图的符号、配色一一对应', () => {
    expect(LINK_TAG_DEFS.map((tag) => [tag.key, tag.label, tag.symbol])).toEqual([
      ['female', '女性', '♀'],
      ['tech', '技术', '<>'],
      ['life', '生活', '☕'],
      ['thought', '思想', '🧠'],
      ['recommend', '推荐', '👍'],
    ]);
    expect(LINK_TAG_DEFS.every((tag) => !!tag.symbol && !!tag.color)).toBe(true);
    expect(LINK_TAG_DEFS.every((tag) => tag.cssVar && linkTagColor(tag).startsWith('var('))).toBe(true);
  });

  test('解析逗号/空格/中文逗号分隔的标签并去重、限长', () => {
    expect(parseLinkTags('tech,life,tech, 推荐，生活')).toEqual(['tech', 'life', '推荐', '生活']);
    expect(parseLinkTags(['female', 'thought', 'female', ''])).toEqual(['female', 'thought']);
    expect(parseLinkTags(null)).toEqual([]);
    expect(parseLinkTags('a'.repeat(50))).toEqual(['a'.repeat(24)]);
  });

  test('序列化限制标签个数与总长度，不把逗号带进标签名', () => {
    const tags = Array.from({ length: 20 }, (_, index) => `tag${index}`);
    const serialized = serializeLinkTags(tags);
    expect(serialized.split(',').length).toBeLessThanOrEqual(12);
    expect(serialized.length).toBeLessThanOrEqual(200);
    expect(serializeLinkTags(['推荐', '生活,技术'])).toBe('推荐,生活,技术');
  });

  test('预设与自定义标签分别取到对应定义', () => {
    expect(linkTagDef('thought')?.label).toBe('思想');
    expect(linkTagDef('摄影')).toMatchObject({ key: '摄影', label: '摄影', symbol: '✦', cssVar: '--sy-tag-custom' });
    expect(linkTagDef('')).toBeNull();
    expect(linkTagDefs('tech,摄影,tech').map((def) => def.key)).toEqual(['tech', '摄影']);
  });

  test('后台表单分离预设多选与自定义标签', () => {
    expect(splitLinkTags('female,tech,摄影,美食')).toEqual({ presets: ['female', 'tech'], custom: '摄影,美食' });
  });

  test('山映友链页渲染 5 个图例按钮与友链上的彩色图标', () => {
    const html = renderToString(
      <ShanYingLinksView
        initialLinks={[
          { id: 1, name: '刘果', url: 'https://example.com', tags: 'tech,life,thought' },
          { id: 2, name: 'Obaby', url: 'https://example.org', tags: 'female,recommend,摄影' },
        ]}
        initialOptions={{}}
      />,
    );
    // 图例：5 个预设标签 + 实际使用到的自定义标签
    expect(html).toContain('女性');
    expect(html).toContain('技术');
    expect(html).toContain('生活');
    expect(html).toContain('思想');
    expect(html).toContain('推荐');
    expect(html).toContain('摄影');
    expect(html).toContain('sy-links-tag-legend');
    expect(html).toContain('sy-link-tag-female');
    expect(html).toContain('sy-link-tag-life');
    expect(html).toContain('sy-link-tag-thought');
    expect(html).toContain('sy-link-tag-recommend');
    expect(html).toContain('<svg');
    expect(html).toContain('sy-link-tag-code');
    expect(html).toContain('&lt;&gt;');
    expect(html).toContain('sy-link-tag-icons');
    expect(html).toContain('--sy-tag-female');
  });
});
