import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

/**
 * Idempotent demo seed: one clearly fake workspace. Every row has a fixed id and is inserted
 * with ON CONFLICT DO NOTHING, so running the seed twice never duplicates anything.
 * All names, handles and URLs are fictional (example.com / .test domains).
 */
export const SEED_IDS = {
  user: "00000000-0000-4000-8000-000000000001",
  workspace: "10000000-0000-4000-8000-000000000001",
  brand: "20000000-0000-4000-8000-000000000001",
  product: "30000000-0000-4000-8000-000000000001",
  account: "40000000-0000-4000-8000-000000000001",
  source: "50000000-0000-4000-8000-000000000001",
  signals: [
    "60000000-0000-4000-8000-000000000001",
    "60000000-0000-4000-8000-000000000002",
    "60000000-0000-4000-8000-000000000003",
  ],
  complaints: ["70000000-0000-4000-8000-000000000001", "70000000-0000-4000-8000-000000000002"],
  formats: ["80000000-0000-4000-8000-000000000001", "80000000-0000-4000-8000-000000000002"],
  angle: "90000000-0000-4000-8000-000000000001",
  contentItem: "a0000000-0000-4000-8000-000000000001",
} as const;

export const SEED_WORKSPACE_SLUG = "demo-fake-co";

type Db = PostgresJsDatabase<typeof schema>;

export async function seedDemo(db: Db) {
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.users)
      .values({ id: SEED_IDS.user, email: "demo-owner@example.com", name: "Demo Owner (fake)" })
      .onConflictDoNothing();

    await tx
      .insert(schema.workspaces)
      .values({
        id: SEED_IDS.workspace,
        name: "Fake Co (demo)",
        slug: SEED_WORKSPACE_SLUG,
        monthlyBudgetCents: 50_000,
        currency: "USD",
        killRules: { no_paying_customer_days: 30 },
        testLoopRules: { winner_multiple: 2, flop_multiple: 0.5 },
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.workspaceMembers)
      .values({ workspaceId: SEED_IDS.workspace, userId: SEED_IDS.user, role: "owner" })
      .onConflictDoNothing();

    await tx
      .insert(schema.brands)
      .values({
        id: SEED_IDS.brand,
        workspaceId: SEED_IDS.workspace,
        name: "Fake Co",
        voice: "Plain-spoken, a little dry, never hypey.",
        audience: "Freelancers who hate invoicing.",
        mascotNotes: "Paperclip mascot named Clippy-not-that-one; always labeled as animated.",
        approvedClaims: ["Sends invoice reminders automatically", "Free for up to 5 clients"],
        bannedClaims: ["Guaranteed to get you paid", "Used by 1 million freelancers"],
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.products)
      .values({
        id: SEED_IDS.product,
        workspaceId: SEED_IDS.workspace,
        brandId: SEED_IDS.brand,
        name: "Fake Invoicer",
        wedge: "Chases late invoices so you don't have to.",
        url: "https://fake-co.example.com",
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.accounts)
      .values({
        id: SEED_IDS.account,
        workspaceId: SEED_IDS.workspace,
        brandId: SEED_IDS.brand,
        platform: "tiktok",
        handle: "@fakeco.demo",
        ownedByBrand: true,
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.sources)
      .values({
        id: SEED_IDS.source,
        workspaceId: SEED_IDS.workspace,
        adapter: "csv_import",
        name: "Demo CSV import",
        config: { mapping: { url: "url", text: "text", views: "views" } },
      })
      .onConflictDoNothing();

    const signalRows = [
      { text: "POV: it's day 47 of waiting for a client to pay you", views: 120_000, likes: 9_000, shares: 800 },
      { text: "3 invoicing mistakes I made as a new freelancer (slideshow)", views: 45_000, likes: 2_100, shares: 300 },
      { text: "Why does every invoicing app charge per client??", views: 8_000, likes: 400, shares: 20 },
    ];
    await tx
      .insert(schema.signals)
      .values(
        signalRows.map((s, i) => ({
          id: SEED_IDS.signals[i]!,
          workspaceId: SEED_IDS.workspace,
          sourceId: SEED_IDS.source,
          platform: "tiktok" as const,
          url: `https://signals.example.com/demo/${i + 1}`,
          text: s.text,
          metrics: { views: s.views, likes: s.likes, shares: s.shares },
          postedAt: new Date("2026-01-05T12:00:00Z"),
        })),
      )
      .onConflictDoNothing();

    await tx
      .insert(schema.complaints)
      .values([
        {
          id: SEED_IDS.complaints[0],
          workspaceId: SEED_IDS.workspace,
          productId: SEED_IDS.product,
          subject: "Competitor A (fake)",
          clusterLabel: "Chasing late payments is awkward",
          examples: ["I hate emailing clients about money", "day 47 of waiting"],
          exampleSignalIds: [SEED_IDS.signals[0]],
          frequency: 12,
          intensity: 0.8,
          score: 12 * 0.8,
        },
        {
          id: SEED_IDS.complaints[1],
          workspaceId: SEED_IDS.workspace,
          productId: SEED_IDS.product,
          subject: "Competitor B (fake)",
          clusterLabel: "Per-client pricing feels unfair",
          examples: ["why charge per client??"],
          exampleSignalIds: [SEED_IDS.signals[2]],
          frequency: 5,
          intensity: 0.5,
          score: 5 * 0.5,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(schema.formats)
      .values([
        {
          id: SEED_IDS.formats[0],
          workspaceId: SEED_IDS.workspace,
          name: "POV day-count",
          platform: "tiktok",
          formatType: "pov",
          structure: "POV caption over a single reaction shot, text counts days",
          hookPattern: "POV: it's day {n} of {pain}",
          exampleSignalIds: [SEED_IDS.signals[0]],
          weeklyScores: [{ week: "2026-W01", score: 1.8, growth: 0.4 }],
          currentScore: 1.8,
        },
        {
          id: SEED_IDS.formats[1],
          workspaceId: SEED_IDS.workspace,
          name: "Mistakes listicle slideshow",
          platform: "tiktok",
          formatType: "slideshow",
          structure: "Hook slide, 3 mistake slides, CTA slide",
          hookPattern: "{n} {topic} mistakes I made as a {persona}",
          exampleSignalIds: [SEED_IDS.signals[1]],
          weeklyScores: [{ week: "2026-W01", score: 1.2, growth: 0.1 }],
          currentScore: 1.2,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(schema.angles)
      .values({
        id: SEED_IDS.angle,
        workspaceId: SEED_IDS.workspace,
        productId: SEED_IDS.product,
        complaintId: SEED_IDS.complaints[0],
        formatId: SEED_IDS.formats[0],
        hookIdea: "POV: day 47 of waiting... or day 1 with auto-reminders",
        rationale: "Top complaint (awkward chasing) in the top rising format (POV day-count).",
        rank: 1,
        status: "starred",
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.contentItems)
      .values({
        id: SEED_IDS.contentItem,
        workspaceId: SEED_IDS.workspace,
        angleId: SEED_IDS.angle,
        kind: "script",
        title: "POV day 47",
        body: {
          hook: "POV: it's day 47 of waiting for a client to pay you",
          beats: ["Stare at inbox", "Cut to: reminder sent automatically", "Payment notification"],
          cta: "Fake Invoicer sends invoice reminders automatically. Free for up to 5 clients.",
          onScreenText: ["day 47", "day 1 with reminders"],
        },
        status: "draft",
        disclosure: { aiGenerated: false, paidPartnership: false },
        createdBy: SEED_IDS.user,
      })
      .onConflictDoNothing();
  });
}
