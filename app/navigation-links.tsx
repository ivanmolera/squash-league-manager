"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  CalendarClock,
  ChartNoAxesColumnIncreasing,
  ClipboardCheck,
  Flag,
  ListOrdered,
  Settings2,
  Trophy,
  UserRound,
  UsersRound,
  Handshake,
  type LucideIcon
} from "lucide-react";

type NavigationItem = {
  href: string;
  label: string;
  section: "players" | "clubs" | "bookings" | "openMatches" | "leagues" | "tournaments" | "results" | "rankings" | "federations" | "profile";
};

const navigationIcons: Record<NavigationItem["section"], LucideIcon> = {
  profile: UserRound,
  players: UsersRound,
  clubs: Building2,
  bookings: CalendarClock,
  openMatches: Handshake,
  leagues: ListOrdered,
  tournaments: Trophy,
  results: ClipboardCheck,
  rankings: ChartNoAxesColumnIncreasing,
  federations: Flag
};

function isCurrentSection(pathname: string, item: NavigationItem, profileHref?: string) {
  const { section } = item;
  if (section === "profile") return pathname === item.href || pathname.startsWith(`${item.href}/`) || pathname === "/bookings" || pathname.startsWith("/bookings/") || pathname === "/results" || pathname.startsWith("/agenda");
  if (section === "players") return pathname.startsWith("/admin/players") || (pathname.startsWith("/players/") && !(profileHref && (pathname === profileHref || pathname.startsWith(`${profileHref}/`))));
  if (section === "clubs") return pathname.startsWith("/admin/clubs") || pathname.startsWith("/clubs/") || pathname.startsWith("/teams/");
  if (section === "bookings") return pathname.startsWith("/bookings");
  if (section === "openMatches") return pathname === "/open-matches";
  if (section === "leagues") return pathname.startsWith("/admin/leagues") || pathname.startsWith("/leagues/");
  if (section === "tournaments") return pathname.startsWith("/manager/tournaments") || pathname.startsWith("/tournaments/");
  if (section === "results") return pathname === "/results" || pathname.startsWith("/agenda");
  if (section === "rankings") return pathname.startsWith("/rankings");
  if (section === "federations") return pathname.startsWith("/admin/federations");
  return false;
}

export function NavigationLinks({ items }: { items: NavigationItem[] }) {
  const pathname = usePathname();
  const profileHref = items.find((item) => item.section === "profile")?.href;

  return (
    <div className="nav-links">
      {items.map((item) => {
        const Icon = navigationIcons[item.section];
        return (
          <Link
            aria-current={isCurrentSection(pathname, item, profileHref) ? "page" : undefined}
            aria-label={item.label}
            href={item.href}
            key={`${item.section}-${item.href}`}
            title={item.label}
          >
            <Icon aria-hidden="true" size={20} strokeWidth={2.1} />
          </Link>
        );
      })}
    </div>
  );
}

export function NavigationSettingsLink({ label, href = "/admin/settings" }: { label: string; href?: string }) {
  const pathname = usePathname();

  return (
    <Link
      aria-current={pathname === href || (href === "/admin/settings" && pathname.startsWith("/admin/visibility")) ? "page" : undefined}
      aria-label={label}
      className="nav-settings-link"
      href={href}
      title={label}
    >
      <Settings2 aria-hidden="true" size={18} />
    </Link>
  );
}
