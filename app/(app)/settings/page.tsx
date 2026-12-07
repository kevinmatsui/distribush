import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Settings · Distribution Engine" };

export default function SettingsPage() {
  return (
    <SectionPage
      href="/settings"
      emptyTitle="Nothing configured yet"
      emptyText="Your workspace, brand voice, approved claims, products and owned accounts will be set up here."
    />
  );
}
