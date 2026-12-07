import { AlertTriangle } from "lucide-react";

export function ErrorState({
  title = "Something went wrong",
  description = "The page could not be loaded. Try again, and if it keeps happening check the server logs.",
  action,
}: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <section
      role="alert"
      className="mt-6 flex flex-col items-center justify-center rounded-lg border border-destructive/40 px-6 py-16 text-center"
    >
      <AlertTriangle aria-hidden="true" className="size-10 text-destructive" />
      <h2 className="mt-4 text-lg font-medium">{title}</h2>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </section>
  );
}
