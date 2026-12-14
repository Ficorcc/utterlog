import { describe, expect, test } from 'bun:test';
import { validatePublicPageRequest } from '../../start/src/server/public-pages';

const publicRoutes = [
  '/',
  '/about',
  '/albums',
  '/archives',
  '/books',
  '/categories',
  '/categories/$slug',
  '/date/$year',
  '/date/$year/$month',
  '/date/$year/$month/$day',
  '/feeds',
  '/films',
  '/films/$slug',
  '/footprints',
  '/games',
  '/guestbook',
  '/links',
  '/moments',
  '/movies',
  '/music',
  '/page/$num',
  '/posts/$slug',
  '/search',
  '/tags',
  '/tags/$slug',
];

describe('TanStack Start public route topology', () => {
  test('rejects forged page requests before they reach database helpers', () => {
    expect(validatePublicPageRequest({ kind: 'guestbook' })).toEqual({ kind: 'guestbook', preload: false });
    expect(() => validatePublicPageRequest({ kind: 'shelf', shelf: 'users' })).toThrow();
    expect(() => validatePublicPageRequest({ kind: 'permalink', pathname: 'missing-slash' })).toThrow();
    expect(validatePublicPageRequest({ kind: 'films', page: 2, videoType: 'movie' })).toEqual({
      kind: 'films',
      page: 2,
      videoType: 'movie',
      year: '',
      region: '',
      // 请求都带这个标记，用来把预取排除出全站浏览量（见 site-view-preload.test.ts）
      preload: false,
    });
  });
});
