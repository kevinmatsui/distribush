import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { AccountRow, NewAccountForm } from "@/components/settings/account-forms";
import { BrandForm } from "@/components/settings/brand-form";
import { NewProductForm, ProductRow } from "@/components/settings/product-forms";
import { CreateWorkspaceForm, WorkspaceForm } from "@/components/settings/workspace-form";
import { Button } from "@/components/ui/button";
import { findNavItem } from "@/lib/nav/items";
import { getActiveWorkspace } from "@/lib/workspaces/current";
import { getWorkspaceSettings } from "@/lib/workspaces/service";

export const metadata: Metadata = { title: "Settings · Distribution Engine" };
export const dynamic = "force-dynamic";

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-lg border p-4 sm:p-6">
      <h2 id={id} className="text-lg font-medium">
        {title}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default async function SettingsPage() {
  const item = findNavItem("/settings");
  const { active } = await getActiveWorkspace();

  if (!active) {
    return (
      <>
        <PageHeader title={item.label} description={item.description} />
        <EmptyState
          icon={item.icon}
          title="Nothing configured yet"
          description="Create a workspace for your business, then set up its brand voice, approved claims, products and owned accounts."
          action={<CreateWorkspaceForm />}
        />
      </>
    );
  }

  const s = await getWorkspaceSettings(active.id);
  const canEdit = s.role !== "viewer";
  const brand = s.brand ?? {
    name: s.workspace.name,
    voice: "",
    audience: "",
    mascotNotes: "",
    approvedClaims: [],
    bannedClaims: [],
  };

  return (
    <>
      <PageHeader
        title={item.label}
        description={`${s.workspace.name}: workspace, brand, products and owned accounts.`}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/sources">Sources and imports</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/new">New workspace</Link>
            </Button>
          </>
        }
      />
      {!canEdit ? (
        <p role="note" className="mt-4 rounded-md border bg-muted px-3 py-2 text-sm">
          You have view access to this workspace. Ask an owner for editor access to make changes.
        </p>
      ) : null}
      <div className="mt-6 grid gap-6">
        <Section id="settings-workspace" title="Workspace" description="Name and monthly budget for this business.">
          <WorkspaceForm workspace={s.workspace} canEdit={canEdit} isOwner={s.role === "owner"} />
        </Section>

        <Section
          id="settings-brand"
          title="Brand profile"
          description="Voice, audience and mascot guide every draft. The claims lists feed the claims checker before approval."
        >
          <BrandForm workspaceId={s.workspace.id} brand={brand} canEdit={canEdit} />
        </Section>

        <Section id="settings-products" title="Products" description="What you sell and the wedge that makes it win.">
          {s.products.length ? (
            <ul className="grid gap-4">
              {s.products.map((p) => (
                <li key={p.id} className="rounded-md border p-3">
                  <ProductRow workspaceId={s.workspace.id} product={p} canEdit={canEdit} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No products yet.</p>
          )}
          {canEdit ? (
            <div className="mt-6 border-t pt-4">
              <h3 className="mb-3 text-sm font-medium">Add a product</h3>
              <NewProductForm workspaceId={s.workspace.id} />
            </div>
          ) : null}
        </Section>

        <Section
          id="settings-accounts"
          title="Owned accounts"
          description="Brand-owned handles you post from. The app never posts for you; it prepares drafts and posting packages."
        >
          {s.accounts.length ? (
            <ul className="grid gap-3">
              {s.accounts.map((a) => (
                <li key={a.id} className="rounded-md border p-3">
                  <AccountRow workspaceId={s.workspace.id} account={a} canEdit={canEdit} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No accounts yet.</p>
          )}
          {canEdit ? (
            <div className="mt-6 border-t pt-4">
              <h3 className="mb-3 text-sm font-medium">Add an owned account</h3>
              <NewAccountForm workspaceId={s.workspace.id} />
            </div>
          ) : null}
        </Section>
      </div>
    </>
  );
}
