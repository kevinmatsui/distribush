export const meta = {
  name: 'build-next',
  description: 'Autorunner: fix PRs that need fixes, build the next ready backlog tasks in parallel, run two independent reviews per PR, label results',
  phases: ['Gate', 'Fix', 'Pick', 'Build', 'Review', 'Label'],
}

// Run: /build-next            (defaults)
//      /build-next {"max_parallel": 2}
const maxParallel = (args && args.max_parallel) || 2

phase('Gate')
const gate = await agent(
  `Read ops/autonomy.yaml and check whether ops/PAUSE exists on the default branch (git fetch origin main first; check origin/main).
List open PRs labeled bot: gh pr list --label bot --state open --json number,labels,isDraft.
Return paused, the configured caps, and the PR numbers that carry the label needs-fix.`,
  {
    label: 'gate',
    schema: {
      type: 'object',
      required: ['paused', 'open_bot_prs', 'max_open_bot_prs', 'needs_fix'],
      properties: {
        paused: { type: 'boolean' },
        open_bot_prs: { type: 'integer' },
        max_open_bot_prs: { type: 'integer' },
        needs_fix: { type: 'array', items: { type: 'integer' } },
      },
    },
  },
)
if (gate.paused) return { status: 'paused' }

const reviewSchema = {
  type: 'object',
  required: ['verdict', 'score', 'blocking'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    score: { type: 'number' },
    blocking: { type: 'array', items: { type: 'object' } },
    nits: { type: 'array', items: { type: 'string' } },
    criteria_unmet: { type: 'array', items: { type: 'string' } },
  },
}

const reviewPair = pr =>
  parallel([
    () => agent(`Act as the reviewer in .claude/agents/reviewer.md. Focus: security. Review PR #${pr}.`, { label: `review-sec:#${pr}`, schema: reviewSchema }),
    () => agent(`Act as the reviewer in .claude/agents/reviewer.md. Focus: correctness. Review PR #${pr}.`, { label: `review-cor:#${pr}`, schema: reviewSchema }),
  ])

// 1) Existing PRs that need fixes come first, so the backlog doesn't pile up.
phase('Fix')
const fixed = await pipeline(gate.needs_fix, pr =>
  agent(`Act as the fixer in .claude/agents/fixer.md for PR #${pr}.`, {
    label: `fix:#${pr}`,
    schema: { type: 'object', required: ['status', 'pr'], properties: { status: { type: 'string' }, pr: { type: 'integer' }, notes: { type: 'string' } } },
  }),
)
const refixed = fixed.filter(f => f && f.status === 'fixed').map(f => f.pr)

// 2) Pick new tasks only if there's room.
phase('Pick')
const room = Math.max(0, Math.min(maxParallel, gate.max_open_bot_prs - gate.open_bot_prs))
let picked = { tasks: [] }
if (room > 0) {
  picked = await agent(
    `Read backlog/tasks.yaml. A task is done if backlog/done/<id>.md exists on origin/main. A task is in progress if an open PR title starts with "<id>:".
Return up to ${room} tasks that are not done, not in progress, and whose deps are all done, in backlog order.
Prefer tasks that touch different areas so parallel PRs won't conflict.`,
    {
      label: 'pick',
      schema: {
        type: 'object',
        required: ['tasks'],
        properties: { tasks: { type: 'array', items: { type: 'object', required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } } } },
      },
    },
  )
}

phase('Build')
const built = await pipeline(picked.tasks, t =>
  agent(`Act as the builder in .claude/agents/builder.md. Task ${t.id}: ${t.title}. Read its accept criteria in backlog/tasks.yaml.`, {
    label: `build:${t.id}`,
    schema: { type: 'object', required: ['status'], properties: { status: { type: 'string' }, pr: { type: 'integer' } } },
  }),
)
const newPrs = built.filter(b => b && b.pr && b.status === 'opened').map(b => b.pr)

phase('Review')
const toReview = [...refixed, ...newPrs]
const reviews = await pipeline(toReview, pr => reviewPair(pr))

phase('Label')
const labeled = await pipeline(
  toReview.map((pr, i) => ({ pr, pair: reviews.at(i) })),
  ({ pr, pair }) =>
    agent(
      `PR #${pr} got two reviews: ${JSON.stringify(pair)}.
Post them as one PR comment (security first, then correctness), formatted as readable markdown.
If both verdicts are "pass": remove label needs-fix if present, add label review-passed.
Otherwise: remove review-passed if present, add label needs-fix. If this PR has already been through 3 fix rounds (count prior reviewer comments), instead add label blocked and comment what a human needs to decide.
Return what you did.`,
      { label: `label:#${pr}`, schema: { type: 'object', required: ['action'], properties: { action: { type: 'string' } } } },
    ),
)

return { fixed: refixed, opened: newPrs, picked: picked.tasks.map(t => t.id), labeled }
