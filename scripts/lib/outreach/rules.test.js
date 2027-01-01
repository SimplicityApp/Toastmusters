import { describe, it, expect } from 'vitest';
import { DISCLAIMER, LIMITS, PAUSE_AT, clubProblems, contactProblems, namingProblem, pauseReason, verificationProblems, wordingProblems } from './rules.mjs';
import { NOW, dateOf, daysAgo } from './test-ledger.mjs';

const club = (fields = {}) => ({ country: 'CA', usage: 'unknown', do_not_contact_on: null, closed_on: null, verified_on: dateOf(daysAgo(1)), ...fields });
const contact = (fields = {}) => ({
  kind: 'club_inbox', address: 'info@club.example', source: 'https://club.example/contact', basis: 'published', basis_on: dateOf(daysAgo(1)), ...fields,
});
const why = (contactFields, clubFields) => contactProblems(contact(contactFields), club(clubFields), { now: NOW });

describe('contactProblems', () => {
  it('allows an address the club publishes, in Canada and the US', () => {
    expect(why()).toEqual([]);
    expect(why({}, { country: 'US' })).toEqual([]);
    expect(why({ kind: 'officer_role', address: 'vpm@club.example' })).toEqual([]);
  });

  it('refuses where a published address is not enough, or where nobody has checked', () => {
    for (const country of ['DE', 'GB', 'IN', 'AU']) expect(why({}, { country })).toEqual([expect.stringContaining(`in ${country} a published address is not enough`)]);
    expect(why({}, { country: null })).toEqual([expect.stringContaining('country is not recorded')]);
  });

  it("takes only a general inbox on the club's own domain in France", () => {
    expect(why({}, { country: 'FR' })).toEqual([]);
    expect(why({ address: 'example@gmail.com' }, { country: 'FR' })).toEqual([expect.stringContaining("on the club's own domain")]);
  });

  it("never takes a person's own address without their yes, wherever it is published", () => {
    expect(why({ kind: 'personal' })).toEqual([expect.stringContaining("needs that person's yes")]);
    expect(why({ kind: 'event' })).toHaveLength(1);
    expect(why({ kind: 'personal', basis: 'express' }, { country: 'DE' })).toEqual([]);
  });

  it('takes nothing from the Toastmasters directory, its contact form included', () => {
    expect(why({ source: 'https://www.toastmasters.org/Find-a-Club/00123456-club' })).toEqual([expect.stringContaining('toastmasters.org')]);
    expect(why({ kind: 'form', address: 'https://www.toastmasters.org/find-a-club/x/contact-club' })).toEqual([expect.stringContaining('toastmasters.org')]);
    expect(why({ address: 'club-123@toastmasters.org' })).toEqual([expect.stringContaining('toastmasters.org')]);
    // A club's own site on another host is not the directory.
    expect(why({ source: 'https://mytoastmasters.org.example/contact' })).toEqual([]);
  });

  it('takes nothing from a FreeToastHost page, whose footer refuses solicitation', () => {
    expect(why({ source: 'https://1234.toastmastersclubs.org/contact/' })).toEqual([expect.stringContaining('footer refuses solicitation')]);
    expect(why({ kind: 'form', address: 'https://1234.toastmastersclubs.org/contact/' })).toHaveLength(1);
    expect(why({ address: 'a.name-1234@toastmastersclubs.org' })).toHaveLength(1);
    expect(why({ source: 'https://1234.toastmastersclubs.org/contact/', basis: 'express' })).toEqual([]);
  });

  it('forgets a page looked at too long ago, a purchase and an inquiry', () => {
    const old = (days) => dateOf(daysAgo(days));
    expect(why({ basis_on: old(LIMITS.checkedWithinDays + 1) })).toEqual([expect.stringContaining('look again')]);
    expect(why({ basis: 'customer', basis_on: old(LIMITS.customerDays - 1) })).toEqual([]);
    expect(why({ basis: 'customer', basis_on: old(LIMITS.customerDays + 1) })).toHaveLength(1);
    expect(why({ basis: 'inquiry', basis_on: old(LIMITS.inquiryDays - 1) })).toEqual([]);
    expect(why({ basis: 'inquiry', basis_on: old(LIMITS.inquiryDays + 1) })).toHaveLength(1);
  });

  it('refuses with no basis, and lets the do-not-write list beat every basis', () => {
    expect(why({ basis: 'unknown', basis_on: null })).toEqual(['nothing is recorded that lets us write to it']);
    expect(contactProblems(contact({ basis: 'express' }), club(), { suppressed: new Map([['info@club.example', 'asked']]), now: NOW })).toEqual(['it is on the do-not-write list']);
  });
});

