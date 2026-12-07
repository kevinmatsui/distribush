import {
  BarChart3,
  CalendarDays,
  CheckSquare,
  Factory,
  Link2,
  Megaphone,
  Radar,
  Settings,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  /** One line shown in page headers and empty states. */
  description: string;
  icon: LucideIcon;
};

/** Sidebar order follows the weekly loop in SPEC.md. */
export const navItems: readonly NavItem[] = [
  { href: "/radar", label: "Radar", description: "Hooks, sounds and formats rising in your niche.", icon: Radar },
  {
    href: "/factory",
    label: "Factory",
    description: "Complaints, angles, scripts, slideshows and video specs.",
    icon: Factory,
  },
  {
    href: "/approvals",
    label: "Approvals",
    description: "Review drafts, fix flagged claims and approve.",
    icon: CheckSquare,
  },
  {
    href: "/calendar",
    label: "Calendar",
    description: "Schedule approved items to owned accounts and export posting packages.",
    icon: CalendarDays,
  },
  {
    href: "/results",
    label: "Results",
    description: "Metrics at 2 h / 24 h / 72 h, winners, flops and experiments.",
    icon: BarChart3,
  },
  {
    href: "/amplify",
    label: "Amplify",
    description: "Creator briefs, clipper campaigns and conversations worth joining.",
    icon: Megaphone,
  },
  {
    href: "/attribution",
    label: "Attribution",
    description: "Tracking links, promo codes and the post to paid funnel.",
    icon: Link2,
  },
  { href: "/settings", label: "Settings", description: "Workspace, brand, products and owned accounts.", icon: Settings },
];

/** True when `pathname` is the item's page or a page nested under it. */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function findNavItem(href: string): NavItem {
  const item = navItems.find((i) => i.href === href);
  if (!item) throw new Error(`Unknown nav item: ${href}`);
  return item;
}
