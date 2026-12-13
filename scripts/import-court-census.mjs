import { readFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import excludedClubs from "../data/excluded-census-clubs.json" with { type: "json" };

const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");
const dryRun = process.argv.includes("--dry-run");
const align = process.argv.includes("--align-catalogue");
if (apply === dryRun) throw new Error("Choose exactly one mode: --dry-run or --apply");
const normalize = (value) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const aliases = {
  c01: "Esquaix Tarragona", c03: "Tipi Park", c04: "SAF UAB", c07: "CN Sant Andreu",
  c09: "GEIEG", c13: "Squash Badalona", c14: "CEAC Castellet", c16: "CT Sabadell",
  c19: "CN Sabadell", c20: "CE Mediterrani", c28: "Can Busqué", c33: "CN Barcelona", x10: "Can Mèlich"
};

try {
  const data = JSON.parse(await readFile(new URL("../data/catalunya-courts.json", import.meta.url), "utf8"))
    .filter(item => !excludedClubs.includes(item.id));
  const clubs = await prisma.club.findMany({ select: { id: true, name: true, censusId: true, active: true, federationId: true, managesCourtBookings: true } });
  const federation = await prisma.federation.findFirstOrThrow({ where: { code: "CAT" }, select: { id: true, active: true } });
  const plan = data.map((item) => {
    const names = [item.name, aliases[item.id]].filter(Boolean).map(normalize);
    const matches = clubs.filter((club) => club.censusId === item.id || names.includes(normalize(club.name)));
    if (matches.length > 1) throw new Error(`Ambiguous census match: ${item.id}`);
    return { item, existing: matches[0] };
  }).filter(({ item, existing }) => existing || item.availableCourts > 0);
  const playable = plan.filter(({ item }) => item.availableCourts > 0);
  const ids = playable.flatMap(({ existing }) => existing ? [existing.id] : []);
  const outside = clubs.filter((club) => !ids.includes(club.id));
  const resources = new Map();
  async function checkReservations(client) {
    const reservations = await client.courtReservation.findMany({ where: { status: "active", endsAt: { gt: new Date() } }, select: { clubId: true, courtNumber: true } });
    if (reservations.some(r => !resources.get(r.clubId)?.has(r.courtNumber))) throw new Error("A future reservation would lose its court; reconcile it first");
  }
  if (align) {
    const expected = Number(process.argv.find(arg => arg.startsWith("--expect-playable="))?.split("=")[1]);
    if (!expected || playable.length !== expected || !federation.active ||
      new Set(ids).size !== ids.length || new Set(data.map(item => item.id)).size !== data.length)
      throw new Error("Catalogue or expected playable count does not match; review before alignment");
    for (const { item, existing } of playable) {
      const usable = item.courts.filter(court => ["full", "partial"].includes(court.availability));
      if (usable.length !== item.availableCourts || usable.some(court => !/^[1-9]\d?$/.test(court.id)) ||
        (existing && existing.federationId !== federation.id)) throw new Error(`Verify inventory/federation for ${item.id}`);
      if (existing) resources.set(existing.id, new Set(usable.map(court => Number(court.id))));
    }
    await checkReservations(prisma);
  }
  console.log(JSON.stringify({ apply, align, playable: playable.length, courts: playable.reduce((s, p) => s + p.item.availableCourts, 0),
    create: plan.filter(p => !p.existing).length, ...(align ? { deactivate: outside.filter(c => c.active).map(c => c.name),
    enableBookings: playable.filter(p => !p.existing?.managesCourtBookings).length,
    deactivateFederations: await prisma.federation.count({ where: { active: true, id: { not: federation.id } } }) } : {}) }, null, 2));
  if (apply) await prisma.$transaction(async (tx) => {
    if (align) {
      await checkReservations(tx);
      await tx.club.updateMany({ where: { id: { in: outside.map(c => c.id) } }, data: { active: false, managesCourtBookings: false } });
      await tx.federation.updateMany({ where: { active: true, id: { not: federation.id } }, data: { active: false } });
    }
    for (const { item, existing } of plan) {
      const census = { censusId: item.id, censusAvailableCourts: item.availableCourts, courtPhotos: item.photos };
      const club = existing
        ? await tx.club.update({ where: { id: existing.id }, data: { ...census, ...(align && item.availableCourts > 0
          ? { availableCourts: item.availableCourts, managesCourtBookings: true } : {}) } })
        : await tx.club.create({ data: {
          ...census, name: item.name, city: item.city, province: item.province,
          address: item.address, phone: item.phone, websiteUrl: item.websiteUrl,
          latitude: item.latitude, longitude: item.longitude,
          postalCode: item.address?.match(/\b(0[89]\d{3}|17\d{3}|25\d{3}|43\d{3})\b/)?.[0] ?? null,
          federationId: federation.id, availableCourts: item.availableCourts ?? 0,
          managesCourtBookings: true, publicCourtAccess: !item.restricted
        } });
      await tx.censusCourt.deleteMany({ where: { clubId: club.id, sourceId: { notIn: item.courts.map(court => court.id) } } });
      for (const court of item.courts) await tx.censusCourt.upsert({
        where: { clubId_sourceId: { clubId: club.id, sourceId: court.id } },
        create: { clubId: club.id, sourceId: court.id, name: court.name, availability: court.availability },
        update: { name: court.name, availability: court.availability }
      });
    }
  }, { timeout: 90000, isolationLevel: "Serializable" });
} finally {
  await prisma.$disconnect();
}
