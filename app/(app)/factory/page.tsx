import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { findNavItem } from "@/lib/nav/items";

export const metadata: Metadata = { title: "Factory · Distribution Engine" };

const tools = [
  {
    href: "/factory/complaints",
    title: "Complaints",
    text: "Import reviews and mine what customers complain about, per product or competitor.",
  },
] as const;

export default function FactoryPage() {
  const item = findNavItem("/factory");
  return (
    <>
      <PageHeader title={item.label} description={item.description} />
      <nav aria-label="Factory tools" className="mt-6">
        <ul className="grid gap-3 sm:grid-cols-2">
          {tools.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="block rounded-lg border p-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <span className="font-medium">{t.title}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{t.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <EmptyState
        icon={item.icon}
        title="No content yet"
        description="Angles, scripts and slideshows will be generated here from your products, complaints and rising formats."
      />
    </>
  );
}
