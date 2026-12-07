"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { previewImportAction, startImportAction } from "@/app/(app)/settings/sources/actions";
import { inputClass } from "@/components/settings/form-bits";
import { Button } from "@/components/ui/button";
import {
  FIELD_LABELS,
  IMPORT_MAX_BYTES,
  MAPPABLE_FIELDS,
  type MappableField,
  SIGNAL_PLATFORM_LABELS,
  SIGNAL_PLATFORMS,
  type SignalPlatform,
} from "@/lib/sources/fields";
import type { ImportPreview } from "@/lib/sources/service";

type Mapping = { columns: Record<MappableField, string | null>; defaultPlatform: SignalPlatform };
type File_ = { fileName: string; content: string };
type Message = { kind: "ok" | "error"; text: string } | null;

const NOT_MAPPED = "";
const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * CSV/JSON import with column mapping. Steps: choose a file (parsed on the server, mapping guessed from
 * the headers), adjust the mapping and preview, then import. The import itself runs as a background job.
 */
export function ImportWizard({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const ids = useId();
  const [file, setFile] = useState<File_ | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();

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
      const r = await previewImportAction(workspaceId, next);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setPreview(r.data);
      setMapping(r.data.mapping as Mapping);
    });
  }

  function refreshPreview(nextMapping: Mapping) {
    if (!file) return;
    setMessage(null);
    startTransition(async () => {
      const r = await previewImportAction(workspaceId, { ...file, mapping: nextMapping });
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setPreview(r.data);
    });
  }

  function setColumn(field: MappableField, column: string) {
    if (!mapping) return;
    const next = { ...mapping, columns: { ...mapping.columns, [field]: column === NOT_MAPPED ? null : column } };
    setMapping(next);
    if (next.columns.url) refreshPreview(next);
  }

  function setDefaultPlatform(p: SignalPlatform) {
    if (!mapping) return;
    const next = { ...mapping, defaultPlatform: p };
    setMapping(next);
    if (next.columns.url) refreshPreview(next);
  }

  function onImport() {
    if (!file || !mapping) return;
    setMessage(null);
    startTransition(async () => {
      const r = await startImportAction(workspaceId, { ...file, mapping });
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setMessage({
        kind: "ok",
        text: `Import queued: ${fmt(r.data.validRows)} row(s)${r.data.errorCount ? `, ${fmt(r.data.errorCount)} skipped` : ""}. Signals appear when the worker finishes.`,
      });
      setFile(null);
      setPreview(null);
      setMapping(null);
      router.refresh();
    });
  }

  const result = preview?.result;
  const canImport = !!mapping?.columns.url && !!result && result.validRows > 0 && !pending;

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <label htmlFor={`${ids}-file`} className="text-sm font-medium">
          CSV or JSON file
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
          Exports you own or are licensed to use (analytics exports, review exports, research sheets). Up to 2 MB, 10,000 rows.
        </p>
      </div>

      {/* One live region: progress, then the outcome. Errors use role=alert. */}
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
            <legend className="px-1 text-sm font-medium">Column mapping</legend>
            <p className="text-xs text-muted-foreground">
              {preview.fileName}: {preview.format.toUpperCase()}, {fmt(preview.totalRows)} row(s), {preview.columns.length} column(s). Only URL
              is required.
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              {MAPPABLE_FIELDS.map((f) => (
                <div key={f} className="grid gap-1.5">
                  <label htmlFor={`${ids}-map-${f}`} className="text-sm font-medium">
                    {FIELD_LABELS[f]} column
                  </label>
                  <select
                    id={`${ids}-map-${f}`}
                    value={mapping.columns[f] ?? NOT_MAPPED}
                    onChange={(e) => setColumn(f, e.target.value)}
                    aria-invalid={f === "url" && !mapping.columns.url ? true : undefined}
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
              <div className="grid gap-1.5">
                <label htmlFor={`${ids}-default-platform`} className="text-sm font-medium">
                  Default platform
                </label>
                <select
                  id={`${ids}-default-platform`}
                  value={mapping.defaultPlatform}
                  onChange={(e) => setDefaultPlatform(e.target.value as SignalPlatform)}
                  aria-describedby={`${ids}-default-platform-hint`}
                  className={inputClass}
                >
                  {SIGNAL_PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {SIGNAL_PLATFORM_LABELS[p]}
                    </option>
                  ))}
                </select>
                <p id={`${ids}-default-platform-hint`} className="text-xs text-muted-foreground">
                  Used when the platform column is not mapped or blank.
                </p>
              </div>
            </div>
            {!mapping.columns.url ? (
              <p role="alert" className="text-sm text-destructive">
                Choose the URL column. Signals are deduplicated by URL.
              </p>
            ) : null}
          </fieldset>

          {result && mapping.columns.url ? (
            <section aria-labelledby={`${ids}-preview`} className="grid gap-3">
              <h3 id={`${ids}-preview`} className="text-sm font-medium">
                Preview
              </h3>
              <p className="text-sm" data-testid="import-summary">
                {fmt(result.validRows)} of {fmt(preview.totalRows)} row(s) will import
                {result.duplicateRows ? `, ${fmt(result.duplicateRows)} duplicate URL(s) merged` : ""}
                {result.errorCount ? `, ${fmt(result.errorCount)} skipped` : ""}.
              </p>
              {result.sample.length ? (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">First rows as they will be stored</caption>
                    <thead className="bg-muted text-xs">
                      <tr>
                        <th scope="col" className="px-2 py-1.5">Platform</th>
                        <th scope="col" className="px-2 py-1.5">URL</th>
                        <th scope="col" className="px-2 py-1.5">Text</th>
                        <th scope="col" className="px-2 py-1.5">Metrics</th>
                        <th scope="col" className="px-2 py-1.5">Posted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.sample.map((s) => (
                        <tr key={s.url} className="border-t align-top">
                          <td className="px-2 py-1.5">{SIGNAL_PLATFORM_LABELS[s.platform as SignalPlatform] ?? s.platform}</td>
                          <td className="max-w-48 break-all px-2 py-1.5">{s.url}</td>
                          <td className="max-w-72 px-2 py-1.5">{s.text || <span className="text-muted-foreground">(none)</span>}</td>
                          <td className="whitespace-nowrap px-2 py-1.5">
                            {Object.entries(s.metrics)
                              .map(([k, v]) => `${k} ${fmt(v)}`)
                              .join(", ") || "-"}
                          </td>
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
                        Row {e.row} ({FIELD_LABELS[e.field]}): {e.message}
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
              {result && result.validRows ? `Import ${fmt(result.validRows)} row(s)` : "Import"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
