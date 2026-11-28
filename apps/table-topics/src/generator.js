// Browser behaviour for the generator card and the Today page. The build
// inlines ./lib/rng.js, ./lib/picker.js, ./lib/links.js and ./lib/themeMatch.js
// above this code (imports are stripped), so this file must only use their
// exported names.
import { drawSet, flattenQuestions, todaySet, utcDateString } from './lib/picker.js';
import { timerDeepLink, shareLink } from './lib/links.js';
import {
  SHORTLIST_SIZE,
  THEME_MIN_LENGTH,
  buildThemeQueue,
  cleanThemeInput,
  moreThemeMatches,
  replaceThemeQuestion,
  themeMatchCount,
} from './lib/themeMatch.js';

const TIMER_APP_URL = '__TIMER_APP_URL__';
// The path the site is served under ('' at a host root, '/tabletopics' on
// www.toastmusters.com). Set by the build, like TIMER_APP_URL.
const BASE_PATH = '__BASE_PATH__';
const SEEN_KEY = 'tt_seen_v1';
const SEEN_MAX = 2000;
const LIST_VISIBLE = 40;

// Questions this browser has already been shown, so the draw cycles through
// unseen ones first. Storage can be unavailable (private mode, blocked); the
// feature simply degrades to plain random.
function loadSeen() {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}
function saveSeen(seen) {
  try {
    const arr = [...seen];
    localStorage.setItem(SEEN_KEY, JSON.stringify(arr.slice(Math.max(0, arr.length - SEEN_MAX))));
  } catch {
    /* ignore */
  }
}

function track(name, props) {
  if (typeof window.ttTrack === 'function') window.ttTrack(name, props);
}

let bankPromise = null;
function loadBank() {
  if (!bankPromise) {
    bankPromise = fetch(`${BASE_PATH}/questions.json`, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`questions.json ${r.status}`))))
      .catch((err) => {
        console.warn('Table Topics: could not load questions', err);
        return null;
      });
  }
  return bankPromise;
}

// Theme tags (question id -> tags) for the offline quick match. Fetched on the
// first theme search only; without them the quick match uses question text.
let tagsPromise = null;
function loadTags() {
  if (!tagsPromise) {
    tagsPromise = fetch(`${BASE_PATH}/tags.json`, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`tags.json ${r.status}`))))
      .catch((err) => {
        console.warn('Table Topics: could not load theme tags', err);
        tagsPromise = null; // try again on the next search
        return {};
      });
  }
  return tagsPromise;
}

