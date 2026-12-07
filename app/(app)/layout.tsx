import { AppShell } from "@/components/app-shell/app-shell";
import { getActiveWorkspace } from "@/lib/workspaces/current";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { workspaces, active } = await getActiveWorkspace();
  return (
    <AppShell workspaces={workspaces.map((w) => ({ id: w.id, name: w.name }))} activeWorkspaceId={active?.id ?? null}>
      {children}
    </AppShell>
  );
}
