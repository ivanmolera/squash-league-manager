import { readFile, mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import excludedClubs from "../data/excluded-census-clubs.json" with { type: "json" };

const source = process.argv[2];
const media = process.argv[3];
if (!source || !media) throw new Error("Usage: node scripts/prepare-court-census.mjs <atlas-directory> <media-directory>");
const read = async (name) => JSON.parse(await readFile(path.join(source, "seed", `${name}.json`), "utf8"));
const clubs = await read("clubs");
const photos = await read("photos");
const geo = await read("geo");
const selection = JSON.parse(await readFile(new URL("../data/court-photo-selection.json", import.meta.url), "utf8"));
const target = path.resolve("public/courts");
await mkdir(target, { recursive: true });
await copyFile(path.join(source, "static", "hero.webp"), path.join(target, "hero.webp"));
const catalogue = [];
for (const club of clubs) {
  if (excludedClubs.includes(club.id)) continue;
  const publicPhotos = club.availableCount > 0 ? (photos[club.id] ?? []).filter((photo) => photo.public &&
    (!photo.court || club.courts.some((court) => court.id === photo.court && ["full", "partial"].includes(court.availability)))) : [];
  const selected = (selection[club.id] ?? []).map((id) => publicPhotos.find((photo) => photo.id === id)).filter(Boolean);
  const gallery = [];
  for (const photo of selected) {
    const file = `${club.id}-${photo.id}.webp`;
    await copyFile(path.join(media, photo.key), path.join(target, file));
    gallery.push({ url: `/courts/${file}`, alt: `${club.name} · ${photo.caption}`, court: photo.court });
  }
  catalogue.push({
    id: club.id, name: club.name, city: club.municipality, province: club.region,
    address: club.address || null,
    availableCourts: club.availableCount ?? null,
    latitude: geo[club.id]?.lat ?? null,
    longitude: geo[club.id]?.lng ?? null,
    phone: club.details["Telèfon del centre (cens)"] ?? null,
    websiteUrl: club.details["Web del centre"] ?? null,
    restricted: ["c15", "c22", "c24"].includes(club.id),
    photos: gallery,
    courts: club.courts.map((court) => ({ id: court.id, name: court.name, availability: court.availability }))
  });
}
await mkdir("data", { recursive: true });
await writeFile("data/catalunya-courts.json", JSON.stringify(catalogue, null, 2) + "\n");
console.log(JSON.stringify({ clubs: catalogue.length, usableCourts: catalogue.reduce((sum, club) => sum + club.availableCourts, 0), photos: catalogue.reduce((sum, club) => sum + club.photos.length, 0) }));
