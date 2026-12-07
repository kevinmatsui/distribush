import { Button } from "@/components/ui/button";

const loop = [
  { name: "Format radar", text: "Find hooks, sounds and formats rising in a niche." },
  { name: "Content factory", text: "Turn wedges, complaints and formats into scripts and specs." },
  { name: "Post & test", text: "Schedule drafts, collect metrics, remix winners, retire flops." },
  { name: "Amplify", text: "Brief creators and clippers with winning formats." },
  { name: "Measure", text: "Tie posts to clicks, signups and paying customers." },
];

export default function HomePage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Distribution Engine</h1>
      <p className="mt-2 text-muted-foreground">The weekly loop, drafts only. Nothing is posted automatically.</p>
      <ol className="mt-8 grid gap-3 sm:grid-cols-2">
        {loop.map((step, i) => (
          <li key={step.name} className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">Step {i + 1}</p>
            <h2 className="font-medium">{step.name}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{step.text}</p>
          </li>
        ))}
      </ol>
      <div className="mt-8">
        <Button disabled>Sign in (coming in T03)</Button>
      </div>
    </main>
  );
}
