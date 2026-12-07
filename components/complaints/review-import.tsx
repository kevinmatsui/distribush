"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { previewReviewImportAction, startReviewImportAction } from "@/app/(app)/factory/complaints/actions";
import { inputClass } from "@/components/settings/form-bits";
import { Button } from "@/components/ui/button";
import { REVIEW_FIELD_LABELS, REVIEW_FIELDS, REVIEW_PLATFORMS, type ReviewField, type ReviewPlatform, SUBJECT_MAX } from "@/lib/complaints/fields";
import type { ReviewImportPreview } from "@/lib/complaints/service";
import { IMPORT_MAX_BYTES, SIGNAL_PLATFORM_LABELS } from "@/lib/sources/fields";

type Mapping = { columns: Record<ReviewField, string | null>; platform: ReviewPlatform; subject: string };
type File_ = { fileName: string; content: string };
type Message = { kind: "ok" | "error"; text: string } | null;

const NOT_MAPPED = "";
const fmt = (n: number) => n.toLocaleString("en-US");
const PREVIEW_DELAY_MS = 350;

/**
 * Import a review export (App Store, Google Play, G2, Trustpilot or any review CSV/JSON). Steps: choose a
 * file (mapping guessed on the server), name the product or competitor, adjust columns, preview, import.
 * The import runs as a background job.
 */
