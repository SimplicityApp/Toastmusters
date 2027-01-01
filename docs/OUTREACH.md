# Club outreach

How we find clubs near one that already uses the timer, and write to them a few at a time,
with the owner reading every message first (#296). The command keeps the records and refuses
what the rules below forbid. **It never sends anything**: the owner sends each message from
their own mailbox and tells the ledger.

- Command: `npm run outreach -- help` (`scripts/outreach.mjs`, logic in `scripts/lib/outreach/`).
- Page: `npm run outreach -- page`, to look through the clubs and keep them up (`scripts/outreach/page/`).
- The ledger's shape: `scripts/outreach/migrations/` (`0001_ledger.sql`, and the later ones in order).
- Message templates: `scripts/outreach/templates.json`.
- The rules in code: `scripts/lib/outreach/rules.mjs`.

Email to people who already use the Zoom app is another system: [EMAIL_ANNOUNCEMENTS.md](EMAIL_ANNOUNCEMENTS.md).

## Where the data lives

**Never in this repository, which is public.** The ledger is one SQLite file on the owner's Mac:

```
~/Library/Application Support/Toastmusters/
  outreach.db          the ledger
  club-registry.csv    the club registry of #295
  imports/             the lists and saved searches that were read, as they were
  backups/             copies made by "backup", before a merge, and before a change of shape
```

When a new version of the command changes the ledger's shape, the first command run after it
copies the ledger to `backups/` (`outreach-before-update-…`), says where, and then updates it.
If the copy can't be made, or the update fails, the ledger stays as it was.

`OUTREACH_DB` points the command at another file. It refuses to open one inside a git
checkout, links included, and only the owner's account can read the files. The schema is plain SQLite that
Cloudflare D1 also takes, so the ledger can move there with #244.

People who authorised the Zoom app are **not** copied into the ledger. They stay in the
Worker's KV, where removing the app deletes them. The command reads them only to learn two
things about addresses already in the ledger: who unsubscribed, and which clubs use the timer.

## The rules

These are a careful reading of the sources, not legal advice. Have a lawyer read them before
sending more than the limits below allow.

### Who may be written to

A contact needs a recorded reason, with its evidence and date. With none it is blocked, and
every imported address starts that way.

| Basis | What it means | Holds for |
|---|---|---|
| `express` | They said yes | until they stop it |
| `customer` | The club bought Pro | 720 days (the law: 2 years) |
| `inquiry` | They asked us about buying or using it | 180 days (the law: 6 months) |
| `published` | The club publishes the address for itself, with no word against such messages | 90 days, then look at the page again |

`published` is the weak one. Canada accepts it only when the club itself put the address where
all can see it, the page carries no refusal, and the message concerns the club's role; and the
sender has to prove all three. So:

- **By country**: Canada and the US only, and France for a general inbox on the club's own
  domain. Everywhere else needs a yes first. German law always wants prior consent, UK law
  protects unincorporated clubs like private persons, and other countries have not been checked.
- **Never a person's own address** without that person's yes, wherever it is published.
- **Never anything from toastmasters.org**. Its terms refuse robots, collecting users' contact
  details, and visits for a commercial purpose without written consent, and its club contact
  form says "Solicitations are not allowed". The command never fetches the directory, and
  refuses its addresses and its form.
- **Never an address or form from a FreeToastHost page** (`toastmastersclubs.org`), where most
  clubs have their site. Its standard footer says "not to be used for solicitation", and the
  command refuses it. Clubs with their own domain often use the same host: read the footer.
- **A web form counts as an email.** No regulator says otherwise.

Sources: [CASL, section 10(9)](https://laws-lois.justice.gc.ca/eng/acts/E-1.6/),
[FTC on CAN-SPAM](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business),
[Toastmasters conditions of use](https://www.toastmasters.org/footer/conditions-of-use),
[German UWG, section 7](https://www.gesetze-im-internet.de/englisch_uwg/englisch_uwg.html),
[UK ICO](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/).

### What a message may say

- A reference club is named only when `reference <club> --yes` records who agreed and when.
  Showing a club on the public globe (#295) is another question with its own field; it does
  not allow naming the club in a message. When a club takes its yes back, messages that name
  it stop, approved or not. They stop too when it no longer uses the timer.
- **"Leave us alone" takes back the yes too**, and so does closing. Such a club is named in no
  message, approved ones included, and can't be the reference of a new campaign.
- No other club that uses the timer may be named, and nothing about how a club uses it.
- Nothing that reads as an endorsement by Toastmasters International or a district.
- Every message ends with who sent it, the business, its mailing address, why this club gets
  it, that we are independent of Toastmasters International, and how to stop.

### How much, and when to stop

| Limit | Value |
|---|---|
| Cold messages | 5 a day, 15 a week, all campaigns together |
| Messages to one club | 1, then at most 2 follow-ups at least 7 days apart |
| Before a club hears from another campaign | 180 days; 30 for a warm message when the club has answered our last one |
| Cold outreach pauses itself at | 1 spam report, 2 bounces or 3 stops written down since a person last looked, whatever day they are dated |
| Contacts that led nowhere are deleted after | 12 months (`purge --apply`) |

A stop is for good. It covers the club, all its addresses, every club that shares one of them,
and every campaign. A decline counts as a stop. A bounce blocks only the address that bounced.
Two clubs with one inbox are one reader: they share the limits, and one campaign writes to
only one of them.

The 30 days need an answer to our **last** message, recorded with `outcome` or on the page:

- **An answer** is `replied`, `referred` or `demo_booked`. A bounce is not one, and neither is
  adding, using or buying the app. Nor is an automatic reply: don't record it as `replied`.
- **A yes recorded with `reference` or `basis`, a visit, or a demo you gave** doesn't count by
  itself. Record what the club said as `replied` too.
- **An answer to an earlier message** doesn't count. When you write back and `log` that email, the
  wait starts again, and it is 180 days until the club answers that one.
- **On the day of the message**, an answer counts when it was written down after the message.
  `outcome` dates an answer today. Record one from an earlier day on the page, which asks for the day.
- **Clubs that share an address, and rows that were merged**, have one wait: from the last message
  to any of them, by email or web form, until an answer from any of them.

Follow-ups of one campaign don't wait for this: they go at least 7 days apart, and stop at any
answer. An email or form sent outside the campaign in between does hold them up.

### Who it comes from

| Mail | Sender |
|---|---|
| Club admin links and receipts | Resend, `updates.toastmusters.com` |
| News to people who use the app | Resend, the same domain ([EMAIL_ANNOUNCEMENTS.md](EMAIL_ANNOUNCEMENTS.md)) |
| Warm outreach: clubs that know the timer | `sender_address`: an alias on `toastmusters.com`, sent from the owner's mailbox at Zoho |
| Cold outreach | `cold_sender_address`: that mailbox's own address, on another domain |

The command refuses a cold sender on `toastmusters.com`, so a complaint can't hurt the domain
that carries club admin links. **Never send cold mail through Resend**: its
[acceptable use policy](https://resend.com/legal/acceptable-use) bans it, and it can close the
account that sends the admin links.

## Doing it

### Once

```bash
npm run outreach -- settings sender_name="…" business_name="…" postal_address="…" \
  sender_address="…" cold_sender_address="…"
npm run outreach -- import clubs.csv
```

`import` takes a CSV file with a name column and whatever else is known (city, country, club
number, district, website, …). It fills blanks and never overwrites unless told to. A row that
might be another club, such as a known number under a new name, is left out and reported.

### The page

```bash
npm run outreach -- page
```

It prints an address to open in the browser and runs until Ctrl+C. Only this computer can open
it, and the clubs never leave the Mac. There you search and sort the clubs into who to approach,
who to follow up and who is left alone, see which club that uses the timer each one is near,
write down what happened, correct details, add a club, and say that a club wants no more.

What decides whether a club may be written to or named stays in the command: `basis`,
`reference`, `approve`. So does `merge`, which deletes a row.

A page that was open during a merge still shows the row that is gone. What is recorded there is
refused, and the page shows the club that row is part of now: do it there if it still holds.

### Find more clubs

```bash
npm run outreach -- capture montreal.json --observed-on 2026-12-22
npm run outreach -- merge 212 --into 45
```

`capture` reads a saved map search, in either of two forms:

- **Google's business listings**: the JSON that OpenSEO's `search_local_businesses` returns for
  "Toastmasters" around a town. It costs credits and gives 50 listings at a time (`offset` for
  the next ones).
- **OpenStreetMap**: the JSON from [Overpass](https://overpass-turbo.eu/) for places with
  "Toastmasters" in their name. Free, but it knows very few clubs.

It takes the club's name, town, position and website, and leaves the phone number, the street
address and the description in the file. Clubs already in the ledger get their blanks filled, and
the command prints which club it took each listing for: read that list. A listing doesn't prove
that a club still meets, so nothing captured counts as checked, and no address comes with it.

A listing is taken for a club we have when the club number agrees, or the name and the town do.
Two rows that give two towns are never taken for one club without a number, because "Laval
Speakers" and "Longueuil Speakers" are two clubs. A listing that may be a club we have, or that
fits several, is left out and reported: add it on the page if it is another one, or `merge` two
rows that turn out to be one club.

#### Two rows, one club

`merge 212 --into 45` moves everything from row 212 to row 45 and deletes row 212. It first shows
what differs and what will be dropped, and asks you to type `212`, so it needs a person at a
terminal. Then it copies the ledger to `backups/`. The kept row's facts win and its blanks are
filled, with these exceptions:

- **A "no" wins from either row**: to being named, to being shown on the globe, and to being
  contacted. A stop on either row covers the whole club and puts every address of both rows on
  the do-not-write list.
- **An address both rows have** keeps the stricter word on whose it is. The reason we may write to
  it moves together with its date and its page, or not at all.
- The notes of both rows are kept. What the kept row did not take is written down as evidence.
- Rows with two club numbers, or in two countries, are two clubs. If one of those facts is wrong,
  correct it first with `set`.

The ledger remembers the row that is gone: its id, name, club number, town and website. `capture`,
`import` and the page know the club by those too, so it doesn't come back as a new club without
its stop, and no other club gets the id.

A merge made before the ledger remembered them (before `0003_merged_clubs.sql`) has to be written
down by hand, or the next search adds that club again:

```bash
npm run outreach -- record-merge 212 --into "River Speakers" --name "Les Orateurs" \
  --number 900015 --website https://orateurs.example/
```

That says: row 212 was called Les Orateurs, club #900015, with that website, and it was merged
into River Speakers. Leave out `--number` or `--website` if the old row had none. The old values
are in the copy in `backups/` from before that merge, if there is one. The command shows what it
will write, asks you to type `212`, and copies the ledger first. It changes none of River
Speakers' facts. If another club has got the id 212 since, the command says so and records the
rest.

Then check in that copy whether either row was stopped or had declined, because an old merge could
lose that and `record-merge` doesn't bring it back. If so, run `stop` on the kept club again, or
`reference <club> --no` if the "no" was only to being named.

#### Other places to look

For the rest, search the web town by town, read the clubs' own sites and the pages where they
link to each other, and `import` a list of what you found. Ask the reference club too: it knows
its neighbours. Not these:

| Where | Why not |
|---|---|
| toastmasters.org | Its terms, above. By hand or by script |
| FreeToastHost's lists of clubs | Its `robots.txt` refuses them |
| District sites' lists of clubs | Many say they are for members only and not for solicitation. Read the footer first |
| Sites that republish the directory | The same data, without the right to it |

### Learn about a club

```bash
npm run outreach -- club "River Speakers"
npm run outreach -- set "River Speakers" verified_on=2026-12-22 meeting="Tue 19:00" follow_up_on=2027-01-15
npm run outreach -- clubs --due
```

A club is given by its ledger id, its club number (`#900015`) or its whole name. A part of the name
will do only for `club`, `near`, `merge` and `record-merge`, which write nothing or show the club and
ask first. A name that fits several clubs, or that one club has and another had before a merge, is
refused with a list of them: use the id.

`verified_on` means a person looked at the club's own site or spoke to the club that day. A
cold message needs one from the last 90 days. On the page, the button "I looked at it today"
sets `verified_on` to today, and that counts as the check. The "The timer" field sets `usage`.
Each change to either is written to the club's history with the old and new value and the time,
for example `changed on the outreach page: last looked at 2026-12-10 -> 2026-12-31`. The history
entry itself is not a contact, a reply or evidence; it only records the change.

### 1. Ask the reference club

A club that uses the timer has to agree before anything names it. Ask in person, or with the
`reference-ask` template. Then record that it uses the timer, and its answer:

A club shown as `signed_up` is not one of these: someone from it added the app, and no use is
on record. It gets no cold message, no message may name it, and it can't be a reference until
it has used the timer.

```bash
npm run outreach -- set "Harbour Lights" usage=active
npm run outreach -- reference "Harbour Lights" --yes --note "yes by email from the president" --on 2026-12-22
npm run outreach -- outcome "Harbour Lights" replied --note "said yes to being named"
```

The last line is for an answer to a message: without it the next warm message waits 180 days
instead of 30. `reference-ask` is one message with no reminder, and another campaign to a club that
did not answer it waits 180 days.

### 2. Find the clubs near it

```bash
npm run outreach -- near                    # which clubs that use the timer have clubs around them
npm run outreach -- near "Harbour Lights"
```

It ranks the clubs in the ledger out of 100 and says why, how to reach each one, and what
still needs a look:

| Points | For |
|---|---|
| up to 40 | the closest tie: same area 40, within 15 km 35, same division 32, same city 30, within 50 km 28, same district 25, within 150 km 15 |
| 10 each | a known link between the clubs, a shared language, meeting online or hybrid |
| 10 or 3 | an address we may write to, or one not cleared yet |
| 5 each | same format, same type of club, details checked lately, the reference club agreed to be named |

Left out, with the reason shown: clubs that use the timer, clubs written to in the last 180
days or already in an open campaign, clubs that asked to stop, closed clubs, and clubs with no
public way in. A shared officer or a visit counts once it is recorded
(`evidence <club> --kind warm_path --with <reference club> --note "…"`).

**Try the routes in the order shown.** An introduction by the reference club comes first, then
visiting a meeting as a guest. Email is last, and for most clubs it is not open at all: of 19
club sites read for the first pilot, 12 refuse solicitation and only 3 clearly publish a general
inbox with no such line.

### 3. Clear an address

Open the page the club publishes it on and read the whole page. If anything there says no
solicitation, stop: that club can't be written to.

```bash
npm run outreach -- contact "River Speakers" --kind club_inbox --address … --source https://…/contact
npm run outreach -- basis <contact id> --basis published --url https://…/contact --no-refusal-on-page --on 2026-12-22
```

An imported address marked `personal` may be the club's own inbox after all. When the page shows
that, add `--kind club_inbox` to `basis`.

### 4. Write, approve, send

```bash
npm run outreach -- campaign 2027-01-river --template nearby-club --reference "Harbour Lights"
npm run outreach -- pick 2027-01-river "River Speakers" --hook "…"
npm run outreach -- review 2027-01-river
npm run outreach -- approve 2027-01-river --by "…"
npm run outreach -- next 2027-01-river
npm run outreach -- sent <message id>
```

`--hook` is one sentence no other club could get: what their page says, who told us about them.
`approve` shows every message in full and asks the owner to type how many there are; it needs a
person at a terminal. Approval covers the exact words and address, so an edit takes it back. If
a message changes between the moment it is shown and the answer, nothing is approved.
`edit` keeps the last lines (who sends it, how to stop) as they are.
`next` checks unsubscribes against the app's records first, and stops if it can't.

### 5. Record what came back

```bash
npm run outreach -- outcome "River Speakers" replied --note "wants a demo in January"
npm run outreach -- report 2027-01-river
```

Outcomes are `replied`, `declined`, `bounced`, `complained`, `opted_out`, `referred`,
`demo_booked`, `installed`, `first_timer_start`, `activated` and `pro_started`. Any of them
drops the follow-ups. Look in the mailbox for answers before sending a follow-up.

Someone who asks to stop in any other way is recorded with `stop <club or address> --reason "…"`,
which counts towards the pause too. They may also get the announcement email: opt them out there too
([EMAIL_ANNOUNCEMENTS.md](EMAIL_ANNOUNCEMENTS.md#opting-someone-out-by-hand)).

Links carry `?source=outreach_<campaign>`, so a purchase can be credited to the campaign
(`entry_source` in PostHog). Nothing in the link says which club followed it.

A visit, an introduction or an email sent another way is recorded with
`log <club> --channel visit --note "…"`.

## The first pilot

1. One reference club that said yes, in an area where the ledger already knows its neighbours.
2. 10 to 20 clubs from `near`, each looked at by hand that week.
3. The introduction or the visit first; the email only to clubs with a cleared address.
4. Three weeks after the last message, `report` and a decision: go on, change the offer, or
   stop. Judge by replies, demos and first timer starts. Opens are not measured.
