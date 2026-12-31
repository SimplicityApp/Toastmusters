/** The prospects page. Everything it shows comes from scripts/lib/outreach/page.mjs. */

const $ = (id) => document.getElementById(id);

/** An element. Text goes in as text, never as markup: names come from other people's lists. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}

/** A link when it is a web address, the same words when it is not. */
function webLink(address, words = address) {
  return /^https?:\/\//i.test(address ?? '') ? el('a', { href: address, target: '_blank', rel: 'noreferrer' }, words) : words;
}

const STANDING = {
  unknown: ['New', ''], not_contacted: ['Looked at', ''],
  contacted: ['Contacted', 'going'], replied: ['Replied', 'going'], demoed: ['Saw the timer', 'going'],
  signed_up: ['Added the app', 'good'], active_user: ['Uses the timer', 'good'], known_user: ['Uses the timer', 'good'], lapsed: ['Stopped using it', ''],
  do_not_contact: ['Leave alone', 'off'],
};
const FORMATS = { unknown: 'Not known', in_person: 'In person', hybrid: 'Hybrid', online: 'Online' };
const TYPES = { unknown: 'Not known', community: 'Community', corporate: 'Corporate', university: 'University', advanced: 'Advanced' };
const USAGE = { unknown: 'Not known', signed_up: 'Someone added the app', known: 'Uses the timer, said so', active: 'Uses the timer, seen in use', lapsed: 'Stopped using it' };
const CONTACTS = { club_inbox: "The club's own inbox", officer_role: "An officer's role address", personal: "A person's own address", event: 'An event address', form: 'Web form' };
const EVENTS = {
  visit: 'Visited a meeting', introduction: 'Was introduced to them', email: 'Wrote to them', form: 'Used their web form', demo: 'Showed them the timer',
  replied: 'They replied', demo_booked: 'They booked a demo', referred: 'They sent us to another club', installed: 'They added the app',
  first_timer_start: 'They timed a first meeting', activated: 'They time their meetings with it', pro_started: 'They bought Pro',
  declined: 'They said no', opted_out: 'They asked us to stop', complained: 'They marked a message as spam', bounced: 'An email came back',
};
const ENDS_IT = new Set(['declined', 'opted_out', 'complained']);

const isOff = (club) => club.closed_on !== null || club.status === 'do_not_contact';
const VIEWS = {
  approach: ['To approach', (club) => !isOff(club) && ['unknown', 'not_contacted'].includes(club.status)],
  due: ['Follow up', (club) => !isOff(club) && club.follow_up_on !== null && club.follow_up_on <= data.today],
  talking: ['In touch', (club) => !isOff(club) && ['contacted', 'replied', 'demoed'].includes(club.status)],
  users: ['Have the timer', (club) => !isOff(club) && ['signed_up', 'active_user', 'known_user', 'lapsed'].includes(club.status)],
  off: ['Closed or left alone', isOff],
  all: ['All', () => true],
};

let data = { clubs: [], today: '' };
let view = 'approach';
let detail = null;
// What was typed and not saved, by club: looking at another club must not lose it.
const typed = new Map();

const chosen = () => data.clubs.find((club) => `#${club.id}` === location.hash) ?? null;
const countryName = (code) => new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
const languageName = (code) => new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
const townOf = (club) => [club.town, club.country && countryName(club.country)].filter(Boolean).join(', ');
const plain = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

let quietly;
/** One line at the bottom: gone after a while when all went well, there until the next step when not. */
function say(message, wrong = false) {
  clearTimeout(quietly);
  $('said').textContent = message;
  $('said').classList.toggle('wrong', wrong);
  if (!wrong) quietly = setTimeout(say, 8000, '');
}

async function ask(path, body) {
  const response = await fetch(path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {
    throw new Error('The page can\'t reach the ledger. Is "npm run outreach -- page" still running?');
  });
  const answer = await response.json();
  if (!response.ok) throw Object.assign(new Error(answer.error), answer);
  return answer;
}

/* The list */

const leadOf = (club) => {
  const near = Number($('near').value);
  return near ? club.leads.find((lead) => lead.id === near) : club.leads[0];
};

function options(select, first, entries) {
  const { value } = select;
  select.replaceChildren(el('option', { value: '' }, first), ...entries.map(([key, words]) => el('option', { value: key }, words)));
  select.value = entries.some(([key]) => String(key) === value) ? value : '';
}

