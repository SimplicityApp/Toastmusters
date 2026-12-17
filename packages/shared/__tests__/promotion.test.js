import { describe, it, expect, beforeEach } from 'vitest';
import {
  PROMOTION,
  PROMOTION_PLACEHOLDER,
  PROMOTION_PREVIEW_KEY,
  currentPromotion,
  isPromotionLive,
  isPromotionReady,
  promotionAnnouncement,
  promotionCheckoutLine,
  promotionHasPlaceholders,
} from '../promotion.js';
import { pickAnnouncement } from '../announcements.js';
import { PRO_URL } from '../appLinks.js';

// An offer with its terms set, as the owner will write it.
const OFFER = Object.freeze({
  id: 'offer-test',
  starts: '2027-01-05T00:00:00-05:00',
  ends: '2027-02-01T00:00:00-05:00',
  lead: 'Launch price:',
  text: 'Pro for your club at an introductory price for the first year, then the regular price.',
  checkoutLine: 'Launch price applied at checkout.',
  terms: 'Renews at the regular price unless cancelled.',
  link: { label: 'See the offer', url: `${PRO_URL}#offer` },
});
const DURING = Date.parse('2027-01-10T12:00:00Z');

beforeEach(() => localStorage.clear());

describe('the shipped PROMOTION', () => {
  it('is either dark or fully set: never half-configured', () => {
    // Placeholders and missing dates keep it dark. Once the owner sets the
    // terms, every placeholder has to go and the dates have to be in order.
    if (isPromotionReady(PROMOTION)) {
      expect(promotionHasPlaceholders(PROMOTION)).toBe(false);
      expect(Date.parse(PROMOTION.starts)).toBeLessThan(Date.parse(PROMOTION.ends));
    } else {
      expect(PROMOTION.starts === null || PROMOTION.ends === null || promotionHasPlaceholders(PROMOTION)).toBe(true);
    }
  });

  it('points at the offer on the Pro page, on the host the Zoom app may open', () => {
    expect(PROMOTION.link.url).toBe('https://www.toastmusters.com/pro#offer');
  });

  it('never compares against a price Pro has not sold at', () => {
    const copy = [PROMOTION.lead, PROMOTION.text, PROMOTION.checkoutLine, PROMOTION.terms].join(' ');
    expect(copy).not.toMatch(/\d+\s*%\s*off/i);
    expect(copy).not.toMatch(/\bwas\b.*\bnow\b/i);
  });
});

describe('promotionHasPlaceholders', () => {
  it('finds the marker in any copy field, the link label included', () => {
    expect(promotionHasPlaceholders(OFFER)).toBe(false);
    for (const field of ['lead', 'text', 'checkoutLine', 'terms']) {
      expect(promotionHasPlaceholders({ ...OFFER, [field]: `${PROMOTION_PLACEHOLDER} write me]` })).toBe(true);
    }
    expect(promotionHasPlaceholders({ ...OFFER, link: { ...OFFER.link, label: `${PROMOTION_PLACEHOLDER} x]` } })).toBe(true);
    expect(promotionHasPlaceholders(null)).toBe(true);
  });
});

describe('isPromotionReady and isPromotionLive', () => {
  it('needs both dates, in order', () => {
    expect(isPromotionReady(OFFER)).toBe(true);
    expect(isPromotionReady({ ...OFFER, starts: null })).toBe(false);
    expect(isPromotionReady({ ...OFFER, ends: null })).toBe(false);
    expect(isPromotionReady({ ...OFFER, ends: 'next week' })).toBe(false);
    expect(isPromotionReady({ ...OFFER, ends: OFFER.starts })).toBe(false);
  });

  it('stays dark while any copy is a placeholder, whatever the dates', () => {
    const text = `${PROMOTION_PLACEHOLDER} write me]`;
    expect(isPromotionReady({ ...OFFER, text })).toBe(false);
    expect(isPromotionLive({ ...OFFER, text }, DURING)).toBe(false);
  });

  it('is live from starts until ends', () => {
    expect(isPromotionLive(OFFER, Date.parse(OFFER.starts) - 1)).toBe(false);
    expect(isPromotionLive(OFFER, Date.parse(OFFER.starts))).toBe(true);
    expect(isPromotionLive(OFFER, DURING)).toBe(true);
    expect(isPromotionLive(OFFER, Date.parse(OFFER.ends) - 1)).toBe(true);
    expect(isPromotionLive(OFFER, Date.parse(OFFER.ends))).toBe(false);
  });
});

describe('promotionCheckoutLine', () => {
  it('is the line while the offer is live, and null otherwise', () => {
    expect(promotionCheckoutLine(OFFER, DURING)).toBe('Launch price applied at checkout.');
    expect(promotionCheckoutLine(OFFER, Date.parse(OFFER.ends))).toBeNull();
    expect(promotionCheckoutLine({ ...OFFER, checkoutLine: '' }, DURING)).toBeNull();
    expect(promotionCheckoutLine({ ...OFFER, starts: null }, DURING)).toBeNull();
  });
});

describe('promotionAnnouncement', () => {
  const announcement = promotionAnnouncement(OFFER);
  const pick = (flags, now = DURING, list = [announcement]) =>
    pickAnnouncement({ surface: 'zoom', flags, flagsKnown: true, dismissed: [], now, announcements: list });

  it('carries the offer\'s copy and link, on both surfaces', () => {
    expect(announcement).toMatchObject({ id: 'offer-test', lead: 'Launch price:', text: OFFER.text, link: OFFER.link });
    expect(announcement.surfaces).toEqual(['zoom', 'web']);
    expect(pickAnnouncement({ surface: 'web', flags: { pro: true }, flagsKnown: true, dismissed: [], now: DURING, announcements: [announcement] })?.id).toBe('offer-test');
  });

  it('shows only while pro is on', () => {
    expect(pick({ pro: true })?.id).toBe('offer-test');
    expect(pick({ pro: false })).toBeNull();
    expect(pick({})).toBeNull();
  });

  it('keeps to the offer\'s dates', () => {
    expect(pick({ pro: true }, Date.parse(OFFER.starts) - 1)).toBeNull();
    expect(pick({ pro: true }, Date.parse(OFFER.ends))).toBeNull();
  });

  it('stays dark without dates or with placeholder copy, even with pro on', () => {
    expect(pick({ pro: true }, DURING, [promotionAnnouncement({ ...OFFER, starts: null, ends: null })])).toBeNull();
    expect(pick({ pro: true }, DURING, [promotionAnnouncement({ ...OFFER, lead: `${PROMOTION_PLACEHOLDER} write me]` })])).toBeNull();
  });
});

describe('currentPromotion', () => {
  it('is PROMOTION unless a preview is stored', () => {
    expect(currentPromotion()).toBe(PROMOTION);
  });

  it('reads a preview on the dev server and in tests, and ignores garbage', () => {
    localStorage.setItem(PROMOTION_PREVIEW_KEY, JSON.stringify(OFFER));
    expect(currentPromotion()).toEqual(OFFER);
    localStorage.setItem(PROMOTION_PREVIEW_KEY, '{not json');
    expect(currentPromotion()).toBe(PROMOTION);
    localStorage.setItem(PROMOTION_PREVIEW_KEY, '[1,2]');
    expect(currentPromotion()).toBe(PROMOTION);
  });
});
