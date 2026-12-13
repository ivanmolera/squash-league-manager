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

export function freeCourtNumbers(count: number, reservations: { courtNumber: number; startsAt: Date; endsAt: Date }[], startsAt: Date) {
  const end = new Date(startsAt.getTime() + 60 * 60 * 1000);
  return Array.from({ length: Math.max(0, count) }, (_, index) => index + 1).filter((number) =>
    !reservations.some((reservation) => reservation.courtNumber === number && reservation.startsAt < end && reservation.endsAt > startsAt));
}

export function safeBookingReturn(value: unknown) {
  return typeof value === "string" && /^\/clubs\/[a-f0-9-]{36}\/book\?(?:[^\\\r\n])*$/i.test(value) ? value : "/dashboard";
}