function showFilters() {
  const near = new Map();
  for (const club of data.clubs) for (const { id, name } of club.leads) near.set(id, [name, (near.get(id)?.[1] ?? 0) + 1]);
  options($('near'), 'Anywhere', [...near].sort(([, a], [, b]) => b[1] - a[1]).map(([id, [name, count]]) => [id, `${name} (${count})`]));
  const countries = Map.groupBy(data.clubs.filter((club) => club.country), (club) => club.country);
  options($('country'), 'All', [...countries].sort(([, a], [, b]) => b.length - a.length).map(([code, clubs]) => [code, `${countryName(code)} (${clubs.length})`]));
}

function showList() {
  const words = plain($('query').value).split(/\s+/).filter(Boolean);
  const near = $('near').value;
  const country = $('country').value;
  const found = data.clubs.filter((club) => {
    const text = plain([club.name, club.club_number, townOf(club), club.notes].join(' '));
    return words.every((word) => text.includes(word)) && (!country || club.country === country) && (!near || leadOf(club)) && (!$('unchecked').checked || !club.verified_on);
  });
  $('views').replaceChildren(
    ...Object.entries(VIEWS).map(([key, [name, holds]]) => {
      const count = found.filter(holds).length;
      return el('button', { type: 'button', class: key === 'due' && count && 'due', 'aria-pressed': String(key === view), onclick: () => { view = key; showList(); } }, name, el('b', {}, String(count)));
    })
  );

  const best = (club) => leadOf(club)?.score ?? -1;
  const rows = found.filter(VIEWS[view][1]).sort(
    (a, b) => (view === 'due' && a.follow_up_on.localeCompare(b.follow_up_on)) || best(b) - best(a) || a.name.localeCompare(b.name)
  );
  $('clubs').replaceChildren(...rows.map(clubRow));
  $('none').hidden = rows.length > 0;
  $('none').textContent = data.clubs.length ? 'No club here with these filters.' : 'The ledger is empty. Add a club, or import a list with the command.';
}

function clubRow(club) {
  const lead = leadOf(club);
  const [standing, tone] = club.closed_on ? ['Closed', 'off'] : STANDING[club.status];
  return el(
    'tr',
    { 'aria-current': club === chosen() && 'true', onclick: (event) => { if (!event.target.closest('a')) location.hash = `#${club.id}`; } },
    el('td', {}, el('a', { href: `#${club.id}` }, club.name), club.club_number && el('small', {}, `#${club.club_number}`)),
    el('td', { class: 'town' }, townOf(club)),
    el('td', { class: 'lead' }, lead && [lead.name, el('small', {}, lead.why.slice(0, 2).join(', '))]),
    el('td', { class: 'meets' }, club.meeting, club.format !== 'unknown' && el('small', {}, FORMATS[club.format])),
    el('td', {}, el('span', { class: `pill ${tone}` }, standing), club.follow_up_on && !isOff(club) && el('small', {}, `Follow up ${club.follow_up_on}`))
  );
}

/* One club */

const field = (name, label, control, props = {}) => el('label', props, label, control(name));
const input = (value, props = {}) => (name) => el('input', { name, value: value ?? '', autocomplete: 'off', ...props });
const area = (value, props = {}) => (name) => el('textarea', { name, ...props }, value ?? '');
const choice = (value, words, props = {}) => (name) =>
  el('select', { name, ...props }, Object.entries(words).map(([key, label]) => el('option', { value: key, selected: key === value }, label)));

/** A form that keeps what was typed until it is saved. `send` gets its values. */
function form(club, name, send, ...children) {
  const kept = typed.get(club.id) ?? {};
  const node = el('form', {
    id: name,
    oninput: ({ target }) => typed.set(club.id, { ...typed.get(club.id), [target.id]: target.value }),
    onsubmit: (event) => {
      event.preventDefault();
      send(Object.fromEntries(new FormData(node)));
    },
  }, ...children);
  for (const control of node.elements) {
    if (!control.name) continue;
    control.id = `${name}-${control.name}`;
    if (control.id in kept) control.value = kept[control.id];
  }
  if (Object.keys(kept).some((id) => id.startsWith(`${name}-`))) node.append(el('p', { class: 'quiet wide' }, 'What you typed here is not saved yet.'));
  return node;
}

