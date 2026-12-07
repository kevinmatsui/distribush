# Distribution Engine — SPEC

## Product
An internal tool that gets attention for small online businesses the modern way: lots of native-looking short-form content, tested fast, with winners amplified through real creators. It runs as the marketing arm of Net's business factory: each factory business is a **workspace**. Later (out of scope here) it may be sold to other small brands alongside Collabr.

The weekly loop the product implements:
1. **Format radar:** find hooks, sounds and video/slideshow formats rising in a niche.
2. **Content factory:** turn product wedges + customer complaints + rising formats into scripts, slideshows, AI UGC video specs and mascot clip specs.
3. **Post & test:** schedule drafts across owned brand accounts, collect metrics at 2 h / 24 h / 72 h, remix winners, retire flops. *This is the core of the product.*
4. **Amplify:** brief micro-creators and clippers with winning formats; find public threads where people ask for what the product does.
5. **Measure:** tracking links, promo codes and conversion webhooks tie each post to clicks, signups and paying customers.

## Scope of this runner: Phases 1–3 (drafts only)
- **Phase 1 (T01–T14):** foundation, workspaces, AI layer, sources, complaint miner, format radar, angles, scripts, claims checker, video specs, approval queue.
- **Phase 2 (T15–T18):** calendar and posting packages, metrics ingestion, the test-loop engine, weekly digest.
- **Phase 3 (T19–T25):** creators and briefs, clipper program (ledger only), conversation finder, tracking and attribution, dashboard, multi-business support, launch hardening.

Out of scope: automatic posting to any platform, sending money, multi-tenant SaaS, billing, Collabr integration, public signup.

## Stack
- Next.js (App Router) + TypeScript, Tailwind, shadcn/ui
- Postgres + Drizzle ORM (local via Docker)
- Auth.js email magic link, restricted to an allowlist of owner/team emails (`ALLOWED_EMAILS`)
- Jobs: pg-boss for ingestion, AI generation, metric snapshots, digests
- AI: `lib/ai/` provider interface. First implementation: Anthropic Messages API. Versioned prompt templates in `lib/ai/prompts/`. Every call logs model, tokens and estimated cost to `ai_calls`; a per-workspace monthly cost cap (`AI_MONTHLY_CAP_USD`) blocks further calls when reached. Tests use a deterministic mock provider; CI never calls a live model.
- Video: `lib/video/` render-provider interface with a stub provider that outputs a storyboard JSON. Real AI-video vendors are added later by the owner.
- Data sources: `lib/sources/` adapter interface. Adapters: CSV/JSON import (any platform), Reddit official API, YouTube Data API. Others (TikTok, Instagram, licensed data vendors) are added by the owner later.
- Email: local Mailpit in dev; provider interface for prod.
- Tests: Vitest (unit), Playwright (e2e); CI on GitHub Actions.

## Core data model
`users` · `workspaces` (one per factory business; budget, kill rules JSON) · `brands` (workspace, voice, audience, mascot notes, banned claims) · `products` (workspace, name, wedge, url) · `sources` (workspace, adapter, config) · `signals` (raw post/thread/review: source, platform, url, text, metrics JSON, captured_at) · `complaints` (cluster label, examples, frequency, intensity, score) · `formats` (name, platform, structure, hook pattern, sound, example signals, weekly scores) · `angles` (product, complaint, format, rationale, rank) · `content_items` (angle, kind: script | slideshow | ugc_video | mascot_clip, body JSON, variant_of, status: idea | draft | needs_changes | approved | scheduled | posted | retired, disclosure JSON, claims_check JSON) · `assets` · `accounts` (owned brand handles: platform, handle, owned_by_brand=true) · `posts` (content_item, account, url, posted_at) · `metric_snapshots` (post, taken_at, views, likes, comments, shares, saves, avg_watch_s) · `experiments` (hypothesis, variants, result) · `creators` · `creator_briefs` · `clip_campaigns` · `clip_submissions` · `payout_ledger` (test only) · `threads` (conversation finder results, draft reply, status) · `tracking_links` · `promo_codes` · `conversions` · `ai_calls` · `audit_log`

## Security and compliance requirements (non-negotiable)
1. **No automatic outbound actions.** The app never posts, comments, messages, likes or follows on any external platform. Posting is done by a human outside the app; the app produces posting packages and records the URL afterwards. There is no posting adapter in this scope.
2. **Lawful data collection.** Data comes only from official APIs, licensed providers configured by the owner, or files the owner imports. Respect rate limits and platform terms. No logging in as users, no CAPTCHA or bot-detection bypass, no scraping behind logins.
3. **No fake engagement.** No features for buying followers/likes/views, bot comments, sockpuppet or undisclosed fake accounts. `accounts` are brand-owned handles only.
4. **Honest content.** Every content item carries disclosure fields. Approval is blocked while the claims checker flags: an AI presenter or synthetic person speaking as a real customer with a personal experience; a testimonial with no real source; a realistic synthetic person without an AI label; paid creator or clipper content without #ad / paid-partnership disclosure; product claims not in the brand's approved claims list.
5. **Money.** Creator and clipper payouts are ledger entries only. No code sends money. Any payment provider code stays in test mode.
6. **Authorization.** Every route checks the user is allowlisted and is a member of the workspace. Covered by tests.
7. **Webhooks** (conversions) are signature-verified and idempotent.
8. **Secrets** live in env only; never in the repo, logs, prompts sent to AI providers, or client bundles.
9. **AI cost cap** enforced server-side.

## Definition of done (every task)
Typecheck, lint, unit tests and e2e for the touched flow pass in CI; migrations included; AI features tested with the mock provider; no TODOs on the critical path; screenshots of UI changes in the PR.
