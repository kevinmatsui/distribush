import Link from "next/link";
import { navItems } from "@/lib/nav/items";

const loop = [
  { name: "Format radar", text: "Find hooks, sounds and formats rising in a niche.", href: "/radar" },
  { name: "Content factory", text: "Turn wedges, complaints and formats into scripts and specs.", href: "/factory" },
  { name: "Post & test", text: "Schedule drafts, collect metrics, remix winners, retire flops.", href: "/calendar" },
  { name: "Amplify", text: "Brief creators and clippers with winning formats.", href: "/amplify" },
  { name: "Measure", text: "Tie posts to clicks, signups and paying customers.", href: "/attribution" },
] as const;

export default function HomePage() {
  const icons = new Map(navItems.map((i) => [i.href, i.icon]));
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Distribution Engine</h1>
      <p className="mt-2 text-muted-foreground">The weekly loop, drafts only. Nothing is posted automatically.</p>
      <ol className="mt-8 grid gap-3 sm:grid-cols-2">
        {loop.map((step, i) => {
          const Icon = icons.get(step.href);
          return (
            <li key={step.name}>
              <Link
                href={step.href}
                className="block h-full rounded-lg border p-4 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
                  Step {i + 1}
                </span>
                <h2 className="mt-1 font-medium">{step.name}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{step.text}</p>
              </Link>
            </li>
          );
        })}
      </ol>
    </>
  );
}