/** Do something to a club, then show it as it now is. */
async function act(club, action, body, done, formName) {
  try {
    const { paused } = await ask(`/api/clubs/${club.id}/${action}`, body);
    if (formName) typed.set(club.id, Object.fromEntries(Object.entries(typed.get(club.id) ?? {}).filter(([id]) => !id.startsWith(`${formName}-`))));
    await refresh();
    say(paused ? `${done} All cold messages are now paused: ${paused}.` : done);
  } catch (error) {
    await failed(error);
  }
}

/** Say what went wrong. When the club was merged away meanwhile, show the one it is part of now. */
async function failed(error) {
  if (error.merged) {
    history.replaceState(null, '', `#${error.merged}`);
    await refresh().catch(() => {});
  }
  say(error.message, true);
}

const change = (club, fields, done, formName) => act(club, 'change', { fields }, done, formName);

function leaveAloneFor(club, why) {
  const also = detail.sharing.length ? `\n\nThese clubs share an address with it and are left alone too: ${detail.sharing.join(', ')}.` : '';
  return confirm(`${why}\n\nNobody will write to ${club.name} again, and this page can't undo that.${also}`);
}

function reach(club) {
  const lead = leadOf(club) ?? club.leads[0];
  const routes = lead?.routes ?? (club.meeting ? ['visit as a guest'] : []);
  const others = club.leads.filter((other) => other !== lead).slice(0, 4).map((other) => other.name);
  return el(
    'section', {},
    el('h3', {}, 'How to reach it'),
    lead ? el('p', {}, `Near ${lead.name}: ${lead.why.join(', ')}.`) : el('p', { class: 'quiet' }, 'No club that uses the timer is known to be near it.'),
    others.length > 0 && el('p', { class: 'quiet' }, `Also near ${others.join(', ')}.`),
    el('p', {}, routes.length ? `Try: ${routes.join(', then ')}.` : 'No open way in yet: find out when it meets.'),
    lead?.unsure.length > 0 && el('ul', { class: 'quiet' }, lead.unsure.map((item) => el('li', {}, item)))
  );
}

function eventForm(club) {
  const emails = Object.fromEntries(detail.contacts.filter((contact) => contact.kind !== 'form').map(({ address }) => [address, address]));
  const node = form(club, 'event', (event) => {
    if (ENDS_IT.has(event.what) && !leaveAloneFor(club, `${EVENTS[event.what]}.`)) return;
    act(club, 'event', event, 'Recorded.', 'event');
  },
  field('what', 'What', choice('visit', EVENTS)),
  field('on', 'Day', input(data.today, { type: 'date', max: data.today, required: true })),
  field('address', 'Which address', choice('', { '': 'Choose', ...emails }), { class: 'wide' }),
  field('note', 'In a few words', area(''), { class: 'wide' }),
  el('button', { class: 'main' }, 'Record'));
  // Only an email that came back is about one address.
  const { what, address } = node.elements;
  const showAddress = () => {
    address.required = what.value === 'bounced';
    address.parentElement.hidden = !address.required;
  };
  what.addEventListener('change', showAddress);
  showAddress();
  return node;
}

