import Link from "next/link";

export function Brand() {
  return (
    <Link
      href="/"
      className="rounded-md text-base font-semibold tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      Distribution Engine
    </Link>
  );
}
