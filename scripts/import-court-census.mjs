import { readFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");
const dryRun = process.argv.includes("--dry-run");
if (apply === dryRun) throw new Error("Choose exactly one mode: --dry-run or --apply");
const normalize = (value) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const aliases = {
  c01: "Esquaix Tarragona", c03: "Tipi Park", c04: "SAF UAB", c07: "CN Sant Andreu",
  c09: "GEIEG", c13: "Squash Badalona", c14: "CEAC Castellet", c16: "CT Sabadell",
  c19: "CN Sabadell", c20: "CE Mediterrani", c28: "Can Busqué", c33: "CN Barcelona", x10: "Can Mèlich"
};

try {
  const data = JSON.parse(await readFile(new URL("../data/catalunya-courts.json", import.meta.url), "utf8"));
  const clubs = await prisma.club.findMany();
  const federation = await prisma.federation.findFirstOrThrow({ where: { code: "CAT" }, select: { id: true } });
  const plan = data.map((item) => {
    const names = [item.name, aliases[item.id]].filter(Boolean).map(normalize);
    const matches = clubs.filter((club) => club.censusId === item.id || names.includes(normalize(club.name)));
    if (matches.length > 1) throw new Error(`Ambiguous census match: ${item.id}`);
    return { item, existing: matches[0] };
  }).filter(({ item, existing }) => existing || item.availableCourts > 0);
  console.log(JSON.stringify({ apply, existing: plan.filter((entry) => entry.existing).length, create: plan.filter((entry) => !entry.existing).length,
    mapping: plan.map(({ item, existing }) => ({ census: item.id, name: existing?.name ?? item.name, action: existing ? "update census only" : "create without online booking" })) }, null, 2));
  if (apply) await prisma.$transaction(async (tx) => {
    for (const { item, existing } of plan) {
      const census = { censusId: item.id, censusAvailableCourts: item.availableCourts, courtPhotos: item.photos };
      const club = existing
        ? await tx.club.update({ where: { id: existing.id }, data: census })
        : await tx.club.create({ data: {
          ...census, name: item.name, city: item.city, province: item.province,
          address: item.address, phone: item.phone, websiteUrl: item.websiteUrl,
          latitude: item.latitude, longitude: item.longitude,
          postalCode: item.address?.match(/\b(0[89]\d{3}|17\d{3}|25\d{3}|43\d{3})\b/)?.[0] ?? null,
          federationId: federation.id, availableCourts: item.availableCourts ?? 0,
          managesCourtBookings: false, publicCourtAccess: !item.restricted
        } });
      for (const court of item.courts) await tx.censusCourt.upsert({
        where: { clubId_sourceId: { clubId: club.id, sourceId: court.id } },
        create: { clubId: club.id, sourceId: court.id, name: court.name, availability: court.availability },
        update: { name: court.name, availability: court.availability }
      });
    }
  }, { timeout: 60000 });
} finally {
  await prisma.$disconnect();
}
