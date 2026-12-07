import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Results · Distribution Engine" };

export default function ResultsPage() {
  return (
    <SectionPage
      href="/results"
      emptyTitle="No results yet"
      emptyText="Once posts are recorded, metrics at 2 h, 24 h and 72 h and winners and flops appear here."
    />
  );
}
