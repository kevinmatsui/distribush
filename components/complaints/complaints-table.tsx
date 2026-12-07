import type { ComplaintSort } from "@/lib/complaints/fields";
import type { ComplaintsOverview } from "@/lib/complaints/service";
import { SIGNAL_PLATFORM_LABELS, type SignalPlatform } from "@/lib/sources/fields";

const platformLabel = (p: string) => SIGNAL_PLATFORM_LABELS[p as SignalPlatform] ?? p;
const num = (n: number, digits = 2) => n.toLocaleString("en-US", { maximumFractionDigits: digits });

const SORT_COLUMN: Partial<Record<ComplaintSort, string>> = { score: "score", frequency: "frequency", intensity: "intensity", label: "label" };

/** Complaint clusters: label and subject, score = frequency x intensity, short example quotes with their source. */
export function ComplaintsTable({ complaints, sort }: { complaints: ComplaintsOverview["complaints"]; sort: ComplaintSort }) {
  const ariaSort = (col: string) => (SORT_COLUMN[sort] === col ? (col === "label" ? "ascending" : "descending") : undefined);
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Complaint clusters</caption>
        <thead className="bg-muted text-xs">
          <tr>
            <th scope="col" className="px-2 py-1.5" aria-sort={ariaSort("label")}>
              Complaint
            </th>
            <th scope="col" className="px-2 py-1.5 text-right" aria-sort={ariaSort("score")}>
              Score
            </th>
            <th scope="col" className="px-2 py-1.5 text-right" aria-sort={ariaSort("frequency")}>
              Frequency
            </th>
            <th scope="col" className="px-2 py-1.5 text-right" aria-sort={ariaSort("intensity")}>
              Intensity
            </th>
            <th scope="col" className="px-2 py-1.5">
              Example quotes
            </th>
            <th scope="col" className="px-2 py-1.5">
              Platforms
            </th>
          </tr>
        </thead>
        <tbody>
          {complaints.map((c) => (
            <tr key={c.id} className="border-t align-top" data-testid="complaint-row">
              <th scope="row" className="min-w-40 px-2 py-2 font-medium">
                {c.label}
                <span className="block text-xs font-normal text-muted-foreground">{c.subject || "General"}</span>
              </th>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{num(c.score)}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{c.frequency.toLocaleString("en-US")}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{num(c.intensity)}</td>
              <td className="min-w-64 px-2 py-2">
                {c.examples.length ? (
                  <ul className="grid gap-1">
                    {c.examples.map((e, i) => (
                      <li key={i}>
                        <q>{e.quote}</q>{" "}
                        {e.url ? (
                          <a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className="whitespace-nowrap text-xs underline underline-offset-2">
                            {e.platform ? platformLabel(e.platform) : "Source"}
                            <span className="sr-only"> source for this quote</span>
                          </a>
                        ) : e.platform ? (
                          <span className="whitespace-nowrap text-xs text-muted-foreground">({platformLabel(e.platform)})</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-muted-foreground">No verbatim quote</span>
                )}
              </td>
              <td className="px-2 py-2 text-xs">{c.platforms.map(platformLabel).join(", ") || "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
