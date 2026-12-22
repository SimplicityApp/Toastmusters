import {
  requestAgendaRead,
  normalizeAgendaItems,
  agendaFileType,
  agendaFileProblem,
  agendaReadMessage,
  prepareAgendaImages,
  agendaImageBands,
  readAgendaForImport,
  agendaReadRoleTimes,
  AGENDA_FILE_ACCEPT,
  AGENDA_FILE_MAX_BYTES,
  AGENDA_IMPORT_ENDPOINT,
  AGENDA_ITEMS_MAX,
  AGENDA_READ_MESSAGES,
} from '../agendaImport.js';
import { ROLE_OPTIONS } from '../timingRules.js';
import { getEntitlement, resetEntitlementForTests, setEntitlement } from '../entitlement.js';

describe('agendaFileType and agendaFileProblem', () => {
  it('knows the documents by extension and a photo by extension or MIME type', () => {
    expect(agendaFileType({ name: 'Agenda Nov.PDF' })).toMatchObject({ extension: 'pdf', kind: 'document' });
    expect(agendaFileType({ name: 'agenda.docx' })).toMatchObject({ kind: 'document' });
    expect(agendaFileType({ name: 'roles.xlsx' })).toMatchObject({ kind: 'document' });
    expect(agendaFileType({ name: 'roles.csv' })).toMatchObject({ kind: 'text' });
    expect(agendaFileType({ name: 'IMG_0042.JPG' })).toMatchObject({ extension: 'jpg', kind: 'image', mime: 'image/jpeg' });
    // A screenshot pasted from the clipboard arrives as "image.png" or with no name at all.
    expect(agendaFileType({ name: '', type: 'image/png' })).toMatchObject({ extension: 'png', kind: 'image' });
  });

  it('refuses what the reader cannot take', () => {
    expect(agendaFileType({ name: 'agenda.doc' })).toBeNull();
    expect(agendaFileType({ name: 'agenda.pptx' })).toBeNull();
    expect(agendaFileType({ name: 'photo.heic', type: 'image/heic' })).toBeNull();
    expect(agendaFileProblem({ name: 'agenda.pages', size: 10 })).toBe('unsupported');
    expect(agendaFileProblem({ name: 'agenda.pdf', size: AGENDA_FILE_MAX_BYTES + 1 })).toBe('too_large');
    expect(agendaFileProblem({ name: 'agenda.pdf', size: AGENDA_FILE_MAX_BYTES })).toBeNull();
  });

  it('offers every image and the documents in the file picker', () => {
    expect(AGENDA_FILE_ACCEPT.split(',')).toEqual(
      expect.arrayContaining(['image/*', '.pdf', '.docx', '.xlsx', '.xls', '.csv', '.txt'])
    );
  });
});

