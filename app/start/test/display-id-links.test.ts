import { describe, expect, test } from 'bun:test';
import {
  parseDisplayIdRemap,
  rewriteInternalArchiveLinks,
} from '../src/backend/services/display-id-links';

const HOST = 'https://ficor.net';
// 2026-12-12 那次重排：旧号 48 → 新号 49、旧号 25 → 新号 10、旧号 66 → 新号 65。
const remap = { '48': 49, '25': 10, '66': 65 };

describe('正文里的站内编号链接跟随重排', () => {
  test('改写本站绝对链接', () => {
    expect(
      rewriteInternalArchiveLinks('上一篇文章[《也说圈子》](https://ficor.net/archives/48)提到了', remap, HOST),
    ).toBe('上一篇文章[《也说圈子》](https://ficor.net/archives/49)提到了');
  });

  test('改写 www 域名与站内相对路径', () => {
    expect(rewriteInternalArchiveLinks('https://www.ficor.net/archives/25', remap, HOST)).toBe('https://www.ficor.net/archives/10');
    expect(rewriteInternalArchiveLinks('详见 /archives/66 这篇', remap, HOST)).toBe('详见 /archives/65 这篇');
    expect(rewriteInternalArchiveLinks('(/archives/66)', remap, HOST)).toBe('(/archives/65)');
  });

  test('外站的同形路径不动', () => {
    expect(rewriteInternalArchiveLinks('[圈子](https://90zm.net/archives/1028.html)', remap, HOST)).toBe('[圈子](https://90zm.net/archives/1028.html)');
    expect(rewriteInternalArchiveLinks('[李的日志](https://lilog.cn/archives/1157.html)', remap, HOST)).toBe('[李的日志](https://lilog.cn/archives/1157.html)');
  });

  test('相似域名不动', () => {
    expect(rewriteInternalArchiveLinks('https://ficor.net.evil.com/archives/48', remap, HOST)).toBe('https://ficor.net.evil.com/archives/48');
    expect(rewriteInternalArchiveLinks('https://notficor.net/archives/48', remap, HOST)).toBe('https://notficor.net/archives/48');
  });

  test('编号后面还有数字时不改', () => {
    expect(rewriteInternalArchiveLinks('/archives/480', remap, HOST)).toBe('/archives/480');
    expect(rewriteInternalArchiveLinks('/archives/148', remap, HOST)).toBe('/archives/148');
  });

  test('映射为空或编号未变时原样返回', () => {
    expect(rewriteInternalArchiveLinks('/archives/48', {}, HOST)).toBe('/archives/48');
    expect(rewriteInternalArchiveLinks('/archives/48', { '48': 48 }, HOST)).toBe('/archives/48');
    expect(rewriteInternalArchiveLinks('/archives/7', remap, HOST)).toBe('/archives/7');
  });

  test('同一篇正文里的多处链接一起改，且不会连着改两次', () => {
    const text = '[甲](https://ficor.net/archives/48) 与 [乙](https://ficor.net/archives/49)';
    // 49 不是映射里的键，不该被牵动。
    expect(rewriteInternalArchiveLinks(text, remap, HOST)).toBe('[甲](https://ficor.net/archives/49) 与 [乙](https://ficor.net/archives/49)');
  });

  test('parseDisplayIdRemap 忽略坏数据', () => {
    expect(parseDisplayIdRemap('')).toEqual({});
    expect(parseDisplayIdRemap('not json')).toEqual({});
    expect(parseDisplayIdRemap('[1,2]')).toEqual({});
    expect(parseDisplayIdRemap('{"48":49,"25":"x","0":1,"-3":4}')).toEqual({ '48': 49 });
  });
});
