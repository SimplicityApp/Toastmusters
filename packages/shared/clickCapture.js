/**
 * Which control was clicked, and never whose name was on it (#255).
 *
 * posthog-js autocapture (`$autocapture`, `$rageclick`) sends the clicked
 * element and its parents: their text and every attribute. In this app that
 * text is speakers' names, and so are many `aria-label`s ("Delete Jane Doe").
 * So both apps send no text and none of the attributes that can hold free
 * text (clickCaptureConfig), and a control says what it is with a fixed name:
 *
 *   <button data-ph-capture-attribute-control="agenda-delete">
 *
 * posthog-js copies that attribute to the event as the property `control`.
 *
 * - The name is a constant from the code, never a value a user typed. A test
 *   (__tests__/clickCapture.test.js) reads every one of them in the source.
 * - The same control has the same name in both apps and both looks.
 * - Do not put one inside another: posthog-js keeps the outermost.
 */

/**
 * Attributes that can hold a name, an address or an account id, or what
 * someone typed. `class`, `type`, `role` and `data-*` stay: they are ours.
 */
export const IGNORED_ATTRIBUTES = Object.freeze([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'content',
  'data-tooltip',
  'download',
  'for',
  'href',
  'id',
  'label',
  'name',
  'placeholder',
  'src',
  'srcset',
  'style',
  'title',
  'value',
]);

/**
 * posthog-js config for what a click sends. A new object each time, never a
 * frozen one: posthog-js writes its own defaults into `autocapture`, and when
 * it cannot, it captures no click at all.
 *
 * Dead clicks are off; that extension has an ignore list of its own, so give
 * it this one before turning it on.
 */
export function clickCaptureConfig() {
  return {
    autocapture: { element_attribute_ignorelist: [...IGNORED_ATTRIBUTES] },
    mask_all_text: true,
  };
}

/**
 * A link's address without what it carries: no query string or fragment (a
 * WhatsApp share holds the whole message there), and only the scheme of
 * anything that is not a web page (`mailto:`, `data:`, `zoommtg:`).
 */
export function scrubLink(value) {
  if (typeof value !== 'string') return value;
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/i.exec(value)?.[1];
  if (scheme && !/^https?$/i.test(scheme)) return `${scheme}:`;
  const cut = value.search(/[?#]/);
  return cut === -1 ? value : value.slice(0, cut);
}

// `href="…"` and `attr__href="…"`; a quote inside a value is sent as `\"`.
const CHAIN_LINK = /(href=")((?:[^"\\]|\\.)*)"/g;

function scrubElement(element) {
  if (!element || typeof element !== 'object') return element;
  const out = { ...element };
  for (const key of ['attr__href', 'href']) {
    if (key in out) out[key] = scrubLink(out[key]);
  }
  return out;
}

/**
 * posthog-js `before_send`: posthog-js adds the address of a clicked link
 * whatever the ignore list says, so take its query out here. Any event without
 * clicked elements passes through untouched; one that cannot be scrubbed is
 * dropped.
 *
 * @param {{event: string, properties?: Object}|null} captured
 * @returns {Object|null} the event to send, or null to drop it
 */
export function scrubClickEvent(captured) {
  const sent = captured?.properties;
  if (!sent || !('$elements' in sent || '$elements_chain' in sent || '$external_click_url' in sent)) return captured;
  try {
    const properties = { ...sent };
    if (Array.isArray(properties.$elements)) properties.$elements = properties.$elements.map(scrubElement);
    if (typeof properties.$elements_chain === 'string') {
      properties.$elements_chain = properties.$elements_chain.replace(
        CHAIN_LINK,
        (whole, start, link) => `${start}${scrubLink(link)}"`
      );
    }
    if ('$external_click_url' in properties) properties.$external_click_url = scrubLink(properties.$external_click_url);
    return { ...captured, properties };
  } catch {
    return null;
  }
}

const TIME_FIELDS = Object.freeze({
  Green: 'green',
  Yellow: 'yellow',
  Red: 'red',
  Grace: 'grace',
  Custom: 'break',
  Length: 'break',
});

/**
 * The control name of a time field, from the label it is shown with. A label
 * that is not one of ours becomes `other`, so no caller's text gets out.
 *
 * @param {string} label - 'Green', 'Yellow', …
 * @param {'min'|'sec'|'seconds'} [part] - which box, where there are two
 */
export function timeFieldControl(label, part) {
  const field = Object.hasOwn(TIME_FIELDS, label) ? TIME_FIELDS[label] : 'other';
  return part ? `time-${field}-${part}` : `time-${field}`;
}