describe('normalizeAgendaItems', () => {
  it('keeps name, role and role text, trimmed, and drops rows with no name', () => {
    expect(
      normalizeAgendaItems([
        { name: '  Sarah   Chen ', role: 'Ice Breaker', roleText: '1st Speaker' },
        { name: '', role: 'Timer' },
        { name: 'Raj', role: null, roleText: 'Word of the day' },
        { name: 'Priya', role: 'Short Roles', roleText: 'Grammarian', originalShortRole: 'Grammarian' },
        null,
        'nonsense',
      ])
    ).toEqual([
      { name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' },
      { name: 'Raj', role: null, roleText: 'Word of the day' },
      { name: 'Priya', role: 'Short Roles', roleText: 'Grammarian', originalShortRole: 'Grammarian' },
    ]);
  });

  it('keeps a slot length only on a row with no role, and only a sound one (#241)', () => {
    expect(
      normalizeAgendaItems([
        { name: 'Cy', role: null, roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
        { name: 'Di', role: null, roleText: 'Toast', slotLength: { min: 180, max: 120 } },
        { name: 'Ed', role: 'Ice Breaker', roleText: 'Speech 1', slotLength: { min: 240, max: 360 } },
      ])
    ).toEqual([
      { name: 'Cy', role: null, roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
      { name: 'Di', role: null, roleText: 'Toast' },
      { name: 'Ed', role: 'Ice Breaker', roleText: 'Speech 1' },
    ]);
  });

  it('caps the rows and the lengths, and takes nothing from a non-array', () => {
    const many = Array.from({ length: AGENDA_ITEMS_MAX + 10 }, (_, i) => ({ name: `Speaker ${i}`, role: 'A' }));
    expect(normalizeAgendaItems(many)).toHaveLength(AGENDA_ITEMS_MAX);
    expect(normalizeAgendaItems([{ name: 'x'.repeat(500) }])[0].name).toHaveLength(80);
    expect(normalizeAgendaItems({ name: 'A' })).toEqual([]);
  });
});

describe('requestAgendaRead', () => {
  const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const ITEMS = [{ name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' }];

  it('posts a text and the role list as JSON, with the session token', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const result = await requestAgendaRead({ text: 'some agenda', roles: ['Ice Breaker'], getToken: () => 'tok', fetchImpl });

    expect(result).toEqual({ ok: true, items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(AGENDA_IMPORT_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ text: 'some agenda', roles: ['Ice Breaker'] });
  });

  it('posts a file as a form, and leaves the Content-Type to the browser', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'reader', provider: null });
    const file = new File(['%PDF-1.7'], 'agenda.pdf', { type: 'application/pdf' });
    const result = await requestAgendaRead({ files: [file], roles: ['Ice Breaker'], fetchImpl });

    expect(result).toMatchObject({ ok: true, via: 'reader', provider: null });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers).toEqual({});
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get('file').name).toBe('agenda.pdf');
    expect(JSON.parse(init.body.get('roles'))).toEqual(['Ice Breaker']);
    expect(init.body.has('roleTimes')).toBe(false);
  });

  it('sends the times of the listed roles beside them, as JSON and in a form', async () => {
    const roleTimes = { 'Ice Breaker': [240, 300, 360], 'Not Listed': [1, 2, 3] };
    const asText = answer({ items: ITEMS });
    await requestAgendaRead({ text: 'some agenda', roles: ['Ice Breaker', '1min Role'], roleTimes, fetchImpl: asText });
    expect(JSON.parse(asText.mock.calls[0][1].body)).toEqual({
      text: 'some agenda',
      roles: ['Ice Breaker', '1min Role'],
      roleTimes: { 'Ice Breaker': [240, 300, 360] },
    });

    const asFile = answer({ items: ITEMS });
    const file = new File(['%PDF-1.7'], 'agenda.pdf', { type: 'application/pdf' });
    await requestAgendaRead({ files: [file], roles: ['Ice Breaker'], roleTimes, fetchImpl: asFile });
    expect(JSON.parse(asFile.mock.calls[0][1].body.get('roleTimes'))).toEqual({ 'Ice Breaker': [240, 300, 360] });
  });

  it('sends no times when none of the listed roles has any', async () => {
    const fetchImpl = answer({ items: ITEMS });
    await requestAgendaRead({ text: 'x', roles: ['Ice Breaker'], roleTimes: { 'Not Listed': [1, 2, 3] }, fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ text: 'x', roles: ['Ice Breaker'] });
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
    [422, { error: 'no_speakers' }, 'no_speakers'],
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [429, { error: 'daily_limit' }, 'daily_limit'],
    [502, { error: 'unavailable' }, 'unavailable'],
  ])('turns a %i %j into the reason "%s"', async (status, body, reason) => {
    const result = await requestAgendaRead({ text: 'x', fetchImpl: answer(body, status) });
    expect(result).toMatchObject({ ok: false, reason, status });
    expect(AGENDA_READ_MESSAGES[reason]).toBeTruthy();
  });

  it('hands back the entitlement a 402 carries', async () => {
    const entitlement = { plan: 'free', entitled: false };
    const result = await requestAgendaRead({ text: 'x', fetchImpl: answer({ error: 'upgrade_required', entitlement }, 402) });
    expect(result.entitlement).toEqual(entitlement);
  });

  it('treats a 200 with no usable rows as "no speakers"', async () => {
    expect(await requestAgendaRead({ text: 'x', fetchImpl: answer({ items: [] }) })).toMatchObject({ ok: false, reason: 'no_speakers' });
    expect(await requestAgendaRead({ text: 'x', fetchImpl: answer({ items: [{ name: '' }] }) })).toMatchObject({ ok: false, reason: 'no_speakers' });
  });

  it('never rejects: a network error or an HTML error page is "unavailable"', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await requestAgendaRead({ text: 'x', fetchImpl: down })).toEqual({ ok: false, reason: 'unavailable', status: 0, entitlement: null });
    const html = vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await requestAgendaRead({ text: 'x', fetchImpl: html })).toMatchObject({ ok: false, reason: 'unavailable', status: 502 });
  });

  it('has a message for every reason, and a fallback for an unknown one', () => {
    expect(agendaReadMessage('no_text')).toMatch(/scan/);
    expect(agendaReadMessage('something_new')).toBe(AGENDA_READ_MESSAGES.unavailable);
  });
});

