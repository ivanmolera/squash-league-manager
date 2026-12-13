export type CourtPhoto = { url: string; alt: string; court?: string | null };

export function courtPhotos(value: unknown): CourtPhoto[] {
  if (!Array.isArray(value)) return [];
  return value.filter((photo): photo is CourtPhoto => Boolean(photo && typeof photo === "object" &&
    typeof photo.url === "string" && /^\/courts\/[a-z0-9-]+\.webp$/.test(photo.url) && typeof photo.alt === "string"));
}

export function matchesCourtSearch(club: { name: string; city: string | null; province: string | null }, query: string) {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const text = normalize([club.name, club.city, club.province].join(" "));
  return normalize(query).split(/\s+/).every((word) => text.includes(word));
}

export function availableCourtCount(count: number, t: { oneAvailableCourt: string; manyAvailableCourts: string }) {
  return `${count} ${count === 1 ? t.oneAvailableCourt : t.manyAvailableCourts}`;
}

export const censusCourtFields = { sourceId: true, name: true, availability: true } as const;
type Inventory = { sourceId: string; name: string; availability: string }[];

export function bookingCourts(club: { censusCourts: Inventory; availableCourts: number; censusAvailableCourts: number | null }) {
  const capacity = Math.max(0, Math.min(club.availableCourts, club.censusAvailableCourts ?? 0));
  return club.censusCourts.filter((court) => ["full", "partial"].includes(court.availability) && /^[1-9]\d?$/.test(court.sourceId))
    .map((court) => ({ number: Number(court.sourceId), label: court.name.replace(/^Pista\s+/i, "") }))
    .sort((a, b) => a.number - b.number).slice(0, capacity);
}

export function courtLabel(number: number, inventory: Inventory) {
  return inventory.find((court) => court.sourceId === String(number))?.name.replace(/^Pista\s+/i, "") ?? String(number);
}

export function freeCourtNumbers(numbers: number[], reservations: { courtNumber: number; startsAt: Date; endsAt: Date }[], startsAt: Date) {
  const end = new Date(startsAt.getTime() + 60 * 60 * 1000);
  return numbers.filter((number) =>
    !reservations.some((reservation) => reservation.courtNumber === number && reservation.startsAt < end && reservation.endsAt > startsAt));
}

export function safeBookingReturn(value: unknown) {
  if (value === "/open-matches" || value === "/open-matches?create=1#pick-club") return value;
  return typeof value === "string" && /^\/clubs\/[a-f0-9-]{36}\/book\?(?:[^\\\r\n])*$/i.test(value) ? value : "/dashboard";
}
