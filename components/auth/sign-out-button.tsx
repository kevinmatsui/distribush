import { signOutAction } from "@/app/(auth)/actions";
import { Button } from "@/components/ui/button";

/** Server-rendered sign-out form (no client JS needed). Meant for the app shell's user menu. */
export function SignOutButton() {
  return (
    <form action={signOutAction}>
      <Button type="submit" variant="ghost" size="sm">
        Sign out
      </Button>
    </form>
  );
}
