// What the two AI readers share: the agenda import (worker/agenda-import.js,
// #111) and Bulk edit roles (worker/roles-import.js, #241). Each route owns its
// prompt and what it makes of the model's answer; the rest is here, so both
// take the same input, turn a document into text the same way, ask the same
// models in the same order, and draw on one budget.
//
// The budget is the account's, not the route's (#241 AC-18): one
// AGENDA_AI_LIMITER key, `agenda-ai:<uid>` (6 reads a minute), and one KV day
// counter, `agenda-ai:<uid>:<YYYY-MM-DD>` (about 50 model reads a day). The
// names are the agenda's because it came first. Renaming them would hand every
// account a fresh count for a day and buy nothing.
//
// Models, in order:
//  1. Workers AI (the AI binding): Gemma 4 26B, which reads text and pictures.
//     Cloudflare neither keeps nor trains on the input, and 10,000 neurons a
//     day are free (an agenda read measured 11 to 15 on 2026-11-30).
//  2. OpenRouter's free models, the Table Topics setup (#166), when Workers AI
//     errors or answers nothing usable. Free ids only, so a read never costs
//     money there; it shares Table Topics' 1,000 requests a day.
// The AGENDA_AI_* vars set them for both routes.
//
// Nothing a user sends is stored, cached or logged here. A log line carries
// the route's tag, the provider, the kind of input and the start of an error
// (failureLabel); an analytics event carries counts and outcomes.

import { capturePostHogEvent } from './posthog.js';
import { retiredModel } from './tabletopics-match.js';
import {
  AGENDA_FILE_MAX_BYTES,
  AGENDA_FILE_TYPES,
  AGENDA_IMAGES_MAX,
  AGENDA_ROLES_MAX,
  AGENDA_ROLE_TEXT_MAX,
  AGENDA_TEXT_MAX,
} from '../packages/shared/agendaImport.js';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** Workers AI. Override with the AGENDA_AI_MODEL var when the catalog moves on. */
export const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it';
// OpenRouter fallbacks (its `models` list takes at most 3, tried in order).
// Override with AGENDA_AI_FALLBACK_MODELS / AGENDA_AI_FALLBACK_VISION_MODELS,
// comma-separated, ":free" ids only. The text list is Table Topics' own.
export const FALLBACK_TEXT_MODELS = [
  'baidu/ernie-5.5-flash-preview:free',
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
];
export const FALLBACK_VISION_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'particle-ai/particle-1:free',
];

/** Model reads a day per account, agenda and roles together. AGENDA_AI_DAILY_MAX overrides it. */
export const DAILY_MAX = 50;
// A read is normally 5 s; 15 to 22 s has been seen for a picture. Past this the
// fallback is asked instead: seen live on 2026-11-30, a read stalled here and
// OpenRouter answered it in 2 s once the wait was over.
const WORKERS_AI_TIMEOUT_MS = 20_000;
const OPENROUTER_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TOKENS = 2500;
const DAY_COUNTER_TTL_S = 2 * 24 * 3600;

// ---------------------------------------------------------------------------
// What came in
// ---------------------------------------------------------------------------

/** One line of text: control characters and runs of space become one space, trimmed, at most `max` long. */
export const clean = (value, max) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

/** The roles a read may set: strings, trimmed, no repeats, at most AGENDA_ROLES_MAX. */
export function cleanRoles(raw) {
  const out = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const role = clean(entry, AGENDA_ROLE_TEXT_MAX);
    if (role && !out.includes(role)) out.push(role);
    if (out.length >= AGENDA_ROLES_MAX) break;
  }
  return out;
}

/** Pasted text: line breaks kept, other control characters dropped. */
export function cleanText(raw) {
  return typeof raw === 'string'
    ? raw
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
        .trim()
    : '';
}

