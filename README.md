# Distribution Engine autorunner (Phases 1–3) — repo: kevinmatsui/distribush

Claude builds the Distribution Engine task by task from `backlog/tasks.yaml` (25 tasks). See SPEC.md for what it is. Each run of `/build-next`:

1. **Gate:** stops if `ops/PAUSE` exists or too many bot PRs are open.
2. **Fix:** PRs labeled `needs-fix` are fixed first.
3. **Pick:** the next tasks whose dependencies are merged (up to 2 in parallel).
4. **Build:** each task in its own worktree: tests first, implement, PR.
5. **Review:** two independent read-only reviewers per PR (security + correctness).
6. **Label:** `review-passed`, `needs-fix` (fixed next round), or `blocked` after 3 rounds (needs you).

Merging happens only through the `auto-merge` GitHub Action, gated by `ops/autonomy.yaml` (level 1: everything except `security-sensitive` merges itself) and green CI.

## On / off
- **ON:** the "Distribution Engine autorunner" scheduled task is enabled and `ops/PAUSE` does not exist. Each hourly run builds in rounds until usage runs out or nothing is left; the next run continues from the PRs and `backlog/done/`.
- **Pause:** create `ops/PAUSE` on main (any content). Runs exit immediately and auto-merge stops. Delete it to resume.
- **Hard stop:** disable the scheduled task in claude.ai.

## One-time setup (you)
1. Repo settings → General: enable **Allow auto-merge**.
2. Branch protection on `main`: require a PR, require status check `ci`, block direct pushes.
3. Secret `AUTOMERGE_TOKEN`: fine-grained token for this repo only (Contents + Pull requests: read/write). Without it nothing auto-merges and the runner stalls after ~4 PRs.
4. Make sure the Claude GitHub app has access to this repo.

## Your recurring job (~15 min/day)
- Merge `security-sensitive` PRs (auth, claims checker, webhooks, tracking links, payout ledger) after reading the review comment.
- Answer anything labeled `blocked`.

## Things only you can do (LAUNCH.md will list them all)
- API apps and keys: Anthropic, Reddit, YouTube; later TikTok/Instagram analytics access or a licensed data vendor.
- An AI-video vendor account if you want real renders.
- Hosting, domain, email provider.
- Have the disclosure wording (AI labels, #ad) reviewed before using it at scale.

## Development

Requirements: Node 22, pnpm 10, Docker.

```bash
cp .env.example .env.local        # fill in values; never commit it
docker compose up -d              # Postgres on :5432, Mailpit on :1025 (SMTP) / :8025 (web UI)
pnpm i && pnpm db:migrate && pnpm db:seed
pnpm dev                          # app on http://localhost:3000
pnpm worker                       # pg-boss job worker (separate terminal)
```

Checks (the same ones CI runs):

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm e2e
```

- `pnpm test` runs Vitest unit tests. Tests that need Postgres run when `DATABASE_URL` is set.
- `pnpm e2e` runs Playwright; it starts a dev server on :3100 (CI builds and runs the production server).
- `pnpm db:generate` creates a new Drizzle migration from `lib/db/schema.ts`. Never edit an existing migration.

Layout: route handlers and server actions in `app/`, domain logic in `lib/<domain>/`, UI primitives (shadcn) in `components/ui/`, background jobs declared in `lib/jobs/registry.ts` and run by `worker/index.ts`.
