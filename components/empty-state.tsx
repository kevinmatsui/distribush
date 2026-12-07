import type { LucideIcon } from "lucide-react";
import { Inbox } from "lucide-react";

export function EmptyState({
  title,
  description,
  icon: Icon = Inbox,
  action,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="mt-6 flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-16 text-center"
    >
      <Icon aria-hidden="true" className="size-10 text-muted-foreground" />
      <h2 className="mt-4 text-lg font-medium">{title}</h2>
      {description ? <p className="mt-1 max-w-md text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </section>
  );
}