const startsWith = (bytes, signature, offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
const ascii = (text) => [...text].map((char) => char.charCodeAt(0));
const extensionOf = (name) => /\.([a-z0-9]{1,5})$/i.exec(String(name ?? ''))?.[1]?.toLowerCase() ?? '';

/**
 * What a file is, from its first bytes: `{extension, kind, mime}` or null when
 * it is not one the reader takes. The name only breaks ties the bytes cannot:
 * every modern Office file is a zip, and a .csv is just text.
 *
 * @param {Uint8Array} bytes
 * @param {string} [name]
 */
export function sniffFile(bytes, name) {
  const typed = (extension) => ({ extension, ...AGENDA_FILE_TYPES[extension] });
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return typed('png');
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return typed('jpg');
  if (startsWith(bytes, ascii('GIF8'))) return typed('gif');
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return typed('webp');
  if (startsWith(bytes, ascii('%PDF-'))) return typed('pdf');

  const extension = extensionOf(name);
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return ['docx', 'xlsx', 'ods', 'odt'].includes(extension) ? typed(extension) : null;
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return extension === 'xls' ? typed('xls') : null;
  // Plain text has no signature: go by the name, and refuse anything binary.
  if (['csv', 'txt'].includes(extension) && !bytes.subarray(0, 4096).includes(0)) return typed(extension);
  return null;
}

const fail = (error, status) => ({ error, status });

// A form adds a little around its files: boundaries, part headers, the role list.
const BODY_MAX_BYTES = AGENDA_FILE_MAX_BYTES + 64 * 1024;

/**
 * The request body, or null once it passes BODY_MAX_BYTES. Read chunk by chunk
 * so a body with no Content-Length (or a false one) is cut off at the limit
 * instead of being held in memory whole.
 */
async function readBodyCapped(request) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > BODY_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * What a read was sent, checked: a pasted `text` (JSON), the bands of one
 * photo as `images`, or one document as `file` (multipart `file` parts), each
 * with the user's `roles` (cleanRoles). Or `{error, status}` to answer with.
 *
 * `roleTimes` is the agenda's (cleanRoleTimes in worker/agenda-import.js),
 * passed on as the client sent it, or null when a form's was not JSON. The
 * roles route never reads it. `forceAi` is a form's `mode=ai`.
 *
 * @param {Request} request
 * @returns {Promise<{text: string, roles: string[], roleTimes: unknown}
 *   | {images: Array<{bytes: Uint8Array, extension: string, kind: string, mime: string}>, roles: string[], roleTimes: unknown}
 *   | {file: {bytes: Uint8Array, extension: string, kind: string, mime: string}, roles: string[], roleTimes: unknown, forceAi: boolean}
 *   | {error: string, status: number}>}
 */
export async function readInput(request) {
  const contentType = request.headers.get('content-type') || '';
  const declared = Number(request.headers.get('content-length'));
  // Anything that says it is far past the limit is refused unread.
  if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) return fail('too_large', 413);
  const raw = await readBodyCapped(request);
  if (!raw) return fail('too_large', 413);

  if (contentType.toLowerCase().startsWith('multipart/form-data')) {
    let form;
    try {
      form = await new Response(raw, { headers: { 'content-type': contentType } }).formData();
    } catch {
      return fail('invalid', 400);
    }
    const parts = form.getAll('file').filter((part) => part && typeof part !== 'string');
    if (parts.length === 0 || parts.length > AGENDA_IMAGES_MAX) return fail('invalid', 400);
    if (parts.reduce((total, part) => total + part.size, 0) > AGENDA_FILE_MAX_BYTES) return fail('too_large', 413);
    const files = [];
    for (const part of parts) {
      const bytes = new Uint8Array(await part.arrayBuffer());
      if (bytes.byteLength === 0) return fail('invalid', 400);
      const type = sniffFile(bytes, part.name);
      if (!type) return fail('unsupported', 415);
      files.push({ bytes, ...type });
    }
    // Several parts are the bands of one photo; a document comes alone.
    if (files.length > 1 && files.some((file) => file.kind !== 'image')) return fail('invalid', 400);
    let roles = [];
    try {
      roles = cleanRoles(JSON.parse(String(form.get('roles') ?? '[]')));
    } catch {
      // No usable role list: the read goes on without the user's names.
    }
    let roleTimes = null;
    try {
      roleTimes = JSON.parse(String(form.get('roleTimes') ?? '{}'));
    } catch {
      // No usable times: the agenda's roles go by their names, as they did before.
    }
    // The user saw what the reader made of the file and asked for the AI instead.
    const forceAi = form.get('mode') === 'ai';
    return files[0].kind === 'image' ? { images: files, roles, roleTimes } : { file: files[0], roles, roleTimes, forceAi };
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8').decode(raw));
  } catch {
    return fail('invalid', 400);
  }
  const text = cleanText(body?.text);
  if (!text) return fail('invalid', 400);
  if (text.length > AGENDA_TEXT_MAX) return fail('text_too_long', 413);
  return { text, roles: cleanRoles(body?.roles), roleTimes: body?.roleTimes };
}

// ---------------------------------------------------------------------------
// Documents: file -> text
// ---------------------------------------------------------------------------

