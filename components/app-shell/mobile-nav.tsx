"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Brand } from "./brand";
import { NavLinks } from "./nav-links";
import { WorkspaceSwitcher } from "./workspace-switcher";

/**
 * Mobile navigation drawer built on the native <dialog> element:
 * showModal() gives us a focus trap, Escape to close and an inert background for free.
 */
export function MobileNav({ switcher }: { switcher: React.ComponentProps<typeof WorkspaceSwitcher> }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  const close = useCallback(() => dialogRef.current?.close(), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClose = () => setOpen(false);
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, []);

  // Close on any route change, including browser back/forward (which never clicks a nav link).
  const pathname = usePathname();
  useEffect(() => {
    if (dialogRef.current?.open) dialogRef.current.close();
  }, [pathname]);

  return (
    <>
      <Button
        variant="outline"
        size="icon"
        aria-label="Open navigation"
        aria-expanded={open}
        aria-controls="mobile-nav"
        onClick={() => {
          dialogRef.current?.showModal();
          setOpen(true);
        }}
      >
        <Menu aria-hidden="true" />
      </Button>
      <dialog
        ref={dialogRef}
        id="mobile-nav"
        aria-label="Navigation"
        className="m-0 h-dvh max-h-none w-72 max-w-[85vw] bg-background p-0 text-foreground backdrop:bg-black/40"
        onClick={(e) => {
          // Click on the backdrop (outside the panel) closes the drawer.
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="flex h-full flex-col gap-4 border-r p-4">
          <div className="flex items-center justify-between">
            <Brand />
            <Button variant="ghost" size="icon" aria-label="Close navigation" onClick={close}>
              <X aria-hidden="true" />
            </Button>
          </div>
          <WorkspaceSwitcher {...switcher} />
          <nav aria-label="Main (mobile)">
            <NavLinks onNavigate={close} />
          </nav>
        </div>
      </dialog>
    </>
  );
}
