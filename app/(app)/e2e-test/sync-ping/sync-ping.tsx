"use client";

import { Suspense, useState, useTransition } from "react";

/**
 * Reproduces the React bug patched in patches/next@15.5.29.patch, without any network timing.
 *
 * A transition re-renders an already visible Suspense boundary, and a child suspends on a thenable
 * whose then() calls back synchronously. That is what a React Flight chunk does when its data arrived
 * during the render but it isn't initialized yet, which is how server action results (revalidatePath,
 * redirect) intermittently got stuck. Unpatched React drops that ping, so the transition never
 * commits and "Step 1" never shows.
 */
const ready = new Set<number>();

function syncThenable(step: number) {
  return {
    then(onFulfilled: () => void) {
      ready.add(step);
      onFulfilled();
    },
  };
}

function Step({ step }: { step: number }) {
  if (step > 0 && !ready.has(step)) {
    // Suspend by throwing a thenable, like a lazy Flight reference does.
    throw syncThenable(step);
  }
  return <p data-testid="sync-ping-step">Step {step}</p>;
}

export function SyncPing() {
  const [step, setStep] = useState(0);
  const [pending, startTransition] = useTransition();
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Sync ping</h1>
      <button type="button" className="w-fit rounded-md border px-3 py-1" onClick={() => startTransition(() => setStep((s) => s + 1))}>
        Next step
      </button>
      <p>{pending ? "Pending" : "Idle"}</p>
      <Suspense fallback={<p>Loading step</p>}>
        <Step step={step} />
      </Suspense>
    </div>
  );
}
