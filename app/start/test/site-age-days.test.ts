import { describe, expect, test } from 'bun:test';
import { calendarDaysBetween, siteAgeDays, siteDateString } from '../src/backend/services/site-age';

describe('site age days', () => {
  test('prefers site_since over the first published post', () => {
    const firstPostAt = Date.parse('2015-12-14T17:52:00Z') / 1000;
    expect(siteAgeDays({
      since: '2008-10-07', firstPostAt, today: '2026-12-25', timeZone: 'Asia/Shanghai',
    })).toBe(6654);
  });

  test('falls back to the calendar day of the first post in site time zone', () => {
    // 2015-12-14 17:52 UTC 是北京时间 2015-12-15 01:52，起点应是 12-15 而非 12-14
    const firstPostAt = Date.parse('2015-12-14T17:52:00Z') / 1000;
    expect(siteAgeDays({ since: '', firstPostAt, today: '2026-12-25', timeZone: 'Asia/Shanghai' })).toBe(4029);
    expect(siteAgeDays({ since: '', firstPostAt, today: '2026-12-25', timeZone: 'UTC' })).toBe(4030);
  });

  test('counts inclusively without jumping on the first day', () => {
    expect(siteAgeDays({ since: '2026-12-25', today: '2026-12-25' })).toBe(1);
    expect(siteAgeDays({ since: '2026-12-25', today: '2026-12-26' })).toBe(2);
    expect(siteAgeDays({ since: '2026-12-24', today: '2026-12-25' })).toBe(2);
    expect(siteAgeDays({ since: '2025-12-25', today: '2026-12-25' })).toBe(366);
  });

  test('ignores invalid since dates but never returns negative for future ones', () => {
    const firstPostAt = Date.parse('2020-01-01T00:00:00Z') / 1000;
    expect(siteAgeDays({ since: '2026-02-30', firstPostAt, today: '2026-12-25' })).toBe(2551);
    expect(siteAgeDays({ since: 'not-a-date', firstPostAt, today: '2026-12-25' })).toBe(2551);
    expect(siteAgeDays({ since: '2027-01-01', firstPostAt, today: '2026-12-25' })).toBe(0);
    expect(siteAgeDays({ since: '2027-01-01', today: '2026-12-25' })).toBe(0);
  });

  test('returns zero when no start date exists', () => {
    expect(siteAgeDays({ since: '', firstPostAt: 0, today: '2026-12-25' })).toBe(0);
  });

  test('calendar day difference is safe across DST transitions', () => {
    expect(calendarDaysBetween('2026-03-01', '2026-04-01')).toBe(31);
    expect(calendarDaysBetween('2026-10-01', '2026-11-01')).toBe(31);
    expect(calendarDaysBetween('2026-12-25', '2026-12-24')).toBe(-1);
    expect(calendarDaysBetween('bad', '2026-12-25')).toBe(0);
  });

  test('formats the site calendar day in the configured time zone', () => {
    expect(siteDateString(new Date('2026-12-14T17:52:00Z'), 'Asia/Shanghai')).toBe('2026-12-15');
    expect(siteDateString(new Date('2026-12-14T17:52:00Z'), 'UTC')).toBe('2026-12-14');
    expect(siteDateString(new Date('2026-12-14T17:52:00Z'), 'Not/A_Zone')).toBe('2026-12-14');
  });
});
