import {
  requestRolesRead,
  readRolesForImport,
  normalizeRolesRead,
  rolesReadMessage,
  ROLES_IMPORT_ENDPOINT,
  ROLES_READ_MESSAGES,
} from '../rolesImport.js';
import { AGENDA_FILE_MAX_BYTES, AGENDA_ROLES_MAX, AGENDA_TEXT_MAX } from '../agendaImport.js';
import { ROLE_TIME_MAX_SECONDS } from '../roleListText.js';
import { BREAK_ROLE } from '../timingRules.js';
import { getEntitlement, resetEntitlementForTests, setEntitlement } from '../entitlement.js';
import * as shared from '../index.js';

const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const ROLES = [{ name: 'Ah Counter', green: 60, yellow: 90, red: 120 }];

describe('the shared package', () => {
  it('exports the roles reader and the format from its index', () => {
    for (const name of ['requestRolesRead', 'readRolesForImport', 'normalizeRolesRead', 'readRoleList', 'formatRoleList', 'diffRoleList', 'applyRoleListDiff', 'rangeToRules']) {
      expect(typeof shared[name]).toBe('function');
    }
    expect(shared.ROLES_IMPORT_ENDPOINT).toBe('/api/roles/import');
  });
});

describe('normalizeRolesRead', () => {
  it('keeps name and times, trimmed, and drops anything else the answer carries (AC-20)', () => {
    expect(
      normalizeRolesRead([
        { name: '  Ah   Counter ', green: 60, yellow: 90, red: 120, min: 60, max: 120, note: 'x' },
        { name: 'Grammarian\u0007', green: 120.4, yellow: 150, red: 179.6 },
        { name: 'Toast', green: null, yellow: null, red: null },
      ])
    ).toEqual([
      { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
      { name: 'Grammarian', green: 120, yellow: 150, red: 180 },
      { name: 'Toast', green: null, yellow: null, red: null },
    ]);
  });

  it('gives times all as numbers or all as null', () => {
    const timesOf = (role) => {
      const [{ green, yellow, red }] = normalizeRolesRead([{ name: 'A', ...role }]);
      return [green, yellow, red];
    };
    expect(timesOf({ green: 60, yellow: null, red: 120 })).toEqual([null, null, null]);
    expect(timesOf({ green: 90, yellow: 60, red: 120 })).toEqual([null, null, null]);
    expect(timesOf({ green: 60, yellow: 60, red: 120 })).toEqual([null, null, null]);
    expect(timesOf({ green: 0, yellow: 60, red: 120 })).toEqual([null, null, null]);
    expect(timesOf({ green: 60, yellow: 90, red: ROLE_TIME_MAX_SECONDS + 1 })).toEqual([null, null, null]);
    expect(timesOf({ green: '60', yellow: 90, red: 120 })).toEqual([null, null, null]);
    expect(timesOf({ green: 1, yellow: 2, red: ROLE_TIME_MAX_SECONDS })).toEqual([1, 2, ROLE_TIME_MAX_SECONDS]);
    // Rounding that makes two times meet leaves them unusable.
    expect(timesOf({ green: 1.2, yellow: 1.4, red: 3 })).toEqual([null, null, null]);
    expect(timesOf({})).toEqual([null, null, null]);
  });

  it('drops a role with no name, a name over 60 characters, and the break', () => {
    expect(
      normalizeRolesRead([
        { name: '', green: 60, yellow: 90, red: 120 },
        { name: '   ' },
        { name: 42 },
        { name: 'x'.repeat(61) },
        { name: BREAK_ROLE },
        { name: 'take-a-break' },
        { name: 'x'.repeat(60) },
        null,
        'nonsense',
      ]).map((role) => role.name)
    ).toEqual(['x'.repeat(60)]);
  });

  it('keeps each role once, by roleKey, the first as written', () => {
    expect(normalizeRolesRead([{ name: 'Ah Counter', green: 60, yellow: 90, red: 120 }, { name: 'ah-counter' }])).toEqual([
      { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
    ]);
  });

  it('caps the roles, and takes nothing from a non-array', () => {
    const many = Array.from({ length: AGENDA_ROLES_MAX + 10 }, (_, i) => ({ name: `Role ${i}` }));
    expect(normalizeRolesRead(many)).toHaveLength(AGENDA_ROLES_MAX);
    expect(normalizeRolesRead({ name: 'A' })).toEqual([]);
    expect(normalizeRolesRead(undefined)).toEqual([]);
  });
});

describe('requestRolesRead', () => {
  it('posts a text and the role names as JSON, with the session token', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES, provider: 'workers-ai', model: 'm', ms: 900 });
    const result = await requestRolesRead({ text: 'Our Ah Counter has 1-2 min.', roles: ['Ah Counter'], getToken: () => 'tok', fetchImpl });

    expect(result).toEqual({ ok: true, via: 'ai', roles: ROLES, provider: 'workers-ai' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(ROLES_IMPORT_ENDPOINT);
    expect(url).toBe('/api/roles/import');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ text: 'Our Ah Counter has 1-2 min.', roles: ['Ah Counter'] });
  });

  it('sends no token where there is none: the web app goes by its cookie', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    await requestRolesRead({ text: 'x', fetchImpl });
    await requestRolesRead({ text: 'x', getToken: () => null, fetchImpl });
    for (const [, init] of fetchImpl.mock.calls) expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ text: 'x', roles: [] });
  });

  it('posts a file as a form with the role names, and leaves the Content-Type to the browser', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES, provider: 'openrouter' });
    const file = new File(['%PDF-1.7'], 'guide.pdf', { type: 'application/pdf' });
    const result = await requestRolesRead({ files: [file], roles: ['Ah Counter', 'Grammarian'], getToken: () => 'tok', fetchImpl });

    expect(result).toMatchObject({ ok: true, via: 'ai', provider: 'openrouter' });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.getAll('file').map((part) => part.name)).toEqual(['guide.pdf']);
    expect(JSON.parse(init.body.get('roles'))).toEqual(['Ah Counter', 'Grammarian']);
    expect(init.body.has('text')).toBe(false);
  });

  it('sends at most three pictures and 60 role names', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    const bands = [1, 2, 3, 4].map((n) => new File(['jpeg'], `roles-${n}.jpg`, { type: 'image/jpeg' }));
    const names = Array.from({ length: 70 }, (_, i) => `Role ${i}`);
    await requestRolesRead({ files: bands, roles: names, fetchImpl });

    const body = fetchImpl.mock.calls[0][1].body;
    expect(body.getAll('file')).toHaveLength(3);
    expect(JSON.parse(body.get('roles'))).toHaveLength(AGENDA_ROLES_MAX);
  });

  it('hands back the text of a document in the simple format, read with no model', async () => {
    const text = 'Ah Counter: 1:00 / 1:30 / 2:00\n';
    const result = await requestRolesRead({ files: [new File(['x'], 'roles.docx')], fetchImpl: answer({ via: 'format', text, provider: null }) });
    expect(result).toEqual({ ok: true, via: 'format', text, provider: null });
  });

  it('cleans the roles of an AI read', async () => {
    const fetchImpl = answer({
      via: 'ai',
      roles: [{ name: ' Ah Counter ', green: 60, yellow: 90, red: 120, min: 1 }, { name: BREAK_ROLE }, { name: 'Toast' }],
      provider: 'workers-ai',
    });
    expect((await requestRolesRead({ text: 'x', fetchImpl })).roles).toEqual([
      { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
      { name: 'Toast', green: null, yellow: null, red: null },
    ]);
  });

  it('treats a 200 with nothing usable as "no roles"', async () => {
    for (const body of [{ via: 'ai', roles: [] }, { via: 'ai', roles: [{ name: '' }] }, {}, { via: 'format', text: '  ' }, { via: 'format' }]) {
      expect(await requestRolesRead({ text: 'x', fetchImpl: answer(body) })).toEqual({ ok: false, reason: 'no_roles', status: 200, entitlement: null });
    }
  });

  it.each([
    [401, {}, 'signed_out'],
    [402, { error: 'upgrade_required', entitlement: { plan: 'free' } }, 'upgrade_required'],
    [404, { error: 'Not found' }, 'unreleased'],
    [400, { error: 'invalid' }, 'invalid'],
    [413, { error: 'too_large' }, 'too_large'],
    [413, { error: 'text_too_long' }, 'text_too_long'],
    [415, { error: 'unsupported' }, 'unsupported'],
    [422, { error: 'no_text' }, 'no_text'],
    [422, { error: 'unreadable' }, 'unreadable'],
    [422, { error: 'no_roles' }, 'no_roles'],
    [422, {}, 'no_roles'],
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [429, { error: 'daily_limit' }, 'daily_limit'],
    [502, { error: 'unavailable' }, 'unavailable'],
    [503, { error: 'notConfigured' }, 'unavailable'],
  ])('turns a %i %j into the reason "%s"', async (status, body, reason) => {
    const result = await requestRolesRead({ text: 'x', fetchImpl: answer(body, status) });
    expect(result).toMatchObject({ ok: false, reason, status });
    expect(ROLES_READ_MESSAGES[reason]).toBeTruthy();
  });

  it('hands back the entitlement a 402 carries', async () => {
    const entitlement = { plan: 'free', entitled: false };
    const result = await requestRolesRead({ text: 'x', fetchImpl: answer({ error: 'upgrade_required', entitlement }, 402) });
    expect(result.entitlement).toEqual(entitlement);
  });

  it('never rejects: a network error or an HTML error page is "unavailable"', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await requestRolesRead({ text: 'x', fetchImpl: down })).toEqual({ ok: false, reason: 'unavailable', status: 0, entitlement: null });
    const html = vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await requestRolesRead({ text: 'x', fetchImpl: html })).toMatchObject({ ok: false, reason: 'unavailable', status: 502 });
  });

  it('has a message for every reason, and a fallback for an unknown one', () => {
    expect(rolesReadMessage('upgrade_required')).toBe('Reading roles with AI is part of Pro.');
    expect(rolesReadMessage('no_roles')).toBe('No roles were found in that.');
    expect(rolesReadMessage('something_new')).toBe(ROLES_READ_MESSAGES.unavailable);
    expect(Object.isFrozen(ROLES_READ_MESSAGES)).toBe(true);
  });
});

