# Table Topics Generator (`apps/table-topics`)

Random Table Topics questions for Toastmasters meetings, served at
**https://www.toastmusters.com/tabletopics/** by the timer Worker itself: the
build writes the whole site under `/tabletopics`, and `npm run build` copies it
into the timer's `dist/`, so one Worker and one deploy serve both products
(`worker/tabletopics.js` adds its 404 page, CSP and cache headers). First sibling of the timer in the Toastmusters
suite: one path per tool on `www.toastmusters.com`, cross-linked through
`TOOLS` in `packages/shared/appLinks.js`. The old host,
`www.tabletopics.toastmusters.com`, 301s every URL to the same page under
`/tabletopics` (see [TOASTMUSTERS_PATHS.md](TOASTMUSTERS_PATHS.md)).

## How it works

- **Content is data.** `content/questions.json` is the whole bank: 20 fixed
  categories (`content/CATEGORIES.md`), each with `{ id, text, added }`
  questions. `scripts/validate-questions.mjs` enforces the rules in
  `content/GENERATION_PROMPT.md` (shape, ids, length, `?`, exact and fuzzy
  duplicates across the bank, 15–80 per category). The build refuses an
  invalid bank. Append-only: ids are never reused, so shared `?q=` links keep
  resolving. The 80 ceiling (~1,600 total) stops growth after ~19 weekly runs;
  after that the routine skips full categories and the next step is retiring
  low-engagement questions using the per-id analytics events.
- **Sets of three.** The widget shows a set of three questions (a Table Topics
  round), on the home page for "All" and for each category. "New set" redraws
  all three; each question has its own "Time this" link; "Copy all" copies the
  numbered set; "Copy link" shares `?q=id1,id2,id3` (a single id still works).
  `SET_SIZE` lives in `src/templates/widget.mjs` and `src/generator.js`.
