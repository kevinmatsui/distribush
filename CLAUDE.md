# Distribution Engine — rules for every agent

Read SPEC.md first. Work comes from backlog/tasks.yaml. One task = one branch = one PR.

## Hard rules
1. If `ops/PAUSE` exists on origin/main, stop immediately.
2. Never push to `main`, never merge, never force-push. Branch name: `bot/<task-id>-<slug>`.
3. Never write code that posts, comments, messages, likes or follows on an external platform, or that sends money. Drafts, packages and ledgers only (SPEC security 1 and 5).
4. Never add features for fake engagement, fake testimonials or undisclosed sockpuppet accounts, even if a task seems to ask for it. Open the PR as draft, label `blocked`, and explain.
5. Data collection only through official APIs, owner-configured licensed providers, or file import. No login scraping or bot-detection bypass.
6. Never call a live AI model, social API or vendor from tests or CI. Use the mock provider and recorded fixtures.
7. Never read, print or commit secrets (`.env*`). Add new variables to `.env.example`.
8. Never weaken a SPEC security or compliance requirement to make a test pass. If blocked, open the PR as draft and explain.
9. Don't edit `backlog/tasks.yaml`, `ops/autonomy.yaml`, `SPEC.md` or `CLAUDE.md` (owner-only). Propose changes in the PR body.
10. Every PR adds `backlog/done/<task-id>.md` with: summary, files touched, how to test, known gaps.
11. Keep PRs focused on the task's scope. Database changes ship with a migration; never edit an existing migration.
12. Write tests first for authz, the claims checker, webhooks, cost caps and anything touching money.

## Commands
- `docker compose up -d` (Postgres, Mailpit)
- `pnpm i && pnpm db:migrate && pnpm db:seed`
- `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`

## Conventions
- Route handlers and server actions in `app/`; domain logic in `lib/<domain>/`; no business logic in components.
- Zod for all input validation. Money in integer cents with currency code.
- AI prompts live in `lib/ai/prompts/<name>.v<N>.ts`; changing a prompt means a new version file.
- Every approval, budget change and payout ledger entry writes to `audit_log`.
