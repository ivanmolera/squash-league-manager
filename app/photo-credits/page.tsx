import { Navigation } from "@/app/navigation";
import { cityPhotos } from "@/src/lib/city-photos";
import { getDictionary } from "@/src/lib/i18n";

export async function generateMetadata() {
  const { t } = await getDictionary();
  return { title: `${t.cityPhotoCredits} | SquashFlow` };
}

export default async function PhotoCreditsPage() {
  const { t } = await getDictionary();
  return <main className="app-shell">
    <Navigation />
    <section className="photo-credits">
      <h1>{t.cityPhotoCredits}</h1>
      <p>{t.cityPhotoCrop}</p>
      <ul>{cityPhotos.map(city => <li key={city.slug}>
        <img src={`/discover/${city.slug}.webp`} width="80" height="48" alt="" />
        <div><a href={`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(city.file)}`}>{city.name}</a>
          <span>{city.author} · <a href={`https://creativecommons.org/${city.terms}/`}>{city.license}</a></span>
        </div>
      </li>)}</ul>
    </section>
  </main>;
}
