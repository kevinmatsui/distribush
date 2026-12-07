import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Approvals · Distribution Engine" };

export default function ApprovalsPage() {
  return (
    <SectionPage
      href="/approvals"
      emptyTitle="No drafts waiting"
      emptyText="Generated drafts land here for review. Approval stays blocked while the claims checker has flags."
    />
  );
}
