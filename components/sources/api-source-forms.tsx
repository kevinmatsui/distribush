"use client";

import { useActionState } from "react";
import { createRedditSourceAction, createYoutubeSourceAction } from "@/app/(app)/settings/sources/actions";
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from "@/components/settings/form-bits";
import { idleState } from "@/lib/workspaces/form-state";

function NotConfigured({ missing }: { missing: string[] }) {
  if (!missing.length) return null;
  return (
    <p role="note" className="rounded-md border bg-muted px-3 py-2 text-sm">
      Not configured on this server yet. Set {missing.join(", ")} in the server environment to run it. You can still save the source.
    </p>
  );
}

export function RedditSourceForm({ workspaceId, missing }: { workspaceId: string; missing: string[] }) {
  const [state, action] = useActionState(createRedditSourceAction, idleState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} aria-label="Add a Reddit source" className="grid gap-3" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <NotConfigured missing={missing} />
      <div key={state.submission} className="grid gap-3 sm:grid-cols-2">
        <Field id="reddit-name" label="Name" errors={err.name}>
          {(a) => <input {...a} name="name" required maxLength={120} defaultValue={valueOf(state, "name", "")} className={inputClass} />}
        </Field>
        <Field id="reddit-subreddits" label="Subreddits" hint="Comma or line separated, e.g. freelance, smallbusiness" errors={err.subreddits}>
          {(a) => <textarea {...a} name="subreddits" rows={2} defaultValue={valueOf(state, "subreddits", "")} className={inputClass} />}
        </Field>
        <Field id="reddit-keywords" label="Keywords" hint="One search per line. Leave empty to read the newest posts." errors={err.keywords}>
          {(a) => <textarea {...a} name="keywords" rows={2} defaultValue={valueOf(state, "keywords", "")} className={inputClass} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="reddit-sort" label="Sort" errors={err.sort}>
            {(a) => (
              <select {...a} name="sort" defaultValue={valueOf(state, "sort", "new")} className={inputClass}>
                <option value="new">New</option>
                <option value="relevance">Relevance</option>
                <option value="top">Top</option>
              </select>
            )}
          </Field>
          <Field id="reddit-time" label="Time window" errors={err.timeWindow}>
            {(a) => (
              <select {...a} name="timeWindow" defaultValue={valueOf(state, "timeWindow", "week")} className={inputClass}>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
              </select>
            )}
          </Field>
          <Field id="reddit-limit" label="Posts per query" errors={err.limitPerQuery}>
            {(a) => (
              <input {...a} name="limitPerQuery" type="number" min={1} max={100} defaultValue={valueOf(state, "limitPerQuery", "25")} className={inputClass} />
            )}
          </Field>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Add Reddit source</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function YoutubeSourceForm({ workspaceId, missing }: { workspaceId: string; missing: string[] }) {
  const [state, action] = useActionState(createYoutubeSourceAction, idleState);
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} aria-label="Add a YouTube source" className="grid gap-3" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <NotConfigured missing={missing} />
      <div key={state.submission} className="grid gap-3 sm:grid-cols-2">
        <Field id="yt-name" label="Name" errors={err.name}>
          {(a) => <input {...a} name="name" required maxLength={120} defaultValue={valueOf(state, "name", "")} className={inputClass} />}
        </Field>
        <Field id="yt-queries" label="Search queries" hint="One per line, up to 5. Each search uses 100 of the daily 10,000 quota units." errors={err.queries}>
          {(a) => <textarea {...a} name="queries" rows={2} defaultValue={valueOf(state, "queries", "")} className={inputClass} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="yt-order" label="Order" errors={err.order}>
            {(a) => (
              <select {...a} name="order" defaultValue={valueOf(state, "order", "relevance")} className={inputClass}>
                <option value="relevance">Relevance</option>
                <option value="date">Newest</option>
                <option value="viewCount">Most viewed</option>
              </select>
            )}
          </Field>
          <Field id="yt-max" label="Results per query" errors={err.maxResults}>
            {(a) => (
              <input {...a} name="maxResults" type="number" min={1} max={50} defaultValue={valueOf(state, "maxResults", "25")} className={inputClass} />
            )}
          </Field>
          <Field id="yt-days" label="Published within (days)" errors={err.publishedWithinDays}>
            {(a) => (
              <input
                {...a}
                name="publishedWithinDays"
                type="number"
                min={1}
                max={365}
                defaultValue={valueOf(state, "publishedWithinDays", "")}
                className={inputClass}
              />
            )}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="yt-region" label="Region (optional)" hint="Two-letter country code" errors={err.regionCode}>
            {(a) => <input {...a} name="regionCode" maxLength={2} defaultValue={valueOf(state, "regionCode", "")} className={inputClass} />}
          </Field>
          <div className="flex items-center gap-2 pt-6">
            <input
              id="yt-shorts"
              name="shortsOnly"
              type="checkbox"
              defaultChecked={valueOf(state, "shortsOnly", "") === "on"}
              className="size-4"
            />
            <label htmlFor="yt-shorts" className="text-sm">
              Short videos only (under 4 minutes)
            </label>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Add YouTube source</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