export function ReviewImport({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const ids = useId();
  const [file, setFile] = useState<File_ | null>(null);
  const [preview, setPreview] = useState<ReviewImportPreview | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();
  // Skip the debounced refresh for the mapping that came back with the first preview.
  const lastPreviewed = useRef<string>("");

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    setPreview(null);
    setMapping(null);
    setMessage(null);
    setFile(null);
    if (!f) return;
    if (f.size > IMPORT_MAX_BYTES) {
      setMessage({ kind: "error", text: `That file is larger than ${IMPORT_MAX_BYTES / 1024 / 1024} MB.` });
      return;
    }
    const next = { fileName: f.name, content: await f.text() };
    setFile(next);
    startTransition(async () => {
      const r = await previewReviewImportAction(workspaceId, next);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      const m = r.data.mapping as Mapping;
      lastPreviewed.current = JSON.stringify(m);
      setPreview(r.data);
      setMapping(m);
    });
  }

  // Re-preview after the owner stops changing the mapping (typing the subject, picking columns).
  useEffect(() => {
    if (!file || !mapping) return;
    const key = JSON.stringify(mapping);
    if (key === lastPreviewed.current) return;
    const t = setTimeout(() => {
      lastPreviewed.current = key;
      startTransition(async () => {
        const r = await previewReviewImportAction(workspaceId, { ...file, mapping });
        if (!r.ok) return setMessage({ kind: "error", text: r.error });
        setMessage(null);
        setPreview(r.data);
      });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(t);
  }, [file, mapping, workspaceId]);

  function setColumn(field: ReviewField, column: string) {
    setMapping((m) => (m ? { ...m, columns: { ...m.columns, [field]: column === NOT_MAPPED ? null : column } } : m));
  }

  function onImport() {
    if (!file || !mapping) return;
    setMessage(null);
    startTransition(async () => {
      const r = await startReviewImportAction(workspaceId, { ...file, mapping });
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setMessage({
        kind: "ok",
        text: `Import queued: ${fmt(r.data.validRows)} review(s)${r.data.errorCount ? `, ${fmt(r.data.errorCount)} skipped` : ""}. Reviews appear when the worker finishes.`,
      });
      setFile(null);
      setPreview(null);
      setMapping(null);
      router.refresh();
    });
  }

  const result = preview?.result ?? null;
  const upToDate = !!mapping && JSON.stringify(mapping) === lastPreviewed.current;
  const canImport = !!result && result.validRows > 0 && upToDate && !pending;

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <label htmlFor={`${ids}-file`} className="text-sm font-medium">
          Review export (CSV or JSON)
        </label>
        <input
          id={`${ids}-file`}
          type="file"
          accept=".csv,.json,.tsv,.txt,text/csv,application/json"
          onChange={onFile}
          aria-describedby={`${ids}-file-hint`}
          className="text-sm file:mr-3 file:rounded-md file:border file:bg-background file:px-3 file:py-1.5 file:text-sm"
        />
        <p id={`${ids}-file-hint`} className="text-xs text-muted-foreground">
          Exports you own or are licensed to use: App Store, Google Play, G2, Trustpilot or any review sheet. Up to 2 MB, 10,000 rows.
        </p>
      </div>

      {message?.kind === "error" && !pending ? (
        <p role="alert" className="text-sm text-destructive">
          {message.text}
        </p>
      ) : (
        <p role="status" className={pending ? "text-sm text-muted-foreground" : "text-sm"}>
          {pending ? "Working…" : (message?.text ?? "")}
        </p>
      )}

      {preview && mapping ? (
        <>
          <fieldset className="grid gap-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Reviews and columns</legend>
            <p className="text-xs text-muted-foreground">
              {preview.fileName}: {preview.format.toUpperCase()}, {fmt(preview.totalRows)} row(s), {preview.columns.length} column(s).
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <label htmlFor={`${ids}-subject`} className="text-sm font-medium">
                  Product or competitor
                </label>
                <input
                  id={`${ids}-subject`}
                  value={mapping.subject}
                  maxLength={SUBJECT_MAX}
                  onChange={(e) => setMapping({ ...mapping, subject: e.target.value })}
                  aria-describedby={`${ids}-subject-hint`}
                  aria-invalid={!mapping.subject.trim() && !mapping.columns.subject ? true : undefined}
                  className={inputClass}
                />
                <p id={`${ids}-subject-hint`} className="text-xs text-muted-foreground">
                  What these reviews are about. Used when no product column is mapped or a cell is blank.
                </p>
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={`${ids}-platform`} className="text-sm font-medium">
                  Review site
                </label>
                <select
                  id={`${ids}-platform`}
                  value={mapping.platform}
                  onChange={(e) => setMapping({ ...mapping, platform: e.target.value as ReviewPlatform })}
                  className={inputClass}
                >
                  {REVIEW_PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {SIGNAL_PLATFORM_LABELS[p]}
                    </option>
                  ))}
                </select>
              </div>
              {REVIEW_FIELDS.map((f) => (
                <div key={f} className="grid gap-1.5">
                  <label htmlFor={`${ids}-map-${f}`} className="text-sm font-medium">
                    {REVIEW_FIELD_LABELS[f]} column
                  </label>
                  <select
                    id={`${ids}-map-${f}`}
                    value={mapping.columns[f] ?? NOT_MAPPED}
                    onChange={(e) => setColumn(f, e.target.value)}
                    className={inputClass}
                  >
                    <option value={NOT_MAPPED}>Not mapped</option>
                    {preview.columns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            {preview.mappingError ? (
              <p role="alert" className="text-sm text-destructive">
                {preview.mappingError}
              </p>
            ) : null}
          </fieldset>

          {result ? (
            <section aria-labelledby={`${ids}-preview`} className="grid gap-3">
              <h3 id={`${ids}-preview`} className="text-sm font-medium">
                Preview
              </h3>
              <p className="text-sm" data-testid="review-import-summary">
                {fmt(result.validRows)} of {fmt(preview.totalRows)} review(s) will import
                {result.duplicateRows ? `, ${fmt(result.duplicateRows)} duplicate(s) merged` : ""}
                {result.errorCount ? `, ${fmt(result.errorCount)} skipped` : ""}.
              </p>
              {result.sample.length ? (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">First reviews as they will be stored</caption>
                    <thead className="bg-muted text-xs">
                      <tr>
                        <th scope="col" className="px-2 py-1.5">About</th>
                        <th scope="col" className="px-2 py-1.5">Rating</th>
                        <th scope="col" className="px-2 py-1.5">Review</th>
                        <th scope="col" className="px-2 py-1.5">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.sample.map((s, i) => (
                        <tr key={i} className="border-t align-top">
                          <td className="px-2 py-1.5">{s.subject}</td>
                          <td className="whitespace-nowrap px-2 py-1.5">{s.rating === null ? "-" : `${s.rating}/5`}</td>
                          <td className="max-w-80 whitespace-pre-line px-2 py-1.5">{s.text}</td>
                          <td className="whitespace-nowrap px-2 py-1.5">{s.postedAt ? s.postedAt.slice(0, 10) : "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {result.errors.length ? (
                <div>
                  <h4 className="text-sm font-medium">Skipped rows</h4>
                  <ul className="mt-1 list-disc pl-5 text-sm text-muted-foreground">
                    {result.errors.map((e) => (
                      <li key={`${e.row}-${e.field}`}>
                        Row {e.row} ({REVIEW_FIELD_LABELS[e.field]}): {e.message}
                      </li>
                    ))}
                    {result.errorCount > result.errors.length ? <li>…and {fmt(result.errorCount - result.errors.length)} more</li> : null}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          <div>
            <Button type="button" onClick={onImport} disabled={!canImport}>
              {result && result.validRows ? `Import ${fmt(result.validRows)} review(s)` : "Import"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
