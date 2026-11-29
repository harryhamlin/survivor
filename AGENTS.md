# Repository Guidelines

## Project Structure

This React Router application serves the Survivor fantasy game, the workout tracker at `/workouts`, and the Copenhagen guide at `/copenhagen`. Register URLs in `app/routes.ts` and put their loaders, actions, and page components in `app/routes/`. Shared game components live in `app/components/`. Workout generation and persistence live in `app/training/`, and Copenhagen data and UI live in `app/copenhagen/`.

On the weekly plan (`training-weekly-plan.tsx`) and log (`training-record.tsx`) pages, exercise names are buttons that open a `<dialog>` for switching or removing that exercise; keep the two pages consistent. On the log page, render the dialog outside the main session `<Form>`, since a form can't be nested inside another. The weekly plan moves between weeks with Previous, Current, and Next week links that set `?week=`. The Current week link drops the parameter so the page uses the viewer's local date.

Keep PostgreSQL schema changes in `db/schema.sql` for the game and accounts or `db/workouts.sql` for training. Put static assets in `public/`, which includes fonts and contestant headshots.

## Build and Development

- `npm ci` installs dependencies from the lockfile. The Docker build uses Node 24.
- `npm run db:migrate` applies the schemas. Set `DATABASE_URL` to your local PostgreSQL database first.
- `npm run dev` starts the development server at `http://localhost:5173`.
- `npm run typecheck` generates route types and checks strict TypeScript.
- `npm run build` produces client and server bundles. Use `npm start` to serve them locally.

## Coding Style

Use two-space indentation and match the surrounding file’s formatting. Name shared React components in PascalCase and route files in kebab-case, such as `training-weekly-plan.tsx`. Keep database access and secrets in `.server.ts` modules. For typed routes, import `Route` from the generated `./+types/` module. The project uses Tailwind CSS and feature stylesheets. There is no configured lint or formatter script.

## Testing

Use Node’s built-in test runner. Name suites `tests/<feature>.test.mjs` or `.test.cjs` to match their module format. Run a focused suite with `node --test tests/scoring.test.cjs`.

For the full suite, point `SECURITY_TEST_DATABASE_URL`, `EXTRA_PICK_TEST_DATABASE_URL`, and `TRAINING_TEST_DATABASE_URL` at a disposable PostgreSQL database on `localhost`. Run `npm run build` followed by `node --test tests/*.test.*`. The training suite exercises the built routes. For security checks alone, run `npm run test:security`.

## Commits and Pull Requests

Recent commits use short, lowercase summaries such as `added day swapping`. Name the behavior changed. In a pull request, describe the user-visible effect and list the checks you ran. Link a related issue when available, include a screenshot for layout changes, and call out any schema changes.
