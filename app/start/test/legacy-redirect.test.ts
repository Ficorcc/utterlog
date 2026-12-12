import { describe, expect, test } from 'bun:test';
import { legacyArchiveNumber } from '../src/backend/http/legacy-redirect';

describe('旧编号链接识别', () => {
  test('认得 /archives/<编号>', () => {
    expect(legacyArchiveNumber('/archives/70')).toBe(70);
    expect(legacyArchiveNumber('/archives/70/')).toBe(70);
    expect(legacyArchiveNumber('/archives/7')).toBe(7);
  });

  test('不认得别的路径', () => {
    expect(legacyArchiveNumber('/archives')).toBe(0);
    expect(legacyArchiveNumber('/archives/abc')).toBe(0);
    expect(legacyArchiveNumber('/archives/70/extra')).toBe(0);
    expect(legacyArchiveNumber('/posts/hello')).toBe(0);
    expect(legacyArchiveNumber('')).toBe(0);
  });
});
