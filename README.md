# Welcome to React Router!

A modern, production-ready template for building full-stack React applications using React Router.

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/remix-run/react-router-templates/tree/main/default)

## Features

- 🚀 Server-side rendering
- ⚡️ Hot Module Replacement (HMR)
- 📦 Asset bundling and optimization
- 🔄 Data loading and mutations
- 🔒 TypeScript by default
- 🎉 TailwindCSS for styling
- 📖 [React Router docs](https://reactrouter.com/)

## Getting Started

### Installation

Install the dependencies:

```bash
npm install
```

### Development

Start the development server with HMR:

```bash
npm run dev
```

Your application will be available at `http://localhost:5173`.

## Building for Production

### Search engine sitemap

`public/sitemap.xml` lists public content pages using the production origin
`https://torchsnuffers.com`. `public/robots.txt` advertises the sitemap to crawlers.
Currently only the homepage is included: game detail pages require login, and
authentication/account forms are omitted. Add URLs when new public content pages
are introduced, and update both files if the production domain changes.

Create a production build:

```bash
npm run build
```

## Deployment

### Docker Deployment

To build and run using Docker:

```bash
docker build -t my-app .

# Run the container
docker run -p 3000:3000 my-app
```

The containerized application can be deployed to any platform that supports Docker, including:

- AWS ECS
- Google Cloud Run
- Azure Container Apps
- Digital Ocean App Platform
- Fly.io
- Railway

### DIY Deployment

If you're familiar with deploying Node applications, the built-in app server is production-ready.

Make sure to deploy the output of `npm run build`

```
├── package.json
├── package-lock.json (or pnpm-lock.yaml, or bun.lockb)
├── build/
│   ├── client/    # Static assets
│   └── server/    # Server-side code
```

## Styling

This template comes with [Tailwind CSS](https://tailwindcss.com/) already configured for a simple default starting experience. You can use whatever CSS framework you prefer.

---

Built with ❤️ using React Router.


## Weekly database updates

Once an episode airs, these are the tables that typically need a row added or
updated by hand — see `db/schema.sql` for exact columns:

- **episodes** - update to individual after merge
- **episode_results**
- **episode_eliminations** — one row per contestant voted out
  (including departures that award no prediction points). Set
  `counts_for_scoring = false` on a departure that should award no weekly
  elimination points; leave it `true` for the legitimate vote-out in the
  same episode. Both contestants still appear eliminated and reduce the
  remaining contestant count for later episodes. Keep the episode's
  elimination scoring `active` to award points for the legitimate vote-out.
- **episode_immunity_winners** — one row per immunity winner, tribe or
  individual depending on the episode.
- **episode_scoring** — flip `status` to `active` (or `void` with a
  `void_reason`) for that episode's `elimination`/`immunity` rows once ready
  to grade it; both rows already exist for every episode automatically.
- **contestants** — update `final_placement` once a contestant's
  season-ending rank is known, `tribe_id` on a tribe swap, and
  `idols`/`advantages`/`shot_in_the_dark` as those change.


## Maximum possible score

The leaderboard's **max possible score** is the projected season total,
including earned points, eligible pending locked picks, surviving Final 3
picks, and perfect future weekly picks. Missed locked picks and void scoring
categories add no points. Unknown rounds assume one departure per round until
`finalist_count` remain, using scheduled immunity types where available and
individual immunity beyond the entered schedule. Future double departures or
rounds without immunity can change this projection. Tied current scores keep
the same leaderboard rank and sort by maximum score, highest first.

## Authentication security and deployment

Run `npm run db:migrate` **before** starting this version. Heroku already runs
this command in its release phase (`Procfile`). The idempotent schema adds
`user_sessions`, `email_change_tokens`, and `rate_limits`; it does not rewrite
existing users or game data. Docker/other deployments must run the migration
from a checkout or migration job, since the runtime image does not contain `db/`.

Existing login cookies are intentionally invalidated on deployment. New sessions
expire after seven days and are revoked on logout. Changing/resetting a password
or confirming a new email revokes all sessions and outstanding recovery/email
verification links; the user then signs in again. New passwords require at least
**four characters**, in both the server and forms, and at most 72 UTF-8 bytes to
avoid bcrypt truncation. Existing passwords are not rewritten.

Email changes require the current password and a confirmation link sent to the
new address. A notification goes to the old address. The old address remains
active until confirmation. Verification links expire after one hour and require
a signed-in session belonging to the requesting user; if prompted to sign in,
reopen the link afterwards. Existing Mailgun configuration is reused.

Rate limits use atomic Postgres fixed-window counters shared across all dynos:

| Operation | Limit |
| --- | --- |
| Login | 30 per IP and 10 per account / 15 minutes |
| Signup | 5 per IP / hour |
| Forgot password | 10 per IP / 15 minutes; 1 per account / minute; 3 per account / hour |
| Reset email budget | 100 requests / hour across the app |
| Reset submission / email confirmation | 10 per IP / 15 minutes, separately |
| Account changes | 20 per IP and 10 per user / 15 minutes |
| Email change requests | 3 per user / hour; 100 across the app / hour |
| Bug reports | 5 per IP / 10 minutes |

Counters expire without permanent account lockout. They count attempts, including
successful requests. Recovery requests suppressed by account limits return the
same confirmation as unknown accounts. IP limits return HTTP 429. Sensitive forms
and bug reports are limited to 16 KiB before parsing; bug report text remains
limited to 2,000 characters.

On Heroku (`DYNO` is set), IP extraction uses the **rightmost** X-Forwarded-For
entry appended by the router. Client-supplied prefixes cannot create new buckets.
Outside Heroku, requests share a conservative `unknown` bucket; configure a
trusted proxy strategy before using a different production host. With another
proxy in front of Heroku, the connecting proxy shares that IP allowance. Do not
blindly switch back to the first header entry. Rate-limit storage failures fail
closed. No Redis or new runtime environment variables are required on Heroku.

### Security regression tests

Use a **disposable local Postgres database**, never the application database:

```bash
SECURITY_TEST_DATABASE_URL=postgresql://localhost:55439/postgres npm run test:security
npm run typecheck
npm run build
```

The test suite creates and drops a uniquely named schema, exercises real SQL and
concurrent requests, and captures email without contacting Mailgun. It does not
load `.env`. The database user must be allowed to create schemas. Tests cover
session expiry/revocation, old cookies, credential races, email confirmation and
rollback, shared throttling and spoofed headers, form limits, and the four-character
password policy. No new test dependency is required.

## Fourth contestant window

The release migration opens the current active season's fourth-pick window
using the next weekly picks deadline, provided the original draft has locked
and no fourth-pick deadline has been set. The stored deadline is preserved on
later releases, so deployment never extends or reopens an existing window.

To open it later, set `extra_pick_enabled = true` and `extra_pick_lock_at`
to an explicit future timestamp for the intended season. The initial
`draft_lock_at` must already have passed. Set `extra_pick_enabled = false`
to close it early; the deadline also closes it automatically.

Players with a complete original team can add one remaining contestant and
change only that extra pick until the deadline. Original picks and the
Ultimate Survivor remain locked. Saved extra picks stay on the roster after
the window closes and score 4 points for reaching the actual final three.

Keep `finalist_count = 3`: it controls finalist scoring and maximum-score
projections. `draft_team_size` controls the initial roster size independently;
the migration preserves each existing season's initial size. Neither setting
needs changing to open the extra-pick window.

Database regression check (creates and removes an isolated schema):

```sh
EXTRA_PICK_TEST_DATABASE_URL=postgresql://localhost/postgres node --test tests/extra-pick.test.cjs
```

## Workout tracker

Open `/workouts` locally to reach the training log. Existing Torchsnuffers
accounts can add private exercises, generate a weekly plan, lock it in for the
selected week, and record completed sets, weights in pounds, dates, and notes
against each day's workout. Accounts are shared through the existing Postgres connection. Sign in on
each hostname using the same credentials.

Run `npm run db:migrate` before starting the app. The Heroku release phase runs
the same migration. `db/workouts.sql` creates the workout tables and records
explicit rest days in `training_rest_assignments`. It seeds the owner's starter exercise library if
that account exists. Re-running the migration preserves existing entries.

Add exercises to your library first. Each takes one movement
focus (push, pull, legs, core, PT), one or more muscle groups, and one or more
training goals (power, strength, endurance, cardiovascular). The library goal filter matches
any selected goal. Each exercise stores its signed-in creator and
their display name at creation. Accounts without a display name are credited
as “Member” followed by their account ID.

At `/workouts/weekly-plan`, choose any date to view its Monday–Sunday week.
Use **Add** at the bottom of a day to assign exercises. Manual assignments stay on those dates when regenerating
the same week. Each new week starts empty. You can assign several lifts from
the same category to one strength day.
Choose a workout modality when generating the week. **Push / Pull / Legs**
rotates across three strength days. **Push / Pull / Legs / Glutes** adds a fourth
glute day. Each split starts with push and repeats across the strength days
in that week. **Full body (legs and glutes focus)** gives priority to two leg
and two glute slots, followed by a push and a pull. Day-specific assignments
stay in the workout even when they fall outside its focus.

The default **Full body** modality fills each empty strength category in order: push
(big muscles), push (small muscles), pull (big muscles), pull (small muscles),
legs, then two accessory slots. Each accessory slot draws a different exercise
from glutes, core or PT when the library allows. Big push work includes chest, or shoulders and
triceps together; big pull work includes lats or upper back; leg work without
quads that hits glutes or abductors counts as glutes. Random slots draw from
exercises tagged Strength (PT moves need no tag), favouring ones not yet used
that week. Each endurance day gets one Cardio exercise. The planner places your chosen
exercises first, then randomly fills open slots from your library according to
the selected modality. You can generate a week without choosing any exercises. Choose **Rest** in the exercise
picker to clear a date and keep it free during generation. Remove Rest to let
the generator use that date again, or add an exercise to train that day.

**Swap** trades two dates within the week, including their exercises and day types.
Select an exercise to switch or remove it. The same dialog opens from each day’s **Add** link.
**Lock in this week** sets the dated plan's days to locked, making them
available in the training log. Both screens edit the same dated plan.
Each planned date has one log per account. After **Save session**, use **Update log**
to edit the saved sets, exercises, training date, or notes. The log keeps its
original planned date and exercise snapshot when the weekly plan changes.

Each exercise starts with one blank set or the sets from its most recent log
on or before the workout date. Add sets as needed and clear any you skip.
Cardio sets record time and optional watts. A cardio exercise configured for
seconds uses seconds. Other cardio exercises use minutes.
The workout hostname opens today’s workout log using your browser’s local date.
On a rest day without a saved session, or before locking a plan, it opens the training log overview.

To activate the subdomain on the existing Heroku app, deploy the changes and run
`heroku domains:add workouts.torchsnuffers.com --app survivor-hham`. At the DNS
provider, create a CNAME named `workouts` pointing to the DNS target returned for
this specific hostname. Verify the domain with `heroku domains --app survivor-hham`
and its certificate with `heroku certs:auto --app survivor-hham`.
[Heroku custom domains](https://devcenter.heroku.com/articles/custom-domains) ·
[Certificate management](https://devcenter.heroku.com/articles/automated-certificate-management)

Run the workout route regression test against a disposable localhost database:

```sh
npm run build
TRAINING_TEST_DATABASE_URL=postgresql://localhost/postgres node --test tests/training.test.mjs
```
