import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Radar · Distribution Engine" };

export default function RadarPage() {
  return (
    <SectionPage
      href="/radar"
      emptyTitle="No formats yet"
      emptyText="Import signals or connect a source, and rising formats will show up here each week."
    />
  );
}
