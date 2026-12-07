# Dependency patches

Applied by pnpm (`pnpm.patchedDependencies` in package.json) on every install, including CI.
Remove a patch when the dependency ships the fix, and keep its regression test.

## next@15.5.29.patch: React drops a synchronous ping, so a transition never commits

**Symptom.** A server action that returns a new RSC tree (`revalidatePath`, `redirect`) sometimes never
updates the page: the POST returns 303/200 quickly, but the URL and UI stay as they were, forever. In e2e
this showed up as random `settings.spec.ts` / `sources.spec.ts` failures ("Create workspace" didn't
redirect, an import stuck on "Working…"). It reproduced on `main` too (about 1 in 4 workspace creations
locally), so it isn't caused by any one feature.

**Cause.** Next 15.5.29 bundles React `19.2.0-canary-0bdb9206-20250818` for the app router. In
`throwException`, when a component inside an already visible `<Suspense>` boundary suspends during a
transition, React first marks the render `RootSuspendedWithDelay` and then attaches a ping listener with
`wakeable.then(ping)`. A React Flight chunk whose data arrived mid-render but isn't initialized yet
(`status: "resolved_model"`) initializes inside `then()` and calls `ping` synchronously, while React is
still rendering. `pingSuspendedRoot` ignores pings for a `RootSuspendedWithDelay` render that is in
progress, and `markRootSuspended` then clears the root's pinged lanes. Nothing pings again, so the router
state from the server action is never committed. Whether it happens depends on how the streamed action
response is chunked, hence the flakiness.

**Fix.** In every `react-dom` client build bundled by Next (`dist/compiled/react-dom*/cjs/*`), the ping
listener goes through `pingSuspendedRootOutsideRender`: a ping that arrives during the render phase is
delivered in a microtask, after the render has finished; any other ping is delivered as before.

**Regression test.** `e2e/states.spec.ts` "a transition that suspends on a synchronously resolving
thenable still commits" (route `/e2e-test/sync-ping`) reproduces the trigger deterministically. It fails
on the unpatched build ("Step 1" never shows) and passes with the patch.

**To update Next:** run that e2e test without the patch on the new version. If it passes, drop the patch.
Otherwise re-create it with `pnpm patch next@<version>` and the same change.