describe('agendaImageBands and prepareAgendaImages', () => {
  const canvasStub = () => {
    const drawn = [];
    const makeCanvas = (width, height) => ({
      width,
      height,
      getContext: () => ({ fillRect: () => {}, drawImage: (...args) => drawn.push(args.slice(1)) }),
      toBlob: (resolve, type) => resolve(new Blob(['jpeg-bytes'], { type })),
    });
    return { makeCanvas, drawn };
  };

  it('cuts a tall page into overlapping bands and leaves a wide one whole', () => {
    expect(agendaImageBands(1600, 1000)).toEqual([[0, 1]]);
    expect(agendaImageBands(1000, 1100)).toEqual([[0, 1]]);
    // A portrait page: two bands that share the middle sixth.
    expect(agendaImageBands(3000, 4000)).toEqual([[0, 0.58], [0.42, 0.58]]);
    // A long screenshot: three.
    expect(agendaImageBands(1000, 3000)).toEqual([[0, 0.4], [0.3, 0.4], [0.6, 0.4]]);
  });

  it('sends a portrait photo as two JPEG bands, each within the long-edge limit', async () => {
    const { makeCanvas, drawn } = canvasStub();
    const photo = new File([new Uint8Array(3_000_000)], 'IMG_0042.png', { type: 'image/png' });
    const out = await prepareAgendaImages(photo, { decode: async () => ({ width: 3000, height: 4000 }), makeCanvas });

    expect(out.map((file) => [file.name, file.type])).toEqual([
      ['agenda-1.jpg', 'image/jpeg'],
      ['agenda-2.jpg', 'image/jpeg'],
    ]);
    // source x, y, width, height -> canvas x, y, width, height
    expect(drawn).toEqual([
      [0, 0, 3000, 2320, 0, 0, 1600, 1237],
      [0, 1680, 3000, 2320, 0, 0, 1600, 1237],
    ]);
  });

  it('scales a wide photo down in one piece', async () => {
    const { makeCanvas, drawn } = canvasStub();
    const photo = new File([new Uint8Array(3_000_000)], 'IMG_0042.jpg', { type: 'image/jpeg' });
    const out = await prepareAgendaImages(photo, { decode: async () => ({ width: 4000, height: 3000 }), makeCanvas });

    expect(out.map((file) => file.name)).toEqual(['agenda.jpg']);
    expect(drawn).toEqual([[0, 0, 4000, 3000, 0, 0, 1600, 1200]]);
  });

  it('lets the decoded picture go on every path', async () => {
    const { makeCanvas } = canvasStub();
    const decoded = (width, height) => {
      const picture = { width, height, close: vi.fn() };
      return { picture, decode: async () => picture };
    };
    const photo = new File([new Uint8Array(3_000_000)], 'IMG.jpg', { type: 'image/jpeg' });
    const small = new File([new Uint8Array(2000)], 'shot.png', { type: 'image/png' });

    const cut = decoded(3000, 4000);
    await prepareAgendaImages(photo, { decode: cut.decode, makeCanvas });
    expect(cut.picture.close).toHaveBeenCalledTimes(1);

    const untouched = decoded(800, 600);
    await prepareAgendaImages(small, { decode: untouched.decode, makeCanvas });
    expect(untouched.picture.close).toHaveBeenCalledTimes(1);

    const empty = decoded(0, 0);
    await prepareAgendaImages(photo, { decode: empty.decode, makeCanvas });
    expect(empty.picture.close).toHaveBeenCalledTimes(1);

    const failing = decoded(3000, 4000);
    const noBlob = (width, height) => ({ width, height, getContext: () => ({ fillRect: () => {}, drawImage: () => {} }), toBlob: (resolve) => resolve(null) });
    expect(await prepareAgendaImages(photo, { decode: failing.decode, makeCanvas: noBlob })).toEqual([photo]);
    expect(failing.picture.close).toHaveBeenCalledTimes(1);
  });

  it('leaves a small picture and an undecodable file as they are', async () => {
    const { makeCanvas } = canvasStub();
    const small = new File([new Uint8Array(2000)], 'shot.png', { type: 'image/png' });
    expect(await prepareAgendaImages(small, { decode: async () => ({ width: 800, height: 600 }), makeCanvas })).toEqual([small]);

    const broken = new File([new Uint8Array(10)], 'photo.jpg', { type: 'image/jpeg' });
    expect(await prepareAgendaImages(broken, { decode: async () => { throw new Error('cannot decode'); }, makeCanvas })).toEqual([broken]);
  });
});

