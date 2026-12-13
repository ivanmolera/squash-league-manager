import Link from "next/link";
import type { Dictionary } from "@/src/lib/i18n";

const cities = [
  { name: "Barcelona", slug: "barcelona", file: "Aerial_view_of_La_Sagrada_Familia,_Barcelona,_Spain_(51227006134).jpg", author: "dronepicr", license: "CC BY 2.0", terms: "licenses/by/2.0" },
  { name: "Badalona", slug: "badalona", file: "Pont_del_Petroli,_Badalona_(50342703121).jpg", author: "Lluís Ferrer", license: "CC0", terms: "publicdomain/zero/1.0" },
  { name: "Terrassa", slug: "terrassa", file: "Masia_Freixa_panorama.jpg", author: "Magnificus", license: "CC BY-SA 4.0", terms: "licenses/by-sa/4.0" },
  { name: "Sabadell", slug: "sabadell", file: "Sabadell_-_Parc_de_Catalunya.JPG", author: "Josep Renalias", license: "CC BY-SA 3.0", terms: "licenses/by-sa/3.0" },
  { name: "Tarragona", slug: "tarragona", file: "Tarraco_Amphitheater.jpg", author: "Mark.thurman92", license: "CC BY-SA 3.0", terms: "licenses/by-sa/3.0" }
];

export function CityDiscovery({ clubs, t }: { clubs: { city: string | null; censusAvailableCourts: number | null }[]; t: Dictionary }) {
  const locations = new Set(clubs.flatMap(club => club.city?.trim() ? [club.city.trim().toLocaleLowerCase()] : []));
  const featured = cities.filter(city => locations.has(city.slug));
  const stats = [
    { icon: "location", label: t.cities, count: locations.size },
    { icon: "court", label: t.availableCourts, count: clubs.reduce((sum, club) => sum + (club.censusAvailableCourts ?? 0), 0) },
    { icon: "club", label: t.clubs, count: clubs.length }
  ];
  return <section className="city-discovery" aria-label={t.exploreCities}>
    <dl className="discovery-totals">{stats.map(stat => <div key={stat.icon}>
      <dt><img alt="" src={`/discover/${stat.icon}.svg`} width="60" height="60" /><span>{stat.label}</span></dt>
      <dd>{stat.count}</dd>
    </div>)}</dl>
    {featured.length > 0 ? <>
      <h2>{t.exploreCities}</h2>
      <div className="city-tiles">{featured.map(city => <Link className="city-tile" href={`/admin/clubs?city=${encodeURIComponent(city.name)}`} key={city.slug}>
        <img className="city-cover" src={`/discover/${city.slug}.webp`} alt="" width="840" height="420" loading="lazy" />
        <span><img src="/discover/location.svg" alt="" width="34" height="34" />{city.name}</span>
      </Link>)}</div>
      <details className="city-photo-credits"><summary>{t.cityPhotoCredits}</summary>
        <p>{t.cityPhotoCrop}</p><ul>{featured.map(city => <li key={city.slug}>
          <a href={`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(city.file)}`}>{city.name}</a> · {city.author} · <a href={`https://creativecommons.org/${city.terms}/`}>{city.license}</a>
        </li>)}</ul>
      </details>
    </> : null}
  </section>;
}