- **Theme of the day (#166).** The home page has a "Theme of the day" box. The
  page POSTs `{ theme }` to `/tabletopics/api/match` (`worker/tabletopics-match.js`),
  which sends the whole bank as numbered lines plus the theme to a **free**
  OpenRouter model and answers up to 15 question ids, best first, each with a
  short reason. The page shows a shortlist of 8 with the reason under each
  question (tag matches say `about “…”`, text matches `mentions “…”`, fallbacks
  `General pick`);
  **Pick** marks questions for Copy all / Copy link, **Replace** swaps one, and
  **More matches** refreshes everything not picked. The list draws from one queue,
  `buildThemeQueue()` in `src/lib/themeMatch.js`: the model's picks, then an
  offline quick match, then general questions (the matches' category first,
  then contest-style, icebreakers, storytelling, then everything). So the list
  is never empty, and when the Worker answers anything but 200 (no key, quota
  spent, timeout, bad answer) the page still works, with a note saying it used
  the quick match. Nobody has to do anything extra when that happens.
  - **Quick match (no network).** BM25 over each question's theme tags (weighted
    1.3×) and text, with stems, a small synonym list, a bonus for a tag that is
    exactly the typed theme, and at most 3 questions per category before the
    others get a turn. Tags live in `content/tags.json` (question id → 5–8
    lowercase tags; rules in `content/GENERATION_PROMPT.md`, "Theme tags") and
    are published as `/tags.json`, which the page fetches on the first search
    only (about 22 KB gzipped at 919 questions, 28 KB at 1,159). Abstract themes are where tags matter: on the
    919-question bank, text alone finds 4 of 8 for "gratitude" and none for
    "second chances"; with tags, 8 and 6. Multi-word themes stay weak ("risk
    taking", "new year resolutions" get 1–2 matches, then general picks).
    Untagged questions still match on their text; the validator lists them as a
    warning, and fails only on malformed tags. `tags.json` may hold ids that are
    not in this branch's bank (questions already on master); the build drops
    them.
  Clearing the theme or clicking a category chip goes back to random sets.
  `?theme=` in the URL runs the search on load (shared links carry it).
  - **Models and limits.** Free models only: `DEFAULT_MODELS` in the Worker
    (Ernie 5.5 Flash, Particle-1, Nemotron 3 Ultra, picked from live runs on
    2026-11-28), overridable with a `TT_MATCH_MODELS` var (comma-separated
    `:free` ids or the `openrouter/free` router, at most 3). OpenRouter tries
    them in order when one is busy (its shared free pools fill up). The
    request switches reasoning off: a free model that reasons spends the whole
    token budget thinking and answers nothing. A model OpenRouter has retired
    fails the whole request ("not a valid model ID") instead of falling
    through, so the Worker drops it, logs "update TT_MATCH_MODELS", and asks
    again with the rest. OpenRouter allows 20 free requests a minute and 1,000 a
    day once the account has bought at least 10 credits (50 a day below that);
    `GET https://openrouter.ai/api/v1/key` shows it as
    `free_model_daily_requests`. The Worker caches each theme's answer for a
    week (Cache API, keyed by theme, bank size, models and prompt version) and
    limits each IP to 6 uncached searches a minute (`TT_MATCH_LIMITER`). One
    search sends about 15–17k input tokens at 919 questions and takes about
    2 s; it costs nothing on a free model.
  - **Setup.** Secret `OPENROUTER_API_KEY` (`wrangler secret put OPENROUTER_API_KEY`,
    plus `--env dev`; `.dev.vars` locally). Without it the endpoint answers 503 and
    the page uses the quick match. Free models' providers may log prompts; the
    prompt holds only the public bank and the typed theme. The OpenRouter
    account's privacy settings must allow free endpoints, or every request fails
    with "no endpoints found matching your data policy".
- **Draw order.** The browser keeps a per-device list of shown ids in
  `localStorage` (`tt_seen_v1`) and draws unseen questions first; when a pool is
  exhausted it says so and starts a new cycle. Category pages show the first 40
  questions and a "Show all" button (full list always in the HTML; a shared
  link into the hidden part expands it).
- **Static first, no framework.** `scripts/build.mjs` renders every page from
  the bank with the shared `packages/ui/content-pages.css` look, inlines
  `src/lib/{rng,picker,links,themeMatch}.js` into one `generator.js` (imports stripped, no
  bundler), substitutes the PostHog key/host and the timer URL, content-hashes
  the four assets, and writes `dist/`. `renderSite()` is pure and unit-tested.
- **Deterministic randomness.** `src/lib/rng.js` (FNV-1a + mulberry32) drives
  both the server-rendered initial question (seeded by page + build date) and
  the browser draw. **Today's set** = `todaySet(bank, 'YYYY-MM-DD', 10)`: the
  page is rendered for the build date and `generator.js` recomputes it for the
  visitor's UTC date, so the page changes daily with zero generation.
- **Worker.** `worker/index.js`: apex→www 301 (https-guarded for `wrangler
  dev`), assets, `/404.html` with a real 404, CSP without `unsafe-inline` for
  scripts, HSTS, `X-Robots-Tag: noindex` on `-dev.` hosts, immutable caching for
  `/assets/*`, one hour for `/questions.json` and `/tags.json`.
- **Zoom pitch.** The home, Today and category pages carry one line,
  `zoomPitch()` in `src/templates/layout.mjs`, pointing Zoom meetings at the
  timer's Zoom app (`www.toastmusters.com/add-to-zoom`), the suite's main
  product.
- **Analytics.** `src/analytics.js` loads posthog-js from the proxy
  `e.simple-tech.app` (same key as the timer, read from the repo-root `.env` or
  `VITE_PUBLIC_POSTHOG_*`). Events: `tt_set_shown {question_ids, category, source, count}`,
  `tt_question_shown {question_id, category, source, position}`, `tt_category_selected`, `tt_question_copied`,
  `tt_share_copied`, `tt_timer_deeplink_clicked`, `tt_print_clicked`,
  `tt_today_viewed {date, swapped}`, `tt_list_expanded`, and for the theme box
  `tt_theme_searched {theme, via, ai_status, ai_model, ai_count, tag_count, matched, fallback, ms}`
  (the typed theme, lowercased, at most 60 characters), `tt_theme_question_picked`,
  `tt_theme_question_replaced`, `tt_theme_more`, `tt_theme_cleared`; theme-mode
  `tt_question_shown` events carry `source: theme_ai | theme_tag | theme_keyword | theme_general`. Clicks on any element
  with `data-cta` send `cta_clicked {cta, location, page}`, the same event as
  the timer site (see [TOASTMUSTERS_PATHS.md](TOASTMUSTERS_PATHS.md#calls-to-action-and-analytics)).

## URL map

Paths are under `/tabletopics` on `www.toastmusters.com` (`/` below is
`www.toastmusters.com/tabletopics/`).

| Path | Page | JSON-LD |
| --- | --- | --- |
| `/` | generator, all categories, FAQ | WebApplication, FAQPage, BreadcrumbList |
| `/topics/` | category index | CollectionPage, BreadcrumbList, ItemList |
| `/topics/<slug>/` | generator scoped to one category + full question list (the indexable pages) | Article, BreadcrumbList, ItemList |
| `/today/` | ten questions for today | WebPage, BreadcrumbList |
| `/questions.json` | the bank | — |
| `/tags.json` | theme tags by question id, for the theme box's quick match | — |
| `/api/match` | POST `{ theme }` → `{ picks: [{ id, why }] }` (Worker, not a file) | — |
| `/sitemap.xml`, `/robots.txt`, `/llms.txt`, `/404.html` | | |

Every page also carries the `Organization` (`https://www.toastmusters.com/#organization`)
and `WebSite` nodes.

## Timer deep link

"Time this" opens `https://www.toastmusters.com/timer/app?role=Table%20Topics%20Speech&name=<question>`
(`TIMER_APP_URL`). The link is `rel="nofollow"` and the timer answers these URLs
with `X-Robots-Tag: noindex`, so the one-per-question deep links stay out of search.
The web timer (`apps/web/src/utils/speakerDeepLink.js`, used by `LiveTab.jsx`)
reads `role` and `name` on first mount when no speaker is set, selects the
role, fills the name, and strips the params. The role must be the exact rules
key; a persisted speaker wins over the URL.

## Commands (repo root)

```
npm run install:tabletopics        # once; links packages/shared
npm run validate:tabletopics       # content check
npm run build:tabletopics          # -> apps/table-topics/dist
npm run build                      # timer + Zoom app + Table Topics -> dist/ (then `npx wrangler dev`)
npx vitest run --root apps/table-topics   # app only; root `npm test` also covers it once every app is installed
```

Env for the build: `SITE_ORIGIN` (default `https://www.toastmusters.com/tabletopics`;
its path becomes the base path every page, asset and link is built under),
`BUILD_DATE`, `QUESTIONS_FILE`,
`VITE_PUBLIC_POSTHOG_KEY`, `VITE_PUBLIC_POSTHOG_HOST`.

## Automation

- **Weekly content routine** (Claude Code cloud, `tabletopics-weekly-questions`,
  Mondays 13:00 UTC): clones the repo, follows
  `content/GENERATION_PROMPT.md` (append 3 questions per category, validate,
  test), and opens a PR against `master`. It never merges. Manage it at
  https://claude.ai/code/routines.
- **Deploy on merge**: there is no separate Table Topics Worker or build. The
  timer Workers' Cloudflare Workers Builds (`toastmaster-timer` on `master`,
  `toastmaster-timer-dev` on `dev`) build and deploy it with the timer.
  Workers Builds renames every `wrangler deploy` to the connected Worker, so a
  second deploy command would overwrite the timer. Settings:
  - build: `npm run install:web && npm run install:zoom && npm run install:tabletopics && npm run validate:tabletopics && npx vitest run --root apps/table-topics && npm run build`
  - deploy: `npx wrangler deploy` (prod), `npx wrangler deploy --env dev` (dev)
  - dev build variable `SITE_ORIGIN=https://www.timer-dev.toastmusters.com/tabletopics`
    (canonicals on the noindexed dev host); prod leaves it unset and gets
    `https://www.toastmusters.com/tabletopics`.
  - `VITE_PUBLIC_POSTHOG_KEY/HOST` are already build variables.

## Known trade-offs

- Theme matching depends on free OpenRouter models, which come and go, and
  whose shared free pools are sometimes full (Gemma 4's was full on every try
  on 2026-11-28). A busy model falls through to the next one, the Worker drops
  a retired one, and when none answers the page uses the quick match. Replace
  retired ids in `TT_MATCH_MODELS` (or `DEFAULT_MODELS`) with current `:free`
  ids from `GET https://openrouter.ai/api/v1/models`, preferring models whose
  `reasoning.mandatory` is false. Each uncached search counts against the
  account's 1,000 free requests a day; one visitor can use at most 6 a minute.

- The generator's URL is hardcoded in `apps/web/index.html` and
  `apps/web/public/table-topics-timer.html` (static files); everything else
  reads `TOOLS`.
- Footer legal links point at the timer's `/privacy`, `/terms-of-use`,
  `/support` until the suite root owns them.
- `/today/` without JavaScript shows the build-date set; the sitemap does not
  claim daily change for it.
- `og-cover.png` is the timer's cover image as a placeholder; `logo.png` is the
  timer logo. Replace both when the suite has its own brand assets.
- `content-pages.css` lives in `packages/ui/` and is copied into
  `apps/web/public/` by the web app's `predev`/`prebuild` hooks (gitignored there).