describe('agendaReadRoleTimes', () => {
  const RULES = {
    'Ice Breaker': { green: 240, yellow: 300, red: 360, graceAfterRed: 30 },
    '1min Role': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
    Custom: { green: 30, yellow: 45, red: 60 },
    'Not In The List': { green: 60, yellow: 90, red: 120 },
    Falling: { green: 90, yellow: 60, red: 120 },
    Texty: { green: '30', yellow: 45, red: 60 },
    Zero: { green: 0, yellow: 0, red: 0 },
    // A break's rule counts it down: green at 60% of its length, red at the end.
    'Take a Break': { green: 360, yellow: 480, red: 600, countdown: true },
  };

  it('gives green, yellow and red in seconds for each role a read may set', () => {
    // Custom is never offered to the reader, and a break's times are not a slot's length.
    expect(agendaReadRoleTimes(['Ice Breaker', '1min Role', 'Custom', 'Take a Break'], RULES)).toEqual({
      'Ice Breaker': [240, 300, 360],
      '1min Role': [30, 45, 60],
    });
  });

  it('leaves out a role whose times are not three rising numbers', () => {
    expect(agendaReadRoleTimes(['Falling', 'Texty', 'Zero', 'No Rule'], RULES)).toEqual({});
    expect(agendaReadRoleTimes(['Ice Breaker'], null)).toEqual({});
    expect(agendaReadRoleTimes(null, RULES)).toEqual({});
  });

  it('reads only a rule the list itself holds', () => {
    expect(agendaReadRoleTimes(['toString', 'constructor', '__proto__'], RULES)).toEqual({});
  });
});

describe('readAgendaForImport', () => {
  const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const ITEMS = [{ name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' }];
  const band = (name) => new File(['jpeg'], name, { type: 'image/jpeg' });

  it("passes the roles' times on with the read", async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    await readAgendaForImport({ text: 'x', roles: ['Ice Breaker'], roleTimes: { 'Ice Breaker': [240, 300, 360] }, fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).roleTimes).toEqual({ 'Ice Breaker': [240, 300, 360] });
  });

  it('sends a photo as the bands it was cut into', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const prepare = vi.fn(async () => [band('agenda-1.jpg'), band('agenda-2.jpg')]);
    const photo = new File([new Uint8Array(9_000_000)], 'IMG_0042.heic', { type: 'image/heic' });

    const result = await readAgendaForImport({ file: photo, roles: ['Ice Breaker'], fetchImpl, prepare });

    expect(result.ok).toBe(true);
    expect(prepare).toHaveBeenCalledWith(photo);
    expect(fetchImpl.mock.calls[0][1].body.getAll('file').map((file) => file.name)).toEqual(['agenda-1.jpg', 'agenda-2.jpg']);
  });

  it('sends a document as it is, without trying to decode it', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'reader', provider: null });
    const prepare = vi.fn();
    const pdf = new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });

    await readAgendaForImport({ file: pdf, fetchImpl, prepare });

    expect(prepare).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls[0][1].body.getAll('file')).toHaveLength(1);
  });

  it('asks for the AI\'s reading of a file when told to skip the reader', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const pdf = new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });

    await readAgendaForImport({ file: pdf, forceAi: true, fetchImpl });
    expect(fetchImpl.mock.calls[0][1].body.get('mode')).toBe('ai');

    await readAgendaForImport({ file: pdf, fetchImpl });
    expect(fetchImpl.mock.calls[1][1].body.get('mode')).toBeNull();
  });

  it('refuses a text past the limit without sending it, and says it is the text that is too long', async () => {
    const fetchImpl = answer({ items: ITEMS });
    const result = await readAgendaForImport({ text: 'x'.repeat(20_001), fetchImpl });

    expect(result).toMatchObject({ ok: false, reason: 'text_too_long' });
    expect(result.message).toMatch(/too long to read in one go/);
    expect(result.message).not.toMatch(/5 MB/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['a type the reader does not take', new File(['x'], 'slides.pptx'), 'unsupported'],
    ['a photo that could not be decoded into a type it takes', new File(['x'], 'IMG.heic', { type: 'image/heic' }), 'unsupported'],
    ['a document over the limit', new File([new Uint8Array(AGENDA_FILE_MAX_BYTES + 1)], 'agenda.pdf'), 'too_large'],
  ])('refuses %s without sending it, with the message to show', async (_name, file, reason) => {
    const fetchImpl = answer({ items: ITEMS });
    const result = await readAgendaForImport({ file, fetchImpl, prepare: async (given) => [given] });

    expect(result).toMatchObject({ ok: false, reason, message: AGENDA_READ_MESSAGES[reason] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('adds the message to a failed read, and records the entitlement a 402 carries', async () => {
    resetEntitlementForTests();
    setEntitlement({ plan: 'pro', entitled: true });
    const fetchImpl = answer({ error: 'upgrade_required', entitlement: { plan: 'free', entitled: false } }, 402);

    const result = await readAgendaForImport({ text: 'x', fetchImpl });

    expect(result).toMatchObject({ ok: false, reason: 'upgrade_required', message: 'AI import is a Pro feature.' });
    expect(getEntitlement().plan).toBe('free');
  });
});
