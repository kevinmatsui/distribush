import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { CreateWorkspaceForm } from "@/components/settings/workspace-form";

export const metadata: Metadata = { title: "New workspace · Distribution Engine" };

export default function NewWorkspacePage() {
  return (
    <>
      <PageHeader title="New workspace" description="One workspace per business. You'll be its owner." />
      <div className="mt-6">
        <CreateWorkspaceForm />
      </div>
    </>
  );
}
