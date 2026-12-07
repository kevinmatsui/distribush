import Link from "next/link";
import { inputClass } from "@/components/settings/form-bits";
import { Button } from "@/components/ui/button";
import { COMPLAINT_SORT_LABELS, COMPLAINT_SORTS } from "@/lib/complaints/fields";
import type { ComplaintQuery } from "@/lib/complaints/query";
import { SIGNAL_PLATFORM_LABELS, SIGNAL_PLATFORMS } from "@/lib/sources/fields";

/** Sort and filter as a plain GET form: works without JavaScript and the URL is shareable. */
export function ComplaintFilters({ query, subjects }: { query: ComplaintQuery; subjects: string[] }) {
  return (
    <form method="get" action="/factory/complaints" role="search" aria-label="Sort and filter complaints" className="grid gap-3 sm:grid-cols-6 sm:items-end">
      <div className="grid gap-1.5 sm:col-span-2">
        <label htmlFor="complaints-q" className="text-sm font-medium">
          Search labels
        </label>
        <input id="complaints-q" name="q" type="search" defaultValue={query.q ?? ""} maxLength={100} className={inputClass} />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="complaints-subject" className="text-sm font-medium">
          Product or competitor
        </label>
        <select id="complaints-subject" name="subject" defaultValue={query.subject ?? ""} className={inputClass}>
          <option value="">All</option>
          {subjects.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="complaints-platform" className="text-sm font-medium">
          Platform
        </label>
        <select id="complaints-platform" name="platform" defaultValue={query.platform ?? ""} className={inputClass}>
          <option value="">All</option>
          {SIGNAL_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {SIGNAL_PLATFORM_LABELS[p]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="complaints-min" className="text-sm font-medium">
          Min. frequency
        </label>
        <input id="complaints-min" name="min" type="number" min={1} step={1} inputMode="numeric" defaultValue={query.minFrequency ?? ""} className={inputClass} />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="complaints-sort" className="text-sm font-medium">
          Sort by
        </label>
        <select id="complaints-sort" name="sort" defaultValue={query.sort} className={inputClass}>
          {COMPLAINT_SORTS.map((s) => (
            <option key={s} value={s}>
              {COMPLAINT_SORT_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex gap-2 sm:col-span-6">
        <Button type="submit" size="sm">
          Apply
        </Button>
        <Button asChild type="button" variant="outline" size="sm">
          <Link href="/factory/complaints">Reset</Link>
        </Button>
      </div>
    </form>
  );
}
