import { Brand } from "./brand";
import { MobileNav } from "./mobile-nav";
import { NavLinks } from "./nav-links";
import { type SwitcherWorkspace, WorkspaceSwitcher } from "./workspace-switcher";

export function AppShell({
  children,
  workspaces,
  activeWorkspaceId,
}: {
  children: React.ReactNode;
  workspaces: SwitcherWorkspace[];
  activeWorkspaceId: string | null;
}) {
  const switcher = { workspaces, activeId: activeWorkspaceId };
  return (
    <div className="min-h-screen md:grid md:grid-cols-[16rem_1fr]">
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>

      <aside className="hidden border-r md:block">
        <div className="sticky top-0 flex h-screen flex-col gap-4 overflow-y-auto p-4">
          <Brand />
          <WorkspaceSwitcher {...switcher} />
          <nav aria-label="Main">
            <NavLinks />
          </nav>
          <p className="mt-auto text-xs text-muted-foreground">Drafts only. Nothing is posted automatically.</p>
        </div>
      </aside>

      <header className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b bg-background px-4 py-3 md:hidden">
        <Brand />
        <MobileNav switcher={switcher} />
      </header>

      <main id="main-content" tabIndex={-1} className="min-w-0 px-4 py-6 outline-none md:px-8 md:py-8">
        <div className="mx-auto max-w-5xl">{children}</div>
      </main>
    </div>
  );
}