function clubPanel(club) {
  const [standing, tone] = club.closed_on ? [`Closed ${club.closed_on}`, 'off'] : STANDING[club.status];
  const where = [townOf(club), club.district && `District ${club.district}${club.area ? `, area ${club.division ?? ''}${club.area}` : ''}`, club.club_number && `#${club.club_number}`];
  const meets = [club.meeting, club.format !== 'unknown' && FORMATS[club.format], club.languages && `in ${club.languages.split(',').map(languageName).join(' and ')}`].filter(Boolean).join(', ');

  return [
    el(
      'div', { class: 'head' },
      el('div', {},
        el('h2', { id: 'club-name', tabindex: -1 }, club.name),
        el('p', {}, el('span', { class: `pill ${tone}` }, standing)),
        el('p', { class: 'quiet' }, where.filter(Boolean).join(' · ')),
        meets && el('p', {}, meets),
        club.website && el('p', {}, webLink(club.website))),
      el('button', { type: 'button', id: 'back', onclick: () => { location.hash = ''; } }, 'Back to the list')
    ),
    detail.problems.length > 0 && el('p', { class: 'warn' }, `Not a club to write to cold: ${detail.problems.join('; ')}.`),
    el('div', { class: 'row' },
      el('button', { type: 'button', id: 'looked', onclick: () => change(club, { verified_on: data.today }, `${club.name}: looked at today.`) }, 'I looked at it today'),
      club.closed_on
        ? el('button', { type: 'button', id: 'closed', onclick: () => change(club, { closed_on: null }, `${club.name} is open again.`) }, 'It meets again')
        : el('button', { type: 'button', id: 'closed', onclick: () => change(club, { closed_on: data.today }, `${club.name} is marked closed.`) }, 'It has closed')),
    el('p', { class: 'quiet' }, club.verified_on ? `Last looked at on ${club.verified_on}.` : 'Nobody has checked yet that it still meets. Open its site first.'),
    !isOff(club) && reach(club),

    form(club, 'plan', (fields) => change(club, fields, 'Saved.', 'plan'),
      field('follow_up_on', 'Follow up on', input(club.follow_up_on, { type: 'date' })),
      field('notes', 'Notes', area(club.notes), { class: 'wide' }),
      el('button', {}, 'Save')),

    el('section', {},
      el('h3', {}, 'What happened'),
      eventForm(club),
      detail.history.length > 0 && el('ul', {}, detail.history.toReversed().map(({ at, what }) => el('li', {}, `${at.slice(0, 10)}  ${what}`)))),

    el('section', {},
      el('h3', {}, 'Addresses'),
      detail.contacts.length ? el('ul', {}, detail.contacts.map(contactItem)) : el('p', { class: 'quiet' }, 'None.')),
    el('details', { id: 'more-contact' },
      el('summary', {}, 'Add an address'),
      form(club, 'contact', (contact) => act(club, 'contact', contact, 'Address added. It can\'t be written to until it is cleared.', 'contact'),
        field('kind', 'Whose', choice('club_inbox', CONTACTS)),
        field('address', 'Address', input('', { required: true })),
        field('source', 'Where it comes from: the page, or who gave it', input('', { required: true }), { class: 'wide' }),
        field('name', 'Name, if they gave it', input('')),
        field('role', 'Role', input('')),
        el('button', {}, 'Add'))),

    el('details', { id: 'more-facts' },
      el('summary', {}, 'Change its details'),
      form(club, 'facts', (fields) => {
        const changed = Object.entries(fields).filter(([name, value]) => value !== String(club[name] ?? ''));
        return changed.length ? change(club, Object.fromEntries(changed), 'Saved.', 'facts') : say('Nothing changed.');
      },
      field('name', 'Name', input(club.name, { required: true }), { class: 'wide' }),
      field('city', 'Town', input(club.city)),
      field('region', 'State or province', input(club.region)),
      field('country', 'Country', input(club.country)),
      field('club_number', 'Club number', input(club.club_number, { inputmode: 'numeric' })),
      field('district', 'District', input(club.district)),
      field('division', 'Division', input(club.division)),
      field('area', 'Area', input(club.area)),
      field('languages', 'Languages', input(club.languages)),
      field('meeting', 'Meets', input(club.meeting, { placeholder: 'Tue 19:00' })),
      field('format', 'Format', choice(club.format, FORMATS)),
      field('club_type', 'Kind of club', choice(club.club_type, TYPES)),
      field('usage', 'The timer', choice(club.usage, USAGE)),
      field('website', 'Website', input(club.website, { type: 'url' }), { class: 'wide' }),
      el('button', {}, 'Save'))),

    el('details', { id: 'more-evidence' },
      el('summary', {}, 'How we know it'),
      detail.formerly.length > 0 && el('p', { class: 'quiet' }, `Merged into this one: ${detail.formerly.join(', ')}.`),
      detail.evidence.length ? el('ul', {}, detail.evidence.map((item) => el('li', {}, `${item.observed_on}  ${item.note || item.kind.replace('_', ' ')} `, item.source_url && webLink(item.source_url, 'Open')))) : el('p', {}, 'Nothing recorded.'),
      el('p', { class: 'quiet' }, 'The same club twice? In the terminal: ', el('code', {}, `npm run outreach -- merge ${club.id} --into <the id to keep>`))),

    club.status !== 'do_not_contact' && el('details', { id: 'more-stop' },
      el('summary', {}, 'Leave this club alone'),
      form(club, 'stop', (stop) => leaveAloneFor(club, 'Leave this club alone for good?') && act(club, 'stop', stop, `${club.name} will be left alone.`, 'stop'),
        field('note', 'Why', input('', { required: true }), { class: 'wide' }),
        el('button', { class: 'stop' }, 'Never contact it again'))),
  ];
}

