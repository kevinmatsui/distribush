import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Calendar · Distribution Engine" };

export default function CalendarPage() {
  return (
    <SectionPage
      href="/calendar"
      emptyTitle="Nothing scheduled"
      emptyText="Approved items can be scheduled to your owned accounts. You post them yourself and record the URL."
    />
  );
}