describe('readRolesForImport', () => {
  const band = (name) => new File(['jpeg'], name, { type: 'image/jpeg' });

  it('sends a text and says it was a text', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES, provider: 'workers-ai' });
    const result = await readRolesForImport({ text: 'Ah Counter 1-2 min', roles: ['Grammarian'], getToken: () => 'tok', fetchImpl });

    expect(result).toEqual({ ok: true, via: 'ai', roles: ROLES, provider: 'workers-ai', input: 'text' });
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).roles).toEqual(['Grammarian']);
  });

  it('sends a photo as the bands it was cut into', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES, provider: 'workers-ai' });
    const prepare = vi.fn(async () => [band('agenda-1.jpg'), band('agenda-2.jpg')]);
    const photo = new File([new Uint8Array(9_000_000)], 'IMG_0042.heic', { type: 'image/heic' });

    const result = await readRolesForImport({ file: photo, fetchImpl, prepare });

    expect(result).toMatchObject({ ok: true, input: 'image' });
    expect(prepare).toHaveBeenCalledWith(photo);
    expect(fetchImpl.mock.calls[0][1].body.getAll('file').map((file) => file.name)).toEqual(['agenda-1.jpg', 'agenda-2.jpg']);
  });

  it('sends a document as it is, without trying to decode it, and says it was a document', async () => {
    const fetchImpl = answer({ via: 'format', text: 'Ah Counter: 1-2 min\n' });
    const prepare = vi.fn();
    const docx = new File(['PK'], 'roles.docx');

    const result = await readRolesForImport({ file: docx, fetchImpl, prepare });

    expect(prepare).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, via: 'format', text: 'Ah Counter: 1-2 min\n', provider: null, input: 'document' });
    expect(fetchImpl.mock.calls[0][1].body.getAll('file')).toHaveLength(1);
  });

  it('calls a text or spreadsheet export a file', async () => {
    const fetchImpl = answer({ via: 'format', text: 'Ah Counter: 1-2 min\n' });
    expect((await readRolesForImport({ file: new File(['x'], 'roles.txt'), fetchImpl })).input).toBe('file');
    expect((await readRolesForImport({ file: new File(['x'], 'roles.csv'), fetchImpl })).input).toBe('file');
  });

  it('still sends a photo when cutting it fails', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    const photo = new File(['png'], 'shot.png', { type: 'image/png' });
    const result = await readRolesForImport({
      file: photo,
      fetchImpl,
      prepare: async () => {
        throw new Error('no canvas');
      },
    });
    expect(result.ok).toBe(true);
    expect(fetchImpl.mock.calls[0][1].body.get('file').name).toBe('shot.png');
  });

  it('refuses a text past the limit without sending it', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    const result = await readRolesForImport({ text: 'x'.repeat(AGENDA_TEXT_MAX + 1), fetchImpl });

    expect(result).toEqual({
      ok: false,
      reason: 'text_too_long',
      status: 0,
      entitlement: null,
      message: 'That text is too long to read. Paste a shorter part.',
      input: 'text',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['a type the reader does not take', new File(['x'], 'slides.pptx'), 'unsupported', 'file'],
    ['a photo that could not be decoded into a type it takes', new File(['x'], 'IMG.heic', { type: 'image/heic' }), 'unsupported', 'image'],
    ['a document over the limit', new File([new Uint8Array(AGENDA_FILE_MAX_BYTES + 1)], 'guide.pdf'), 'too_large', 'document'],
  ])('refuses %s without sending it, with the message to show', async (_name, file, reason, input) => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    const result = await readRolesForImport({ file, fetchImpl, prepare: async (given) => [given] });

    expect(result).toMatchObject({ ok: false, reason, message: ROLES_READ_MESSAGES[reason], input });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses bands that come to more than 5 MB together', async () => {
    const fetchImpl = answer({ via: 'ai', roles: ROLES });
    const half = () => new File([new Uint8Array(AGENDA_FILE_MAX_BYTES / 2 + 1)], 'b.jpg', { type: 'image/jpeg' });
    const result = await readRolesForImport({ file: band('IMG.jpg'), fetchImpl, prepare: async () => [half(), half()] });

    expect(result).toMatchObject({ ok: false, reason: 'too_large', message: 'That file is over 5 MB.' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('adds the message to a failed read, and records the entitlement a 402 carries', async () => {
    resetEntitlementForTests();
    setEntitlement({ plan: 'pro', entitled: true });
    const fetchImpl = answer({ error: 'upgrade_required', entitlement: { plan: 'free', entitled: false } }, 402);

    const result = await readRolesForImport({ text: 'x', fetchImpl });

    expect(result).toMatchObject({ ok: false, reason: 'upgrade_required', message: 'Reading roles with AI is part of Pro.', input: 'text' });
    expect(getEntitlement().plan).toBe('free');
  });

  it('adds the message to every other failure, and leaves the entitlement alone', async () => {
    resetEntitlementForTests();
    setEntitlement({ plan: 'pro', entitled: true });

    const result = await readRolesForImport({ text: 'x', fetchImpl: answer({ error: 'daily_limit' }, 429) });

    expect(result).toMatchObject({ ok: false, reason: 'daily_limit', message: "You've used today's AI reads. Try again tomorrow." });
    expect(getEntitlement().plan).toBe('pro');
  });
});
