import { describe, it, expect } from 'vitest';
import { publicUrl } from './edge-http.js';

const request = (url, headers = {}) => new Request(url, { headers });
const site = (url, headers) => publicUrl(request(url, headers), new URL(url));

describe('publicUrl', () => {
  it('is the https URL itself', () => {
    const url = new URL('https://timer.simple-tech.app/x?y=1');
    expect(publicUrl(request(url.href), url)).toBe(url);
  });

  it('upgrades plain http that came through the edge, keeping host, path and query', () => {
    const upgraded = site('http://www.timer.simple-tech.app/timer/app?a=b', { 'cf-visitor': '{"scheme":"http"}' });
    expect(upgraded.href).toBe('https://www.timer.simple-tech.app/timer/app?a=b');
  });

  it('does not change the request URL it upgrades', () => {
    const url = new URL('http://timer.simple-tech.app/');
    publicUrl(request(url.href, { 'cf-visitor': '{"scheme":"http"}' }), url);
    expect(url.protocol).toBe('http:');
  });

  // wrangler dev sends neither the header nor https: npm run cf:dev must serve.
  it.each([
    ['no CF-Visitor (wrangler dev)', {}],
    ['an https CF-Visitor on an http URL', { 'cf-visitor': '{"scheme":"https"}' }],
    ['a malformed CF-Visitor', { 'cf-visitor': 'http' }],
  ])('is null for plain http with %s', (_, headers) => {
    expect(site('http://timer.simple-tech.app/', headers)).toBeNull();
  });
});