describe('clubProblems', () => {
  const problems = (fields, options) => clubProblems(club(fields), { kind: 'cold', now: NOW, ...options });

  it('stops at do not contact and at a closed club, for warm messages too', () => {
    expect(problems({ do_not_contact_on: '2026-12-01', do_not_contact_reason: 'asked' }, { kind: 'warm' })).toEqual(['do not contact (asked, 2026-12-01)']);
    expect(problems({ closed_on: '2026-10-01' }, { kind: 'warm' })).toHaveLength(1);
  });

  it('never calls a club cold that uses the timer', () => {
    for (const usage of ['active', 'known', 'lapsed', 'signed_up']) expect(problems({ usage })).toHaveLength(1);
    expect(problems({ usage: 'active' }, { kind: 'warm' })).toEqual([]);
  });

  it.each([
    ['cold', false, 180, ''],
    ['cold', true, 180, ''],
    ['warm', false, 180, ', and no answer is recorded since'],
    ['warm', true, 30, ''],
  ])('leaves time after the last message: %s, answered since: %s, %i days', (kind, answered, days, silence) => {
    const sent = daysAgo(days);
    const on = (now) => problems({}, { kind, lastOther: { at: sent.toISOString(), answered }, now });
    expect(on(new Date(NOW.getTime() - 1))).toEqual([`written to on ${dateOf(sent)}, less than ${days} days ago${silence}`]);
    expect(on(NOW)).toEqual([]);
  });

  it('lets a stop win over an answer, however long ago the last message was', () => {
    const stopped = { do_not_contact_on: '2026-12-01', do_not_contact_reason: 'opted_out' };
    for (const days of [31, 400]) {
      expect(problems(stopped, { kind: 'warm', lastOther: { at: daysAgo(days).toISOString(), answered: true } })).toEqual(['do not contact (opted_out, 2026-12-01)']);
    }
  });
});

describe('namingProblem', () => {
  it('allows a club that said yes, until it asks to be left alone or closes', () => {
    expect(namingProblem(club({ reference_status: 'approved' }))).toBeNull();
    for (const reference_status of ['unknown', 'not_asked', 'declined']) expect(namingProblem(club({ reference_status }))).toBe('has not agreed to be named');
    expect(namingProblem(club({ reference_status: 'approved', do_not_contact_on: '2026-12-01' }))).toContain('asked to be left alone');
    expect(namingProblem(club({ reference_status: 'approved', closed_on: '2026-12-01' }))).toBe('has closed');
  });
});

describe('verificationProblems', () => {
  it('wants a recent look at the club itself', () => {
    expect(verificationProblems(club(), NOW)).toEqual([]);
    expect(verificationProblems(club({ verified_on: null }), NOW)).toHaveLength(1);
    expect(verificationProblems(club({ verified_on: dateOf(daysAgo(LIMITS.checkedWithinDays + 1)) }), NOW)).toHaveLength(1);
  });
});

describe('wordingProblems', () => {
  it('refuses a placeholder nobody filled', () => {
    expect(wordingProblems('Hello {club}, from {sender}')).toEqual(['unfilled: {club}, {sender}']);
  });

  it.each(['Approved by Toastmasters International', 'the official Toastmasters timer', 'I write on behalf of District 61', 'in partnership with Toastmasters'])('refuses "%s"', (text) => {
    expect(wordingProblems(text)).toHaveLength(1);
  });

  it('allows the disclaimer every message carries', () => {
    expect(wordingProblems(`Hello.\n${DISCLAIMER}`)).toEqual([]);
    expect(wordingProblems(`Endorsed by Toastmasters.\n${DISCLAIMER}`)).toHaveLength(1);
  });
});

describe('pauseReason', () => {
  it('stops at one spam report, two bounces or three stops', () => {
    expect(PAUSE_AT).toEqual({ complained: 1, bounced: 2, opted_out: 3 });
    expect(pauseReason({ complained: 1 })).toBe('1 marked as spam');
    expect(pauseReason({ bounced: 1, opted_out: 2, declined: 9 })).toBeNull();
    expect(pauseReason({ bounced: 2, opted_out: 3 })).toBe('2 bounced, 3 asked to stop');
  });
});
