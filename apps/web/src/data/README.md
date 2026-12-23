# The clubs on the homepage

`clubs.json` is the list behind the homepage's globe and its "See all clubs as a
list" (`src/components/ClubsSection.jsx`). The same list goes into the static
page in `index.html` at build time.

**Everything in it is public**: it ships in the homepage, and this repository is
public. It holds a club's name, number, place and district, division and area,
and nothing about how we know the club. The evidence is in a private registry (below).

`npm test` and every build check the file against the rules in `clubs.js`. An
unknown field, anything that looks like a contact detail, a duplicate, a
coordinate finer than a city, or a status or permission that doesn't allow
showing the club fails both.

## Fields

| Field | What goes in it |
| --- | --- |
| `name` | The club's name as Toastmasters lists it |
| `number` | Its club number, as text, without leading zeros |
| `city`, `region` (optional), `country` | Where it meets. `region` is the state or province, and names a group of clubs that share a marker |
| `district` | District number, as text |
| `division` | The division's letter, like `G` |
| `area` | The area's number inside the division, as text. Clubs know it with the letter: area `63` in division `G` is "Area G63" |
| `lat`, `lon` | The **city's** centre, to one decimal (about 10 km). Never the meeting place |
| `onlineOnly` (optional) | `true` for a club with no meeting place; it is shown at the city it is listed under |
| `status` | `confirmed_active`, `known_user` or `signed_up` |
| `lastVerified` | The month someone last checked the entry, like `2026-12` |
| `permission` | `approved`, `self_identified` or `owner_decision` |

**Status**

| Status | Meaning | Shown |
| --- | --- | --- |
| `confirmed_active` | The timer was used in the 90 days before the check, by someone who named the club, or the club told us so itself | yes |
| `known_user` | Same, but the last use is 90 to 180 days old | yes |
| `signed_up` | Someone from the club added the app or signed in, but we have no record of the timer being used | yes |
| `historical` | Last use more than 180 days old | no |
| `unverified` | We think a club uses it, but can't tell which club it is, or whether anyone from it signed up | no |
| `test_excluded` | The owner's own testing | no |

**Permission**

| Permission | Meaning | Shown |
| --- | --- | --- |
| `approved` | The club, or an officer for it, said yes to being shown | yes |
| `self_identified` | A member named the club in the in-app survey. The club itself was not asked. Shown by the owner's decision of 2026-12-22, and removed when the club asks | yes |
| `owner_decision` | The club did not name itself and was not asked. Shown by the owner's decision of 2026-12-22, club by club, and removed when the club asks | yes |
| `not_asked`, `unknown` | Known some other way | no |
| `declined` | The club said no | no |

Being on the globe says that members of a club use the timer or have signed up
for it, and the page has to say it that way while any club is `signed_up`. It is
not permission to use the club as a reference, to quote it, or to say it
endorses the app. Those need a separate yes.

The privacy policy (`apps/zoom-app/public/privacy.html`) says what the homepage
shows about a club and how we learn its name. Change it first if either changes.

## Changing the list

1. **Add**: check the club's name, number, city, district, division and area,
   write one line in `clubs.json`, and record the evidence in the private registry.
2. **Correct**: edit the line and set `lastVerified`.
3. **Remove, when a club asks**: delete its line, set its `display_status` to
   `declined` in the registry, and deploy the same day.
4. Run `npm test`. Besides checking the file, it turns the whole globe with the
   real list, and fails if a club's label would never have room to show.

A name that fits more than one club is `unverified` until the member
or the club says which one it is. Where the visit came from is a hint, not proof.

Requests come in through "Add, correct or remove your club", an email to
hello@toastmusters.com with the details already asked for.

**Every quarter**, check the last use of each club again and move its status.
Clubs name themselves in the survey (`survey sent`, the club survey's id in
`packages/shared`); the same person's `timer_started` and `speech_finished`
events are the use:

```sql
SELECT properties.$survey_response AS club, person_id, timestamp
FROM events
WHERE event = 'survey sent' AND properties.$survey_id = '<CLUB_SURVEY_ID>'
ORDER BY timestamp
```

```sql
SELECT person_id, min(timestamp) AS first, max(timestamp) AS last,
       uniq(toDate(timestamp)) AS days, countIf(event = 'speech_finished') AS speeches
FROM events
WHERE event IN ('timer_started', 'speech_finished') AND person_id IN (<the people above>)
GROUP BY person_id
```

The Zoom app on Windows sent no analytics from 2026-08-07 to 2026-12-11, so
survey answers and use from then are missing. The list is a floor, never a
total, which is why the page says there are more.

Look clubs up by hand. The Toastmasters International website's terms don't
allow scripts to collect its club directory.

**Every July**, check `district`, `division` and `area` again: districts redraw
their areas for the year that starts on July 1. The ones here are from December
2026, looked up on ToastHost, which copies them from Toastmasters International.

## The private registry

`~/Library/Application Support/Toastmusters/club-registry.csv` on the owner's
Mac, readable by them only, and not in this repository. One row for each club,
shown or not, with its evidence, first and last use, and what it said about
being shown. It holds no names, emails or phone numbers of people.

## The map

`src/components/clubGlobe/landDots.js` is Natural Earth's 1:110m land (public
domain) as dots, 2 KB. It needs making again only if the grid in `globe.js`
changes: download `land-110m.json` from the `world-atlas` package and run

```bash
node scripts/generate-globe-land.mjs path/to/land-110m.json
```
