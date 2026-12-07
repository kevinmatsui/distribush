import type { Metadata } from "next";
import { SectionPage } from "@/components/section-page";

export const metadata: Metadata = { title: "Factory · Distribution Engine" };

export default function FactoryPage() {
  return (
    <SectionPage
      href="/factory"
      emptyTitle="Nothing in the factory yet"
      emptyText="Add a product and import complaints to generate angles, scripts and slideshows."
    />
  );
}
