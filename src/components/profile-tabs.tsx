import Link from "next/link";
import { getCurrentUser } from "@/src/lib/auth";
import { getDictionary } from "@/src/lib/i18n";
import { getFeatureSettings } from "@/src/lib/features";

export async function ProfileTabs({ active }: { active: "profile" | "bookings" | "results" }) {
  const [user, { t }, features] = await Promise.all([getCurrentUser(), getDictionary(), getFeatureSettings()]);
  if (!user) return null;
  const tabs = [
    { key: "profile", href: user.player ? `/players/${user.player.id}` : "/players/me", label: t.myProfile },
    ...(features.court_bookings ? [{ key: "bookings", href: "/bookings", label: t.bookingsShort }] : []),
    ...(user.player && (features.leagues || features.tournaments || (features.court_bookings && features.match_proposals)) ? [{ key: "results", href: "/results", label: t.results }] : [])
  ];
  return <nav className="profile-tabs" aria-label={t.myProfile}>{tabs.map(tab =>
    <Link key={tab.key} href={tab.href} aria-current={tab.key === active ? "page" : undefined}>{tab.label}</Link>
  )}</nav>;
}
