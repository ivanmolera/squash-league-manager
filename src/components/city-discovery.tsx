import Link from "next/link";
import { cityPhotos } from "@/src/lib/city-photos";
import type { Dictionary } from "@/src/lib/i18n";

export function CityDiscovery({ clubs, t }: { clubs: { city: string | null; censusAvailableCourts: number | null }[]; t: Dictionary }) {
  const locations = new Set(clubs.flatMap(club => club.city?.trim() ? [club.city.trim().toLocaleLowerCase()] : []));
  const featured = cityPhotos.filter(city => locations.has(city.slug));
  const stats = [
    { icon: "location", label: t.cities, count: locations.size },
    { icon: "court", label: t.availableCourts, count: clubs.reduce((sum, club) => sum + (club.censusAvailableCourts ?? 0), 0) },
    { icon: "club", label: t.clubs, count: clubs.length }
  ];
  return <section className="city-discovery" aria-label={t.exploreCities}>
    <div className="discovery-totals">{stats.map(stat => <Link href="/admin/clubs" key={stat.icon}>
      <img alt="" src={`/discover/${stat.icon}.svg`} width="60" height="60" />
      <strong>{stat.count}</strong>
      <span>{stat.label}</span>
    </Link>)}</div>
    {featured.length > 0 ? <>
      <h2>{t.exploreCities}</h2>
      <div className="city-tiles">{featured.map(city => <Link className="city-tile" href={`/admin/clubs?city=${encodeURIComponent(city.name)}`} key={city.slug}>
        <img className="city-cover" src={`/discover/${city.slug}.webp`} alt="" width="840" height="420" loading="lazy" />
        <span><img src="/discover/location.svg" alt="" width="34" height="34" />{city.name}</span>
      </Link>)}</div>
    </> : null}
  </section>;
}
