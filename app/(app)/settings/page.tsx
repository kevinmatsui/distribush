import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Settings · Distribution Engine" };

export default function SettingsPage() {
  return (
    <SectionPage
      href="/settings"
      emptyTitle="Workspace not set up"
      emptyText="Workspace, brand voice, approved claims, products and owned accounts are configured here."
    />
  );
}