const contactItem = (contact) =>
  el('li', {},
    webLink(contact.kind === 'form' ? contact.address : '', contact.address),
    el('br'), el('small', {}, [CONTACTS[contact.kind], contact.name, contact.role].filter(Boolean).join(', '), '. Source: ', webLink(contact.source)),
    el('br'), el('small', { class: 'quiet' }, contact.problems.length ? `Not cleared: ${contact.problems.join('; ')}.` : `Cleared: ${contact.basis_note} (${contact.basis_on}).`),
    contact.problems.length > 0 && contact.basis === 'unknown' && [el('br'), el('small', { class: 'quiet' }, 'To clear it: ', el('code', {}, `npm run outreach -- basis ${contact.id}`), ', see docs/OUTREACH.md')]);

async function showClub() {
  const club = chosen();
  const panel = $('club');
  const before = panel.dataset.id;
  if (club) {
    detail = await ask(`/api/clubs/${club.id}`);
    // Another club was chosen while this one was on its way.
    if (chosen() !== club) return;
  }
  const same = club && before === String(club.id);
  const [focused, scrolled] = [document.activeElement?.id, panel.scrollTop];
  const open = [...panel.querySelectorAll('details[open]')].map((node) => node.id);
  panel.hidden = !club;
  panel.dataset.id = club?.id ?? '';
  panel.replaceChildren(...(club ? clubPanel(club).filter(Boolean) : []));
  if (same) {
    for (const id of open) if ($(id)) $(id).open = true;
    if (focused) $(focused)?.focus({ preventScroll: true });
  } else if (club) $('club-name').focus();
  else if (before) document.querySelector(`#clubs a[href="#${before}"]`)?.focus();
  panel.scrollTop = same ? scrolled : 0;
}

/* Adding a club */

function showAdding() {
  const dialog = $('adding');
  const twin = el('div', { hidden: true });
  const send = async (fields, isAnother) => {
    try {
      const { id } = await ask('/api/clubs', { fields, isAnother });
      dialog.close();
      await refresh();
      location.hash = `#${id}`;
      say(`${fields.name} added.`);
    } catch (error) {
      twin.hidden = false;
      twin.replaceChildren(el('p', { class: 'warn', role: 'alert' }, error.message));
      if (error.twin) {
        twin.append(el('p', { class: 'row' },
          el('button', { type: 'button', onclick: () => { dialog.close(); location.hash = `#${error.twin}`; } }, 'Open that one'),
          el('button', { type: 'button', onclick: () => send(fields, true) }, 'It is another club, add it')));
      }
    }
  };
  const node = el('form', {
    onsubmit: (event) => {
      event.preventDefault();
      twin.hidden = true;
      send(Object.fromEntries([...new FormData(node)].filter(([, value]) => value)));
    },
  },
  field('name', 'Name', input('', { required: true }), { class: 'wide' }),
  field('city', 'Town', input('')),
  field('country', 'Country', input('')),
  field('club_number', 'Club number', input('', { inputmode: 'numeric' })),
  field('meeting', 'Meets', input('', { placeholder: 'Tue 19:00' })),
  field('website', 'Website', input('', { type: 'url', placeholder: 'https://' }), { class: 'wide' }),
  field('notes', 'Notes', area(''), { class: 'wide' }),
  el('div', { class: 'row wide' }, el('button', { class: 'main' }, 'Add'), el('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')));
  dialog.replaceChildren(el('h2', { id: 'adding-title' }, 'Add a club'), node, twin);
  dialog.showModal();
}

/* The page */

async function refresh() {
  data = await ask('/api/clubs');
  $('state').textContent = `${data.clubs.length} clubs, kept on this computer only.${data.paused ? ` Cold messages are paused: ${data.paused}.` : ''}`;
  showFilters();
  showList();
  await showClub();
}

for (const id of ['query', 'near', 'country', 'unchecked']) $(id).addEventListener('input', showList);
$('add').addEventListener('click', showAdding);
addEventListener('hashchange', () => {
  if ($('said').classList.contains('wrong')) say('');
  showList();
  showClub().catch(failed);
});
refresh().catch(failed);
