# Table Topics question generation — contract

This file is the single source of truth for how new questions enter
`content/questions.json`. It is followed by a human in a Claude Code session
(the seed bank) and by the weekly cloud routine (`tabletopics-weekly-questions`).
Read it fully before writing a single question.

## Inputs

- `apps/table-topics/content/questions.json` — the existing bank.
- `N` — how many new questions to add **per category**. Default **3**.
- Today's date, `YYYY-MM-DD` (UTC).

## What a good Table Topics question is

A Table Topics question is an impromptu speaking prompt. A club member hears
it once and must speak for 1–2 minutes with no preparation. Every question must:

- be **open-ended** and invite a story, an opinion, or a reflection;
- be **answerable by anyone in the world** in 1–2 minutes with no special
  knowledge — no politics, religion, current events, brand names, celebrities,
  or region-specific references (holidays are fine if described generically);
- be **a single question**, 10–140 characters, ending with `?`, plain English,
  no emoji, no quotation marks around the whole prompt;
- **not** be a yes/no question, a list request ("name three…"), or a trivia
  question with a right answer;
- **not** duplicate or closely paraphrase an existing question in the bank
  (the validator flags token-set similarity ≥ 0.8 across the whole bank);
- fit the **category** it is placed in, including its stated description.

Good: `What is a small habit that changed your week more than you expected?`
Bad: `Do you like coffee?` (yes/no) · `What did you think of the election?`
(politics) · `Name three apps you use daily.` (list, no `?`) ·
`What is the capital of France?` (trivia).

## Categories are fixed, and each has a ceiling

Add questions only to categories that already exist in the bank. Never create,
rename, reorder, or delete a category; new categories arrive by a manual PR.

Every category holds **at most 80 questions** (the validator enforces it).
Before writing, count each category: if adding `N` would exceed 80, add only as
many as fit, and **skip categories that are already full**. When every category
is full, do not open a PR; finish with a summary saying the bank is at capacity.
Removing or replacing questions is never part of this routine — retirement of
weak questions is a separate, human-led task driven by usage analytics.

## Output contract

- **Append only.** Never edit, reword, or remove an existing question.
- New `id` = the category slug plus the next three-digit number after the
  current maximum in that category, e.g. `travel-places-021`.
- New `added` = today's date.
- Keep the file's existing key order (`id`, `text`, `added`) and two-space JSON
  indentation. Do not reformat untouched lines.
- Give every new question its theme tags in `content/tags.json` (next section),
  one line per id, appended after the last id of the same category.

## Theme tags

`content/tags.json` maps each question id to 5–8 theme tags. The "theme of the
day" search uses them when the LLM ranking is unavailable, so a question without
tags is still listed but is harder to find by theme. Tags are lowercase English
words or two-word phrases a Table Topics Master might type as the meeting's
theme and be glad to see this question for. Mix three kinds:

- 2–3 **abstract themes** the question really serves, even if the word is not in
  the text (e.g. gratitude, forgiveness, second chance, courage, belonging,
  change, patience).
- 2–3 **concrete topics** it is about (e.g. ocean, beach, boss, first job,
  grandparent, kitchen, rain, music, airport).
- 1–2 **near-synonyms or related words** a Master might type instead (e.g. for a
  travel mishap: "trip gone wrong"; for a mentor: "role model").

Rules: singular nouns where natural; reuse a tag already in the file when it
fits rather than a near-variant ("first job", not "first employment"); no
category names as tags ("hypothetical", "icebreaker", "would you rather"); no
tag that fits most of the bank ("life", "people", "time", "memory", "choice")
unless it is the point; precision over volume. The validator checks the shape
(5–8 unique tags, lowercase letters, spaces and hyphens, at most 30 characters)
and lists questions that have no tags.

## Steps

1. Read the bank. For each category, count its questions (skip it at 80) and
   list the existing ones so you avoid near-duplicates, then write up to `N`
   new ones that widen the range of angles
   (time frames, senses, people, places, emotions, "why" vs "how" vs "when").
2. Append them, add their tags to `content/tags.json`, and run, from the repo root:

   ```
   npm run validate:tabletopics
   npx vitest run --project apps/table-topics
   ```

   Fix every reported problem and rerun until both pass. The validator also
   warns about questions with no tags: tag the ones you added.
3. Create branch `content/tt-questions-YYYY-MM-DD`, commit
   `content(tabletopics): +<total> questions for YYYY-MM-DD`, push, and open a
   pull request against `master` titled the same, whose body lists the number
   added per category and three sample questions. Use `gh pr create`.
4. **Never merge.** A human reviews and merges; merging deploys the site.

If the validator cannot be made to pass, or `questions.json` is not valid JSON
when you start, stop and open an issue instead of a PR.
