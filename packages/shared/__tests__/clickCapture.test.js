// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { IGNORED_ATTRIBUTES, clickCaptureConfig, scrubClickEvent, scrubLink, timeFieldControl } from '../clickCapture.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('scrubLink', () => {
  it.each([
    ['https://wa.me/?text=Jane%20Doe%206%3A12', 'https://wa.me/'],
    ['https://www.toastmusters.com/club#jane', 'https://www.toastmusters.com/club'],
    ['/account?return=%2Fclub', '/account'],
    ['https://www.toastmusters.com/guide', 'https://www.toastmusters.com/guide'],
    ['mailto:jane@club.example?subject=Report', 'mailto:'],
    ['data:text/csv,Jane', 'data:'],
    ['#', ''],
    [undefined, undefined],
  ])('%s → %s', (link, expected) => {
    expect(scrubLink(link)).toBe(expected);
  });
});

describe('scrubClickEvent', () => {
  it('cuts the query out of a link in the element chain and keeps the rest', () => {
    const chain =
      'a.btn:attr__class="btn"attr__href="https://wa.me/?text=Jane \\"JD\\" Doe"href="https://wa.me/?text=Jane \\"JD\\" Doe"nth-child="2"nth-of-type="1";div:nth-child="1"';
    const out = scrubClickEvent({ event: '$rageclick', properties: { $elements_chain: chain, control: 'share' } });
    expect(out.properties.$elements_chain).toBe(
      'a.btn:attr__class="btn"attr__href="https://wa.me/"href="https://wa.me/"nth-child="2"nth-of-type="1";div:nth-child="1"'
    );
    expect(out.properties.control).toBe('share');
  });

  it('cuts it out of the element list too, and leaves the captured event alone', () => {
    const captured = {
      event: '$autocapture',
      properties: { $elements: [{ tag_name: 'a', attr__href: 'mailto:?subject=Jane' }, { tag_name: 'div' }] },
    };
    const out = scrubClickEvent(captured);
    expect(out.properties.$elements).toEqual([{ tag_name: 'a', attr__href: 'mailto:' }, { tag_name: 'div' }]);
    expect(captured.properties.$elements[0].attr__href).toBe('mailto:?subject=Jane');
  });

  it('passes any other event through untouched', () => {
    const event = { event: 'timer_started', properties: { a: 1 } };
    expect(scrubClickEvent(event)).toBe(event);
    expect(scrubClickEvent(null)).toBe(null);
  });

  it('drops an event it cannot scrub', () => {
    const properties = { $elements_chain: 'a' };
    Object.defineProperty(properties, 'broken', { enumerable: true, get() { throw new Error('no'); } });
    expect(scrubClickEvent({ event: '$autocapture', properties })).toBe(null);
  });
});

describe('clickCaptureConfig', () => {
  it('masks text and uses the ignore list', () => {
    expect(clickCaptureConfig()).toEqual({
      autocapture: { element_attribute_ignorelist: IGNORED_ATTRIBUTES },
      mask_all_text: true,
    });
  });

  // posthog-js adds url_allowlist and more to it, and captures nothing if it can't.
  it('is posthog-js’s to write to, without changing the next one', () => {
    clickCaptureConfig().autocapture.url_allowlist = [];
    expect(clickCaptureConfig().autocapture).not.toHaveProperty('url_allowlist');
  });
});

describe('timeFieldControl', () => {
  it('names the field and the box', () => {
    expect(timeFieldControl('Green', 'min')).toBe('time-green-min');
    expect(timeFieldControl('Length')).toBe('time-break');
  });

  it('never passes on a label it does not know', () => {
    expect(timeFieldControl('Jane Doe', 'sec')).toBe('time-other-sec');
    expect(timeFieldControl('constructor')).toBe('time-other');
  });
});

// The privacy rule in code: a control's name is a constant, so no speaker's
// name can ever be one. A new name built from something else fails here until
// someone has looked at what it can hold.
describe('control names in the source', () => {
  const EXPRESSIONS = [
    '`tab-${tab.id}`',
    '`preview-${color}`',
    '`time-mode-${id}`',
    "timeFieldControl(label)",
    "timeFieldControl(label, 'min')",
    "timeFieldControl(label, 'sec')",
    "timeFieldControl(label, 'seconds')",
    "group === 'insert' ? 'speaker-insert-position' : 'speaker-enter-action'",
    // Passed down by SpeakerEntry.jsx and StageSpeakerPicker.jsx, as constants.
    'control',
    'action.control',
  ];
  const files = ['apps/zoom-app/src', 'apps/web/src', 'packages/ui'].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true })
      .filter((name) => name.endsWith('.jsx') && !name.includes('.test.') && !name.includes('node_modules'))
      .map((name) => join(ROOT, dir, name))
  );
  const names = files.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/(?:data-ph-capture-attribute-[\w-]+|\bcontrol)(?:=("[^"]*"|\{[^\n]*?\})(?=[\s>])|: ('[^']*'))/g)].map(
      (match) => ({ file: relative(ROOT, file), name: match[1] ?? match[2] })
    )
  );

  it('are constants, or one of the known expressions', () => {
    expect(names.length).toBeGreaterThan(100);
    const odd = names.filter(
      ({ name }) => !/^["'][a-z]+(-[a-z]+)*["']$/.test(name) && !EXPRESSIONS.includes(name.slice(1, -1))
    );
    expect(odd).toEqual([]);
  });

  it('are the only property posthog-js is asked to copy from an element', () => {
    const others = files.filter((file) => /data-ph-capture-attribute-(?!control=)/.test(readFileSync(file, 'utf8')));
    expect(others).toEqual([]);
  });
});
