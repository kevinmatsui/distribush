import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Amplify · Distribution Engine" };

export default function AmplifyPage() {
  return (
    <SectionPage
      href="/amplify"
      emptyTitle="No creators or campaigns yet"
      emptyText="Brief creators and clippers from winning formats. Every brief carries a paid-partnership disclosure."
    />
  );
}
