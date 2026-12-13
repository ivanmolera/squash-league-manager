import { readFile, mkdir, copyFile, writeFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";

const source = process.argv[2];
const media = process.argv[3];
if (!source || !media) throw new Error("Usage: node scripts/prepare-court-census.mjs <atlas-directory> <media-directory>");
const read = async (name) => JSON.parse(await readFile(path.join(source, "seed", `${name}.json`), "utf8"));
const clubs = await read("clubs");
const photos = await read("photos");
const geo = await read("geo");
const target = path.resolve("public/courts");
await mkdir(target, { recursive: true });
await copyFile(path.join(source, "static", "hero.webp"), path.join(target, "hero.webp"));
const catalogue = [];
for (const club of clubs) {
  const photoScore = (photo) => (/vista general|vista.*pista|pistes.*dalt|dues pistes|^pista$/i.test(photo.caption) ? 5 : 0)
    + (photo.court ? 1 : 0) - (/detall|passad|entrada|manteniment|parquet|humitat|piscina/i.test(photo.caption) ? 4 : 0);
  const publicPhotos = club.availableCount > 0 ? (photos[club.id] ?? []).filter((photo) => photo.public &&
    (!photo.court || club.courts.some((court) => court.id === photo.court && ["full", "partial"].includes(court.availability))))
    .sort((a, b) => photoScore(b) - photoScore(a)) : [];
  const selected = [];
  for (const photo of [publicPhotos[0], ...publicPhotos.filter((photo) => /vista general|^pista$|vista inversa/i.test(photo.caption))]) {
    if (photo && !selected.some((item) => item.id === photo.id)) selected.push(photo);
    if (selected.length === 4) break;
  }
  const gallery = [];
  for (const photo of selected) {
    const file = `${club.id}-${photo.id}.webp`;
    await copyFile(path.join(media, photo.key), path.join(target, file));
    gallery.push({ url: `/courts/${file}`, alt: `${club.name} · ${photo.caption}`, court: photo.court });
  }
  const privateLocation = club.id === "c38";
  catalogue.push({
    id: club.id, name: club.name, city: club.municipality, province: club.region,
    address: privateLocation ? null : club.address || null,
    availableCourts: club.availableCount ?? null,
    latitude: privateLocation ? null : geo[club.id]?.lat ?? null,
    longitude: privateLocation ? null : geo[club.id]?.lng ?? null,
    phone: privateLocation ? null : club.details["Telèfon del centre (cens)"] ?? null,
    websiteUrl: privateLocation ? null : club.details["Web del centre"] ?? null,
    restricted: privateLocation || ["c15", "c22", "c24", "x00"].includes(club.id),
    photos: gallery,
    courts: club.courts.map((court) => ({ id: court.id, name: court.name, availability: court.availability }))
  });
}
await mkdir("data", { recursive: true });
await writeFile("data/catalunya-courts.json", JSON.stringify(catalogue, null, 2) + "\n");
const used = new Set(["hero.webp", ...catalogue.flatMap((club) => club.photos.map((photo) => path.basename(photo.url)))]);
for (const file of await readdir(target)) if (/^c\d+-[a-f0-9]+\.webp$/.test(file) && !used.has(file)) await unlink(path.join(target, file));
console.log(JSON.stringify({ clubs: catalogue.length, usableCourts: catalogue.reduce((sum, club) => sum + club.availableCourts, 0), photos: catalogue.reduce((sum, club) => sum + club.photos.length, 0) }));