/** A string safe to put in a RegExp as itself. */
const literally = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What toMarkdown wraps a document in, taken off: the "# <name>.<ext>" title
 * it adds (the name is ours, see documentText), a PDF's "## Metadata" list
 * (producer, dates), and its "## Contents" and "### Page N" headings. None of
 * it is what the user wrote.
 */
function stripConverterFrame(markdown, docName) {
  const title = new RegExp(`^#\\s+${literally(docName)}\\.[a-z0-9]+\\s*$`, 'i');
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inMetadata = false;
  lines.forEach((line, index) => {
    if (index === 0 && title.test(line)) return;
    if (/^##\s+Metadata\s*$/.test(line)) {
      inMetadata = true;
      return;
    }
    if (inMetadata) {
      if (!/^#{1,3}\s/.test(line)) return;
      inMetadata = false;
    }
    if (/^##\s+Contents\s*$/.test(line) || /^###\s+Page\s+\d+\s*$/.test(line)) return;
    out.push(line);
  });
  return out.join('\n');
}

/** A string without the run of `char` at its end. A loop, because /x+$/ rescans the run from every start. */
function dropTrailing(text, char) {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * toMarkdown's Markdown as plain lines a reader can read: a table row becomes
 * tab-separated cells (what a copied table pastes as), and heading, emphasis
 * and list marks go.
 *
 * Every step is one pass over the line: a file's text is whatever its author
 * put in it, and a pattern that backtracks took seconds on 80,000 spaces.
 *
 * @param {string} markdown
 * @param {string} [docName] - the name documentText gave the converter, whose
 *   "# <docName>.<ext>" title is dropped: 'agenda' unless a route says otherwise
 */
export function markdownToPlain(markdown, docName = 'agenda') {
  const lines = [];
  for (const raw of stripConverterFrame(markdown, docName).split('\n')) {
    let line = raw.replace(/<br\s*\/?>/gi, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    const row = line.trim();
    if (row.startsWith('|')) {
      // The rule under a table's header row: | --- | :---: |
      if (/^[\s:|-]+$/.test(row)) continue;
      line = dropTrailing(
        row
          .slice(1, row.endsWith('|') ? -1 : undefined)
          .split('|')
          .map((cell) => cell.trim())
          .join('\t'),
        '\t'
      );
    } else {
      line = line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*[-*+]\s+/, '')
        .replace(/^\s*\d{1,3}[.)]\s+/, '')
        .replace(/^\s*>\s?/, '');
    }
    line = line.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/`([^`]*)`/g, '$1');
    lines.push(line.trimEnd());
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// How much of a document's text is looked at before it is cut to
// AGENDA_TEXT_MAX: room for the converter's frame and Markdown marks around
// the text, and a ceiling on what the helpers above have to scan for a long file.
const CONVERTED_MAX = AGENDA_TEXT_MAX * 4;

/**
 * A CSV as tab-separated lines, the shape a copied table pastes as. Quoted
 * cells keep their commas; nothing fancier is needed for a list of roles and
 * names.
 */
export function csvToTabbed(csv) {
  return String(csv ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const cells = [];
      let cell = '';
      let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        const char = line[i];
        if (quoted) {
          if (char === '"' && line[i + 1] === '"') {
            cell += '"';
            i += 1;
          } else if (char === '"') quoted = false;
          else cell += char;
        } else if (char === '"') quoted = true;
        else if (char === ',') {
          cells.push(cell.trim());
          cell = '';
        } else cell += char;
      }
      cells.push(cell.trim());
      return dropTrailing(cells.join('\t'), '\t');
    })
    .join('\n');
}

/**
 * The text of an uploaded document. The converter is given the type by a
 * name of the route's (`<name>.<ext>`), never the user's file name.
 *
 * @param {object} env - AI (toMarkdown)
 * @param {{bytes: Uint8Array, extension: string, kind: string, mime: string}} file
 * @param {{name: string, tag: string}} route - the converter's file name ('agenda', 'roles') and the log tag
 * @returns {Promise<{text: string}|{error: string, status: number}>}
 */
export async function documentText(env, file, { name, tag }) {
  if (file.kind === 'text') {
    const decoded = new TextDecoder('utf-8').decode(file.bytes.subarray(0, CONVERTED_MAX));
    return { text: cleanText(file.extension === 'csv' ? csvToTabbed(decoded) : decoded) };
  }
  if (typeof env.AI?.toMarkdown !== 'function') return fail('unavailable', 503);
  let converted;
  try {
    converted = await env.AI.toMarkdown({
      name: `${name}.${file.extension}`,
      blob: new Blob([file.bytes], { type: file.mime }),
    });
  } catch (err) {
    console.warn(`${tag}: toMarkdown failed for`, file.extension, err?.name || 'Error', failureLabel(err?.message));
    return fail('unreadable', 422);
  }
  const doc = Array.isArray(converted) ? converted[0] : converted;
  if (!doc || doc.format === 'error' || typeof doc.data !== 'string') return fail('unreadable', 422);
  return { text: cleanText(markdownToPlain(doc.data.slice(0, CONVERTED_MAX), name)) };
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

/** A picture as a chat message part: a data URL, as both providers take it. */
export function imagePart(image) {
  return {
    type: 'image_url',
    image_url: { url: `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}` },
  };
}

function listFromJson(content, key) {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(content.slice(start, end + 1));
    return Array.isArray(parsed?.[key]) ? parsed[key] : null;
  } catch {
    return null;
  }
}

/** Every innermost {...} that parses on its own and has a "name": an answer cut off mid-list still holds whole entries. */
function entriesFromFragments(content) {
  const out = [];
  for (const [fragment] of content.matchAll(/\{[^{}]*\}/g)) {
    try {
      const entry = JSON.parse(fragment);
      if (entry && typeof entry === 'object' && 'name' in entry) out.push(entry);
    } catch {
      // a broken entry: skip it, keep the rest
    }
  }
  return out.length ? out : null;
}

/**
 * The list a model was asked for, `{"<key>": [...]}`, as it answered it: the
 * JSON alone, JSON in fences or prose, or failing that the whole entries of an
 * answer cut off mid-list. Null when the answer is none of these (the caller
 * then tries the next model). The entries are as the model wrote them: the
 * route checks every field.
 *
 * @param {unknown} content
 * @param {string} key - 'speakers', 'roles'
 * @returns {Array<unknown>|null}
 */
export function answerList(content, key) {
  if (typeof content !== 'string') return null;
  return listFromJson(content, key) ?? entriesFromFragments(content);
}

/** Free OpenRouter ids only, at most 3 (its limit for `models`). */
function fallbackModels(configured, defaults) {
  const list = String(configured || '')
    .split(',')
    .map((model) => model.trim())
    .filter((model) => model.endsWith(':free') || model === 'openrouter/free');
  return (list.length ? list : defaults).slice(0, 3);
}

async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a log line may say about a failure: the start of the message, up to its
 * first colon or line break. That is where a provider puts its error code
 * ("3040", "AiError", "Rate limit exceeded"); anything after could quote what
 * it was sent, and what a user sends is never logged.
 */
export const failureLabel = (message) => String(message ?? '').split(/[:\n]/)[0].trim().slice(0, 60) || 'unknown';

/**
 * Ask Workers AI. `parse(content)` turns its answer into what the route
 * returns, or null when it is not the JSON asked for.
 *
 * @param {object} env - AI, AGENDA_AI_MODEL
 * @param {Array<object>} messages
 * @param {{parse: (content: string) => Array<unknown>|null, tag: string}} route
 * @returns {Promise<{items: Array<unknown>, provider: 'workers-ai', model: string}|null>}
 *   null when it failed or answered nothing usable: then ask OpenRouter
 */
export async function askWorkersAi(env, messages, { parse, tag }) {
  if (typeof env.AI?.run !== 'function') return null;
  const model = env.AGENDA_AI_MODEL || DEFAULT_MODEL;
  try {
    const answer = await withTimeout(
      env.AI.run(model, {
        messages,
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        temperature: 0.1,
        // Listing what a page says needs no chain of thought, and a model that
        // thinks spends the token budget on it.
        chat_template_kwargs: { enable_thinking: false },
      }),
      WORKERS_AI_TIMEOUT_MS
    );
    // Chat models answer OpenAI-style; older ones put the text in `response`.
    const content = answer?.choices?.[0]?.message?.content ?? answer?.response;
    const items = parse(typeof content === 'string' ? content : JSON.stringify(content ?? ''));
    if (items) return { items, provider: 'workers-ai', model };
    console.warn(`${tag}: workers-ai answered nothing usable`);
  } catch (err) {
    // Over the daily free allocation, a cold model, a timeout: the fallback takes it.
    console.warn(`${tag}: workers-ai failed:`, err?.name || 'Error', failureLabel(err?.message));
  }
  return null;
}

/**
 * Ask OpenRouter's free models, the vision list when the read has pictures.
 * `parse` as for askWorkersAi.
 *
 * @param {object} env - OPENROUTER_API_KEY, AGENDA_AI_FALLBACK_MODELS, AGENDA_AI_FALLBACK_VISION_MODELS
 * @param {Array<object>} messages
 * @param {{parse: (content: unknown) => Array<unknown>|null, tag: string, vision: boolean, fetch: typeof fetch}} route
 * @returns {Promise<{items: Array<unknown>, provider: 'openrouter', model: string|null}|null>}
 */
export async function askOpenRouter(env, messages, { parse, tag, vision, fetch: doFetch }) {
  if (!env.OPENROUTER_API_KEY) return null;
  let asked = vision
    ? fallbackModels(env.AGENDA_AI_FALLBACK_VISION_MODELS, FALLBACK_VISION_MODELS)
    : fallbackModels(env.AGENDA_AI_FALLBACK_MODELS, FALLBACK_TEXT_MODELS);
  for (;;) {
    let upstream;
    try {
      upstream = await doFetch(OPENROUTER_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          models: asked,
          messages,
          temperature: 0.1,
          max_tokens: MAX_OUTPUT_TOKENS,
          reasoning: { enabled: false },
        }),
        signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
      });
    } catch (err) {
      console.warn(`${tag}: openrouter unreachable`, err?.name || 'Error');
      return null;
    }
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      // A retired id fails the whole request instead of falling through
      // (worker/tabletopics-match.js): drop it and ask the rest.
      const retired = upstream.status === 400 && asked.length > 1 ? retiredModel(detail, asked) : null;
      if (retired) {
        console.warn(`${tag}: model retired, update the fallback list:`, retired);
        asked = asked.filter((model) => model !== retired);
        continue;
      }
      let label = 'unknown';
      try {
        label = failureLabel(JSON.parse(detail)?.error?.message);
      } catch {
        // not JSON: the status says enough
      }
      console.warn(`${tag}: openrouter`, upstream.status, label);
      return null;
    }
    let data;
    try {
      data = await upstream.json();
    } catch {
      return null;
    }
    const items = parse(data?.choices?.[0]?.message?.content);
    if (!items) console.warn(`${tag}: openrouter answered nothing usable from`, data?.model);
    return items ? { items, provider: 'openrouter', model: data?.model || null } : null;
  }
}

// ---------------------------------------------------------------------------
// Limits: one budget per account, whichever route reads
// ---------------------------------------------------------------------------

/** Whether AGENDA_AI_LIMITER says this account has read enough this minute. */
export async function throttled(env, uid) {
  if (!env.AGENDA_AI_LIMITER?.limit) return false;
  try {
    const { success } = await env.AGENDA_AI_LIMITER.limit({ key: `agenda-ai:${uid}` });
    return !success;
  } catch {
    return false; // a limiter that is down must not take the feature down
  }
}

const dayKey = (uid, now) => `agenda-ai:${uid}:${new Date(now).toISOString().slice(0, 10)}`;

/**
 * Count one model read against the account's day, and say whether it is over.
 *
 * Approximate, and it cannot be otherwise on KV: a read may be up to a minute
 * old and two requests at once see the same count. The write is awaited so the
 * next request has the best chance of seeing it; AGENDA_AI_LIMITER bounds what
 * a burst can get past this. It stops a steady runaway. It does not meter.
 */
export async function spendDailyRead(env, uid, now) {
  const store = env.PROFILES;
  if (!store) return false;
  const max = Number(env.AGENDA_AI_DAILY_MAX) > 0 ? Number(env.AGENDA_AI_DAILY_MAX) : DAILY_MAX;
  const key = dayKey(uid, now);
  let used = 0;
  try {
    used = Number(await store.get(key)) || 0;
  } catch {
    return false;
  }
  if (used >= max) return true;
  await store.put(key, String(used + 1), { expirationTtl: DAY_COUNTER_TTL_S }).catch(() => {});
  return false;
}

/**
 * One event per read for the dashboard: what kind, who answered, how it went.
 * Never the content, and no person: `distinctId` names the route.
 *
 * @param {object} env
 * @param {{waitUntil?: (p: Promise) => void}} ctx
 * @param {string} event - 'agenda_ai_read', 'roles_ai_read'
 * @param {string} distinctId - 'agenda-ai', 'roles-ai'
 * @param {object} properties
 */
export function trackRead(env, ctx, event, distinctId, properties) {
  const capture = capturePostHogEvent(env, event, {
    distinct_id: distinctId,
    $process_person_profile: false,
    ...properties,
  });
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(capture);
}
