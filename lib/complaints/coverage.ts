import { GENERAL_SUBJECT } from "./fields";

/**
 * Which stored complaint clusters a mining run may rewrite or delete (T08).
 *
 * A cluster's evidence is every signal that can be attributed to its subject: signals tagged with that
 * subject, plus untagged signals (the model attributes those by what the text names). A run may only
 * replace or delete a cluster when it re-read ALL of that evidence:
 * - every platform the cluster came from was in the run's platform filter,
 * - untagged signals on those platforms were read (a subject-filtered run skips them, so it only covers
 *   a cluster when no untagged signals exist on its platforms),
 * - the subject isn't one the run was filtered away from,
 * - nothing relevant was cut by the per-run signal cap.
 * Any other existing cluster is preserved untouched, and the run is additive for it: a matching cluster
 * from the run is not written (its counts would undercount the evidence the run didn't read), new
 * clusters are inserted. Clusters with no recorded platforms (written before T08) are never replaced.
 */

export type RunCoverage = {
  /** Platforms the run read; null = every platform. */
  platforms: ReadonlySet<string> | null;
  /** Lower-cased subject the run was limited to; null = every subject plus untagged signals. */
  subject: string | null;
  /** Platforms with untagged text signals the run did not read (only set for subject-filtered runs). */
  unreadUntaggedPlatforms: ReadonlySet<string>;
  /** The run hit the signal cap. */
  truncated: boolean;
  /** Lower-cased subjects with signals left out by the cap. */
  cutSubjects: ReadonlySet<string>;
  /** Untagged signals were left out by the cap: any subject may have lost evidence. */
  cutUntagged: boolean;
};

export type StoredCluster = { id: string; subject: string; label: string; platforms: readonly string[] };

const GENERAL = GENERAL_SUBJECT.toLowerCase();

/** True when the run re-read every signal that could be evidence for `cluster` (see above). */
export function isFullyCovered(cluster: Pick<StoredCluster, "subject" | "platforms">, cov: RunCoverage): boolean {
  const subject = cluster.subject.toLowerCase();
  if (!cluster.platforms.length) return false;
  if (cov.platforms && cluster.platforms.some((p) => !cov.platforms!.has(p))) return false;
  if (cov.subject !== null) {
    if (subject !== cov.subject) return false;
    // "General" also collects untagged and placeholder-tagged ("none", "n/a") signals the filter skipped.
    if (subject === GENERAL) return false;
    if (cluster.platforms.some((p) => cov.unreadUntaggedPlatforms.has(p))) return false;
  }
  if (cov.cutUntagged || cov.cutSubjects.has(subject)) return false;
  return true;
}

export type WritePlan<C> = {
  /** Existing clusters the run fully covered and found again: rewritten in place (ids stay stable). */
  update: { id: string; cluster: C }[];
  /** Clusters with no existing (subject, label) row. */
  insert: C[];
  /** Existing clusters the run fully covered and didn't find again. */
  remove: string[];
  /** Existing clusters the run did not fully cover: left as they are. */
  preserved: number;
  /** Clusters from the run that matched a preserved row, so were not written. */
  skipped: number;
};

const keyOf = (subject: string, label: string) => `${subject.toLowerCase()}\u0000${label.toLowerCase()}`;

/** Decide what a run writes, given the stored clusters and what the run covered. Pure. */
export function planComplaintWrites<C extends { subject: string; label: string }>(
  existing: readonly StoredCluster[],
  clusters: readonly C[],
  cov: RunCoverage,
): WritePlan<C> {
  const byKey = new Map(existing.map((e) => [keyOf(e.subject, e.label), e]));
  const plan: WritePlan<C> = { update: [], insert: [], remove: [], preserved: 0, skipped: 0 };
  const matched = new Set<string>();
  for (const c of clusters) {
    const e = byKey.get(keyOf(c.subject, c.label));
    if (!e) {
      plan.insert.push(c);
      continue;
    }
    matched.add(e.id);
    if (isFullyCovered(e, cov)) plan.update.push({ id: e.id, cluster: c });
    else plan.skipped++;
  }
  for (const e of existing) {
    if (!isFullyCovered(e, cov)) plan.preserved++;
    else if (!matched.has(e.id)) plan.remove.push(e.id);
  }
  return plan;
}
