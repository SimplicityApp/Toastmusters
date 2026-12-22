import { describe, it, expect } from 'vitest';
import {
  BANNER_TAIL_DAYS,
  GRANT_GRACE_DAYS,
  RECONNECT_CAMPAIGN,
  RECONNECT_SOURCE,
  reconnectBannerActive,
  reconnectCampaignDates,
  reconnectSource,
} from '../reconnectCampaign.js';

const DAY = 24 * 60 * 60 * 1000;
const campaign = (approvedOn) => ({ id: 'scopes-test', approvedOn });

describe('RECONNECT_CAMPAIGN', () => {
  // The December 2026 update went live on launch day, 2026-12-20
  // (docs/ZOOM_SCOPE_UPDATE_RUNBOOK.md, campaign log).
  it('runs the December 2026 campaign from launch day: grants lapse 2027-03-20, banner down 2027-04-19', () => {
    expect(RECONNECT_CAMPAIGN.id).toBe('scopes-2026-12');
    expect(RECONNECT_CAMPAIGN.approvedOn).toBe('2026-12-20');
    expect(reconnectCampaignDates()).toEqual({
      id: 'scopes-2026-12',
      approvedAt: Date.UTC(2026, 11, 20),
      deadline: Date.UTC(2027, 2, 20),
      bannerUntil: Date.UTC(2027, 3, 19),
    });
    expect(reconnectBannerActive(Date.UTC(2026, 11, 19, 23, 59))).toBe(false);
    expect(reconnectBannerActive(Date.UTC(2026, 11, 20))).toBe(true);
    expect(reconnectBannerActive(Date.UTC(2027, 3, 19))).toBe(false);
  });

  // Zoom keeps a pre-update grant for 90 days (developers.zoom.us, "Updating
  // published apps"); the banner stays a month past that.
  it('keeps the 90-day grace period and a 30-day tail', () => {
    expect(GRANT_GRACE_DAYS).toBe(90);
    expect(BANNER_TAIL_DAYS).toBe(30);
  });
});

describe('reconnectCampaignDates', () => {
  it('derives the deadline and the banner window from the approval day, in UTC', () => {
    const approvedAt = Date.UTC(2027, 0, 5);
    expect(reconnectCampaignDates(campaign('2027-01-05'))).toEqual({
      id: 'scopes-test',
      approvedAt,
      deadline: Date.UTC(2027, 3, 5),
      bannerUntil: Date.UTC(2027, 4, 5),
    });
    expect(Date.UTC(2027, 3, 5) - approvedAt).toBe(90 * DAY);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['a full timestamp', '2027-01-05T00:00:00Z'],
    ['a day that does not exist', '2027-02-30'],
    ['a month that does not exist', '2027-13-01'],
    ['a different format', '05/01/2027'],
    ['a number', 1736035200000],
  ])('runs no campaign for %s', (_label, approvedOn) => {
    expect(reconnectCampaignDates(campaign(approvedOn))).toBeNull();
  });

  it('runs no campaign without a campaign', () => {
    expect(reconnectCampaignDates(null)).toBeNull();
  });
});

describe('reconnectBannerActive', () => {
  const running = campaign('2027-01-05');
  const approvedAt = Date.UTC(2027, 0, 5);
  const bannerUntil = Date.UTC(2027, 4, 5);

  it('is off before the approval day', () => {
    expect(reconnectBannerActive(approvedAt - 1, running)).toBe(false);
  });

  it('is on from the approval day, through the deadline, until a month after it', () => {
    expect(reconnectBannerActive(approvedAt, running)).toBe(true);
    expect(reconnectBannerActive(Date.UTC(2027, 3, 5), running)).toBe(true);
    expect(reconnectBannerActive(bannerUntil - 1, running)).toBe(true);
  });

  it('is off once the tail is over', () => {
    expect(reconnectBannerActive(bannerUntil, running)).toBe(false);
  });

  it('is off when no campaign is running', () => {
    expect(reconnectBannerActive(approvedAt, campaign(null))).toBe(false);
  });
});

describe('reconnectSource', () => {
  it.each([
    ['marked_root', RECONNECT_SOURCE.MARKED_ROOT],
    ['homepage_link', RECONNECT_SOURCE.HOMEPAGE_LINK],
    ['homepage_banner', RECONNECT_SOURCE.HOMEPAGE_BANNER],
  ])('keeps the known source %s', (value, expected) => {
    expect(reconnectSource(value)).toBe(expected);
  });

  it.each([null, undefined, ''])('reports a visit with no source (%s) as direct', (value) => {
    expect(reconnectSource(value)).toBe('direct');
  });

  // A hand-edited or stale URL never adds a value to the analytics.
  it.each(['zoom', 'MARKED_ROOT', 'direct', 'other', '<script>'])('reports the unknown source %s as other', (value) => {
    expect(reconnectSource(value)).toBe('other');
  });
});
