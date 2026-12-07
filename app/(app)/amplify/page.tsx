import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { findNavItem } from "@/lib/nav/items";

export const metadata: Metadata = { title: "Amplify · Distribution Engine" };

export default function AmplifyPage() {
  const item = findNavItem("/amplify");
  return (
    <>
      <PageHeader
        title={item.label}
        description={item.description}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/amplify/conversations">Conversation finder</Link>
          </Button>
        }
      />
      <EmptyState
        icon={item.icon}
        title="No creators or campaigns yet"
        description="Brief creators and clippers from winning formats. Every brief carries a paid-partnership disclosure."
      />
    </>
  );
}
