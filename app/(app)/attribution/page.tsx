import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Attribution · Distribution Engine" };

export default function AttributionPage() {
  return (
    <SectionPage
      href="/attribution"
      emptyTitle="No tracking data yet"
      emptyText="Tracking links, promo codes and conversion webhooks tie posts to signups and paying customers."
    />
  );
}
