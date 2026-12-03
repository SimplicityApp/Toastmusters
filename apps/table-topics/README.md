# Table Topics Generator

Static site + Cloudflare Worker. Full documentation: [`docs/TABLE_TOPICS.md`](../../docs/TABLE_TOPICS.md).

- Add or review questions: `content/questions.json`, rules in `content/GENERATION_PROMPT.md`,
  categories in `content/CATEGORIES.md`. Check with `npm run validate:tabletopics` (repo root).
- Build: `npm run build:tabletopics` → `dist/`. The timer Worker serves it under `/tabletopics`: `npm run build && npx wrangler dev`.
- Tests: `npx vitest run --root apps/table-topics`.
- Deploy: deployed by the timer Workers' Cloudflare Workers Builds on `master`/`dev` (see `docs/TABLE_TOPICS.md`);
  manual: `npm run cf:deploy:dev` / `cf:deploy:prod`.
- Theme of the day: `src/lib/themeMatch.js` (offline quick match on `content/tags.json` and question text,
  plus the shortlist queue) and the Worker's
  `/tabletopics/api/match` (`worker/tabletopics-match.js`, free OpenRouter models, secret `OPENROUTER_API_KEY`).
