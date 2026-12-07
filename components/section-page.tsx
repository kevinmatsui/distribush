import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { findNavItem } from "@/lib/nav/items";

/** Placeholder page for a loop section until its task lands. */
export function SectionPage({ href, emptyTitle, emptyText }: { href: string; emptyTitle: string; emptyText: string }) {
  const item = findNavItem(href);
  return (
    <>
      <PageHeader title={item.label} description={item.description} />
      <EmptyState icon={item.icon} title={emptyTitle} description={emptyText} />
    </>
  );
}
