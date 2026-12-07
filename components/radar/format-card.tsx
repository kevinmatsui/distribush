import { FORMAT_TYPE_LABELS, type FormatType } from "@/lib/radar/cluster";
import type { RadarFormat } from "@/lib/radar/service";
import { SIGNAL_PLATFORM_LABELS, type SignalPlatform } from "@/lib/sources/fields";

export const platformLabel = (p: string) => SIGNAL_PLATFORM_LABELS[p as SignalPlatform] ?? p;
export const formatTypeLabel = (t: string) => FORMAT_TYPE_LABELS[t as FormatType] ?? t;

export function growthText(growth: number | null | undefined): string {
  if (growth === null || growth === undefined) return "New this week";
  const pct = Math.round(growth * 100);
  return `${pct > 0 ? "+" : ""}${pct}% week over week`;
}

export function perfText(perf: number | undefined): string {
  return `${(perf ?? 1).toFixed(1)}x baseline engagement`;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function Badge({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border px-2 py-0.5 text-xs">{children}</span>;
}

/** One rising format with its hook pattern, structure, sound and example posts. */
export function FormatCard({ format, headingId }: { format: RadarFormat; headingId: string }) {
  const c = format.current;
  return (
    <article aria-labelledby={headingId} className="grid gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1">
          <h3 id={headingId} className="font-medium">
            {format.name}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            <Badge>{platformLabel(format.platform)}</Badge>
            <Badge>{formatTypeLabel(format.formatType)}</Badge>
            {format.sound ? <Badge>Sound: {format.sound}</Badge> : null}
          </div>
        </div>
        <p className="text-right text-sm">
          <span className="block text-lg font-semibold tabular-nums" data-testid="format-score">
            {(c?.score ?? 0).toFixed(2)}
          </span>
          <span className="text-xs text-muted-foreground">score</span>
        </p>
      </div>
      <p className="text-sm" data-testid="format-stats">
        {growthText(c?.growth)} · {perfText(c?.perf)} · {fmt(c?.n ?? 0)} post(s) this week
      </p>
      <dl className="grid gap-1 text-sm sm:grid-cols-[8rem_1fr]">
        {format.hookPattern ? (
          <>
            <dt className="text-muted-foreground">Hook pattern</dt>
            <dd>{format.hookPattern}</dd>
          </>
        ) : null}
        {format.structure ? (
          <>
            <dt className="text-muted-foreground">Structure</dt>
            <dd>{format.structure}</dd>
          </>
        ) : null}
      </dl>
      {format.examples.length ? (
        <div>
          <h4 className="text-sm font-medium">Examples</h4>
          <ul className="mt-1 grid gap-1.5 text-sm">
            {format.examples.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="min-w-0 break-words">&ldquo;{e.hook || "(no text)"}&rdquo;</span>
                <span className="text-xs text-muted-foreground">
                  {[e.author, e.metrics.views !== undefined ? `${fmt(e.metrics.views)} views` : null].filter(Boolean).join(" · ")}
                </span>
                {/* Stored URLs are canonical http(s) only (lib/sources/normalize.ts). */}
                <a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className="text-xs underline underline-offset-2">
                  Open<span className="sr-only"> example {e.url}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}