function randomSeed() {
  const buf = new Uint32Array(1);
  (window.crypto || window.msCrypto).getRandomValues(buf);
  return buf[0];
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const SET_SIZE = 3;

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Mirrors setItem() in src/templates/widget.mjs.
function renderItem(q, index) {
  return `<li class="tt-set-item" data-tt-item data-tt-id="${escapeHtml(q.id)}">
    <span class="tt-set-num" aria-hidden="true">${index + 1}</span>
    <div class="tt-set-body">
      <p class="tt-question" data-tt-text>${escapeHtml(q.text)}</p>
      <p class="tt-set-meta">
        <a href="${BASE_PATH}/topics/${escapeHtml(q.category)}/" data-tt-category-link>${escapeHtml(q.categoryName)}</a>
        <span aria-hidden="true">·</span>
        <a class="tt-set-time" data-tt-time href="${escapeHtml(timerDeepLink(q.text, TIMER_APP_URL))}" rel="nofollow noopener">Time this (1–2 min)</a>
      </p>
    </div>
  </li>`;
}

// One shortlist entry in theme mode: the reason it matched, and Pick / Replace.
function renderThemeItem(q, index, picked) {
  const isPicked = picked.has(q.id);
  return `<li class="tt-set-item tt-theme-item${isPicked ? ' is-picked' : ''}" data-tt-item data-tt-id="${escapeHtml(q.id)}" data-tt-source="${escapeHtml(q.source)}">
    <span class="tt-set-num" aria-hidden="true">${index + 1}</span>
    <div class="tt-set-body">
      <p class="tt-question" data-tt-text>${escapeHtml(q.text)}</p>
      <p class="tt-set-meta">
        <span class="tt-why tt-why-${escapeHtml(q.source)}" data-tt-why>${escapeHtml(q.why || 'General pick')}</span>
        <span aria-hidden="true">·</span>
        <a href="${BASE_PATH}/topics/${escapeHtml(q.category)}/" data-tt-category-link>${escapeHtml(q.categoryName)}</a>
        <span aria-hidden="true">·</span>
        <a class="tt-set-time" data-tt-time href="${escapeHtml(timerDeepLink(q.text, TIMER_APP_URL))}" rel="nofollow noopener">Time this</a>
      </p>
    </div>
    <div class="tt-theme-actions">
      <button type="button" class="tt-mini${isPicked ? ' is-on' : ''}" data-tt-pick aria-pressed="${isPicked ? 'true' : 'false'}">${isPicked ? 'Picked ✓' : 'Pick'}</button>
      <button type="button" class="tt-mini" data-tt-replace aria-label="Replace question ${index + 1}">Replace</button>
    </div>
  </li>`;
}

const MATCH_TIMEOUT_MS = 30000;

// Ask the Worker to rank the bank. Never throws: every failure comes back as
// { picks: [], status } and the caller falls back to the offline quick match.
async function fetchThemePicks(theme) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), MATCH_TIMEOUT_MS) : null;
  try {
    const res = await fetch(`${BASE_PATH}/api/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) return { picks: [], status: String(res.status) };
    const body = await res.json();
    const picks = Array.isArray(body.picks) ? body.picks.filter((p) => p && typeof p.id === 'string') : [];
    return { picks, status: body.cached ? 'cached' : 'ok', model: body.model || null };
  } catch (err) {
    return { picks: [], status: err && err.name === 'AbortError' ? 'timeout' : 'error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function initGenerator(root) {
  const setEl = root.querySelector('[data-tt-set]');
  const statusEl = root.querySelector('[data-tt-status]');
  const kickerEl = root.querySelector('[data-tt-kicker]');
  const newBtn = root.querySelector('[data-tt-new]');
  const chips = Array.from(root.querySelectorAll('[data-tt-chip]'));
  const themeFormEl = root.querySelector('[data-tt-theme-form]');
  const themeInput = root.querySelector('[data-tt-theme-input]');
  const themeSubmit = root.querySelector('[data-tt-theme-submit]');
  const themeClear = root.querySelector('[data-tt-theme-clear]');
  const themeNote = root.querySelector('[data-tt-theme-note]');
  const kickerText = kickerEl ? kickerEl.textContent : '';
  const newText = newBtn.textContent;
  const fixedCategory = root.dataset.ttCategory || '';
  let category = fixedCategory;
  // What is on screen. Before the bank loads we only know ids and texts from the HTML.
  let current = Array.from(root.querySelectorAll('[data-tt-item]')).map((li) => ({
    id: li.dataset.ttId,
    text: li.querySelector('[data-tt-text]').textContent.trim(),
  }));
  let pool = [];
  let all = [];
  let statusTimer = null;
  const seen = loadSeen();
  for (const q of current) seen.add(q.id);
  saveSeen(seen);

  // Theme mode: the shortlist on screen, the ranked queue it draws from, and
  // what has been picked or already shown.
  const themed = { on: false, theme: '', queue: [], picked: new Set(), used: new Set(), search: 0 };

  function setStatus(msg, sticky) {
    statusEl.textContent = msg;
    clearTimeout(statusTimer);
    if (msg && !sticky) statusTimer = setTimeout(() => (statusEl.textContent = ''), 2600);
  }

  function ids() {
    return current.map((q) => q.id);
  }

  function setUrl(params) {
    const url = new URL(window.location.href);
    for (const [k, v] of Object.entries(params)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    history.replaceState(null, '', url);
  }

  function render(questions, source) {
    current = questions;
    for (const q of questions) seen.add(q.id);
    saveSeen(seen);
    setEl.classList.add('is-changing');
    setEl.innerHTML = questions.map(renderItem).join('');
    setTimeout(() => setEl.classList.remove('is-changing'), 120);
    setUrl({ q: ids().join(','), theme: '' });
    track('tt_set_shown', { question_ids: ids(), category: category || 'all', source, count: questions.length });
    questions.forEach((q, i) => track('tt_question_shown', { question_id: q.id, category: q.category, source, position: i + 1 }));
  }

  function draw() {
    const { questions, cycled } = drawSet(pool, randomSeed(), SET_SIZE, ids(), seen);
    if (cycled) {
      for (const q of pool) seen.delete(q.id);
      for (const q of questions) seen.add(q.id);
      setStatus('You have seen every question here — starting over');
    }
    return questions;
  }

  function rebuildPool() {
    pool = category ? all.filter((q) => q.category === category) : all;
  }

  // ── Theme of the day ────────────────────────────────────────────────────
  function pickedInOrder() {
    return current.filter((q) => themed.picked.has(q.id));
  }

  function renderTheme() {
    setEl.innerHTML = current.map((q, i) => renderThemeItem(q, i, themed.picked)).join('');
    for (const q of current) themed.used.add(q.id);
    const shareIds = (themed.picked.size ? pickedInOrder() : current).map((q) => q.id);
    setUrl({ theme: themed.theme, q: shareIds.join(',') });
  }

  function showThemeNote(text) {
    if (!themeNote) return;
    themeNote.textContent = text;
    themeNote.hidden = !text;
  }

  function enterThemeUi() {
    themed.on = true;
    if (kickerEl) kickerEl.textContent = `Best matches for “${themed.theme}”`;
    newBtn.textContent = 'More matches';
    if (themeClear) themeClear.hidden = false;
    chips.forEach((c) => {
      c.classList.remove('is-active');
      c.setAttribute('aria-pressed', 'false');
    });
  }

  function exitTheme() {
    if (!themed.on) return;
    themed.on = false;
    themed.theme = '';
    themed.queue = [];
    themed.picked = new Set();
    themed.used = new Set();
    themed.search++;
    if (kickerEl) kickerEl.textContent = kickerText;
    newBtn.textContent = newText;
    if (themeClear) themeClear.hidden = true;
    if (themeInput) themeInput.value = '';
    showThemeNote('');
    chips.forEach((c) => {
      const active = c.dataset.ttChip === category;
      c.classList.toggle('is-active', active);
      c.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  async function searchTheme(raw, via, sharedIds) {
    const theme = cleanThemeInput(raw);
    if (theme.length < THEME_MIN_LENGTH) {
      setStatus(`Type a theme of at least ${THEME_MIN_LENGTH} letters`);
      return;
    }
    const search = ++themed.search;
    const started = Date.now();
    if (themeSubmit) themeSubmit.disabled = true;
    setEl.classList.add('is-changing');
    setStatus(`Finding questions for “${theme}”…`, true);
    const [bank, ai, tags] = await Promise.all([loadBank(), fetchThemePicks(theme), loadTags()]);
    if (search !== themed.search) return; // a newer search or Clear won
    if (themeSubmit) themeSubmit.disabled = false;
    setEl.classList.remove('is-changing');
    if (!bank) {
      setStatus('Questions could not be loaded — try again');
      return;
    }
    if (!all.length) {
      all = flattenQuestions(bank.categories);
      rebuildPool();
    }
    category = '';
    root.dataset.ttCategory = '';
    rebuildPool();

    themed.theme = theme;
    themed.queue = buildThemeQueue(all, theme, ai.picks, randomSeed(), tags);
    themed.picked = new Set();
    themed.used = new Set();
    const byId = new Map(themed.queue.map((q) => [q.id, q]));
    const lead = (sharedIds || []).map((id) => byId.get(id)).filter(Boolean);
    const leadIds = new Set(lead.map((q) => q.id));
    current = [...lead, ...themed.queue.filter((q) => !leadIds.has(q.id))].slice(0, SHORTLIST_SIZE);
    enterThemeUi();
    renderTheme();

    const matched = themeMatchCount(themed.queue);
    const aiCount = themed.queue.filter((q) => q.source === 'ai').length;
    if (!matched) showThemeNote(`No close matches for “${theme}”. Here are versatile questions you can tie to the theme.`);
    else if (matched < SHORTLIST_SIZE) showThemeNote(`Only ${matched} question${matched === 1 ? '' : 's'} match “${theme}” closely; the rest are general picks.`);
    else if (!aiCount) showThemeNote('Quick match: smart matching is not available right now.');
    else showThemeNote('');
    setStatus('');
    themeInput && (themeInput.value = theme);
    track('tt_theme_searched', {
      theme: theme.toLowerCase(),
      via,
      ai_status: ai.status,
      ai_model: ai.model || null,
      ai_count: aiCount,
      tag_count: themed.queue.filter((q) => q.source === 'tag').length,
      matched,
      fallback: matched === 0,
      ms: Date.now() - started,
    });
    current.forEach((q, i) => track('tt_question_shown', { question_id: q.id, category: q.category, source: `theme_${q.source}`, position: i + 1 }));
  }

  if (themeFormEl) {
    themeFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      searchTheme(themeInput ? themeInput.value : '', 'typed');
    });
  }
  if (themeClear) {
    themeClear.addEventListener('click', () => {
      exitTheme();
      track('tt_theme_cleared', {});
      if (pool.length) render(draw(), 'random');
      else setUrl({ theme: '', q: '' });
      if (themeInput) themeInput.focus();
    });
  }

  newBtn.addEventListener('click', () => {
    if (themed.on) {
      const { shown, cycled } = moreThemeMatches(themed.queue, current, themed.picked, themed.used);
      current = shown;
      setEl.classList.add('is-changing');
      renderTheme();
      setTimeout(() => setEl.classList.remove('is-changing'), 120);
      if (cycled) setStatus('That was every match — starting over');
      track('tt_theme_more', { theme: themed.theme, picked: themed.picked.size });
      return;
    }
    if (!pool.length) return setStatus('Questions are still loading…');
    render(draw(), 'random');
  });

  root.querySelector('[data-tt-copy]').addEventListener('click', async () => {
    const list = themed.on && themed.picked.size ? pickedInOrder() : current;
    const text = list.map((q, i) => `${i + 1}. ${q.text}`).join('\n');
    const ok = await copyText(text);
    setStatus(ok ? `${list.length} question${list.length === 1 ? '' : 's'} copied` : 'Copy failed — select the text instead');
    track('tt_question_copied', { question_ids: list.map((q) => q.id), ok, theme: themed.on ? themed.theme : null });
  });

  root.querySelector('[data-tt-share]').addEventListener('click', async () => {
    const list = themed.on && themed.picked.size ? pickedInOrder() : current;
    let link = shareLink(window.location.origin, window.location.pathname, list.map((q) => q.id).join(','));
    if (themed.on) link += `&theme=${encodeURIComponent(themed.theme)}`;
    const ok = await copyText(link);
    setStatus(ok ? 'Link copied' : link);
    track('tt_share_copied', { question_ids: list.map((q) => q.id), ok, theme: themed.on ? themed.theme : null });
  });

  root.querySelector('[data-tt-print]').addEventListener('click', () => {
    track('tt_print_clicked', { page: window.location.pathname });
    window.print();
  });

  setEl.addEventListener('click', (e) => {
    const li = e.target.closest('[data-tt-item]');
    if (!li) return;
    if (e.target.closest('[data-tt-time]')) {
      track('tt_timer_deeplink_clicked', { question_id: li.dataset.ttId || null, category: category || 'all', source: themed.on ? 'theme' : 'set' });
      return;
    }
    if (!themed.on) return;
    const index = current.findIndex((q) => q.id === li.dataset.ttId);
    if (index < 0) return;
    const q = current[index];
    if (e.target.closest('[data-tt-pick]')) {
      if (themed.picked.has(q.id)) themed.picked.delete(q.id);
      else themed.picked.add(q.id);
      renderTheme();
      const n = themed.picked.size;
      setStatus(n ? `${n} picked — Copy all and Copy link use your picks` : 'Nothing picked');
      track('tt_theme_question_picked', { question_id: q.id, position: index + 1, source: q.source, picked: themed.picked.has(q.id), theme: themed.theme });
      const again = setEl.querySelector(`[data-tt-id="${CSS.escape(q.id)}"] [data-tt-pick]`);
      if (again) again.focus();
    } else if (e.target.closest('[data-tt-replace]')) {
      themed.picked.delete(q.id);
      current = replaceThemeQuestion(themed.queue, current, index, themed.used);
      renderTheme();
      track('tt_theme_question_replaced', { question_id: q.id, position: index + 1, source: q.source, theme: themed.theme });
      const again = setEl.querySelectorAll('[data-tt-replace]')[index];
      if (again) again.focus();
    }
  });

  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      exitTheme();
      category = chip.dataset.ttChip;
      chips.forEach((c) => {
        const active = c === chip;
        c.classList.toggle('is-active', active);
        c.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      root.dataset.ttCategory = category;
      rebuildPool();
      track('tt_category_selected', { category: category || 'all' });
      if (pool.length) render(draw(), 'random');
    });
  });

  const params = new URLSearchParams(window.location.search);
  const linkedTheme = themeFormEl ? cleanThemeInput(params.get('theme') || '') : '';
  const linkedIds = (params.get('q') || '').split(',').map((id) => id.trim()).filter(Boolean);
  if (linkedTheme) {
    if (themeInput) themeInput.value = linkedTheme;
    searchTheme(linkedTheme, 'link', linkedIds);
  }

  loadBank().then((bank) => {
    if (!bank) return;
    if (!all.length) all = flattenQuestions(bank.categories);
    rebuildPool();
    if (linkedTheme) return; // searchTheme owns the list
    const byId = new Map(all.map((q) => [q.id, q]));
    const shared = linkedIds.map((id) => byId.get(id)).filter((q) => q && (!fixedCategory || q.category === fixedCategory));
    const sharedIds = shared.map((q) => q.id).join(',');
    if (shared.length && sharedIds !== ids().join(',')) {
      render(shared, 'share');
    } else {
      current = current.map((q) => byId.get(q.id) || q);
      track('tt_set_shown', { question_ids: ids(), category: category || 'all', source: shared.length ? 'share' : 'initial', count: current.length });
    }
  });
}

function initToday(root) {
  const builtFor = root.dataset.builtFor;
  const today = utcDateString();
  root.querySelectorAll('[data-tt-print]').forEach((b) => b.addEventListener('click', () => window.print()));
  if (builtFor === today) {
    track('tt_today_viewed', { date: today, swapped: false });
    return;
  }
  loadBank().then((bank) => {
    if (!bank) return;
    const set = todaySet(bank.categories, today, 10);
    const list = root.querySelector('[data-tt-today-list] ol');
    if (!list) return;
    list.textContent = '';
    for (const q of set) {
      const li = document.createElement('li');
      li.id = q.id;
      const text = document.createElement('span');
      text.className = 'tt-list-text';
      text.textContent = q.text;
      const actions = document.createElement('span');
      actions.className = 'tt-list-actions';
      const cat = document.createElement('a');
      cat.className = 'tt-list-cat';
      cat.href = `${BASE_PATH}/topics/${q.category}/`;
      cat.textContent = q.categoryName;
      const time = document.createElement('a');
      time.className = 'tt-list-time';
      time.href = timerDeepLink(q.text, TIMER_APP_URL);
      time.rel = 'nofollow noopener';
      time.textContent = 'Time this';
      actions.append(cat, time);
      li.append(text, actions);
      list.appendChild(li);
    }
    const dateEl = root.querySelector('[data-tt-today-date]');
    if (dateEl) {
      dateEl.textContent = new Date(`${today}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
      dateEl.setAttribute('datetime', today);
    }
    root.dataset.builtFor = today;
    track('tt_today_viewed', { date: today, swapped: true });
  });
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-tt-list-time]');
  if (a) track('tt_timer_deeplink_clicked', { question_id: a.closest('li')?.id || null, source: 'list' });
});

// Long category lists: show the first LIST_VISIBLE, reveal the rest on demand.
// Progressive enhancement — without JavaScript the whole list is visible, and
// crawlers always get the full list in the HTML.
function initCollapsible(list) {
  const items = list.querySelectorAll('li');
  const button = document.querySelector(`[data-tt-show-all="${list.id}"]`);
  if (items.length <= LIST_VISIBLE || !button) return;
  const targetId = (window.location.hash || '').slice(1) || new URLSearchParams(window.location.search).get('q');
  const targetIndex = targetId ? [...items].findIndex((li) => li.id === targetId) : -1;
  if (targetIndex >= LIST_VISIBLE) return; // a shared link points into the hidden part
  list.classList.add('is-collapsed');
  button.hidden = false;
  button.addEventListener('click', () => {
    list.classList.remove('is-collapsed');
    button.hidden = true;
    track('tt_list_expanded', { count: items.length, page: window.location.pathname });
  });
}

document.querySelectorAll('[data-tt-generator]').forEach(initGenerator);
document.querySelectorAll('[data-tt-collapsible]').forEach(initCollapsible);
document.querySelectorAll('[data-tt-today]').forEach(initToday);
