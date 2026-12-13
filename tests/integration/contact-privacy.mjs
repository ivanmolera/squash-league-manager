// Run with a disposable migrated database and a local production build (next build/start).
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const db = new URL(process.env.DATABASE_URL);
const app = new URL(process.env.SQUASHFLOW_TEST_ORIGIN);
if (db.username !== "squashflow_test" || db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1") {
  throw new Error("Requires a disposable loopback test database and application");
}
const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
const secrets = [];
const tokens = new Map();
async function person(label, role, sports = true) {
  const email = `${tag}-${label}@example.invalid`;
  const phone = randomBytes(9).toString("hex");
  const contactEmail = `profile-${email}`;
  const contactPhone = `phone-${phone}`;
  const token = randomBytes(32).toString("base64url");
  secrets.push(email, phone, contactEmail, contactPhone);
  const user = await prisma.user.create({
    data: { email, firebaseUid: `test:${randomUUID()}`, phone, emailVerified: true, displayName: "Test " + label,
      sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3600000) } },
      roles: { create: { role } },
      player: { create: { firstName: "Test", lastName: label, isSportsProfile: sports, contactEmail, contactPhone, skillLevelConfirmed: true, skillLevel: 3 } } },
    include: { player: true }
  });
  tokens.set(label, token);
  return user;
}
async function check(path, viewer, { present = [], status = 200, rsc = false } = {}) {
  const res = await fetch(new URL(path, app), {
    headers: { ...(viewer ? { cookie: "slm_session=" + tokens.get(viewer) } : {}), ...(rsc ? { RSC: "1" } : {}) },
    redirect: "manual", signal: AbortSignal.timeout(90000)
  });
  const body = await res.text();
  assert.equal(res.status, status, `${viewer ?? "guest"} ${path}`);
  for (const value of secrets) {
    assert.equal(body.includes(value), present.includes(value), `contact visibility on ${path} as ${viewer ?? "guest"}`);
  }
}
try {
  const owner = await person("owner", "player");
  await person("other", "player");
  const manager = await person("manager", "manager");
  await person("federation", "manager_fed");
  await person("admin", "admin");
  const responsible = await person("responsible", "player", false);
  const withoutAccount = await prisma.player.create({ data: {
    firstName: "Unlinked", lastName: "Fixture", contactEmail: `unlinked-${tag}@example.invalid`, contactPhone: `private-${tag}`
  } });
  secrets.push(withoutAccount.contactEmail, withoutAccount.contactPhone);
  const accountOnlyEmail = `account-${tag}@example.invalid`;
  secrets.push(accountOnlyEmail);
  const accountOnly = await prisma.user.create({ data: { email: accountOnlyEmail, firebaseUid: randomUUID(), displayName: null } });
  await prisma.playerLinkRequest.create({ data: { userId: accountOnly.id, candidatePlayerId: withoutAccount.id,
    requestedFirstName: "Unlinked", requestedLastName: "Fixture", requestedEmail: accountOnlyEmail, matchScore: 90 } });
  const club = await prisma.club.findFirstOrThrow({ where: { active: true, censusAvailableCourts: { gt: 0 }, publicCourtAccess: true } });
  const phone = "club-phone-" + tag;
  const websiteUrl = `https://${tag}.example.invalid/club`;
  secrets.push(phone, websiteUrl);
  try {
    for (const showContactPublic of [true, false]) {
      await prisma.club.update({ where: { id: club.id }, data: { phone, websiteUrl, managerUserId: manager.id, showContactPublic } });
      for (const viewer of [null, "other", "manager", "federation", "admin"]) {
        const present = ["manager", "admin"].includes(viewer) ? [phone, websiteUrl] : [websiteUrl];
        for (const rsc of [false, true]) await check("/clubs/" + club.id, viewer, { present, rsc });
      }
    }
  } finally {
    secrets.splice(-2);
    await prisma.club.update({ where: { id: club.id }, data: {
      phone: club.phone, websiteUrl: club.websiteUrl, managerUserId: club.managerUserId, showContactPublic: club.showContactPublic
    } });
  }
  await prisma.club.update({ where: { id: club.id }, data: { managerUserId: manager.id } });
  await prisma.clubJoinRequest.create({ data: { clubId: club.id, playerId: owner.player.id } });
  const path = "/players/" + owner.player.id;
  for (const viewer of [null, "other", "manager", "federation", "admin", "owner"]) {
    const present = viewer === "owner" ? [owner.email, owner.phone] : [];
    for (const rsc of [false, true]) await check(path, viewer, { present, rsc });
    await check(path + "/edit", viewer, { present, status: viewer === "owner" || viewer === "admin" ? 200 : 404 });
    await check("/admin/players", viewer);
    await check("/clubs/" + club.id, viewer);
    await check("/players/" + responsible.player.id, viewer);
    await check("/players/" + withoutAccount.id, viewer);
  }
  await check("/players/" + responsible.player.id + "/edit", "responsible", { present: [responsible.email, responsible.phone] });
  await check("/players/" + responsible.player.id + "/edit", "admin");
  await check("/clubs/" + club.id + "/edit", "manager");
  await check("/admin/visibility?kind=users", "admin");
  await check("/admin/federations", "admin");
  await check("/admin/players/duplicates", "admin");
  await check("/open-matches", null);
  console.log("Privacy integration passed: guest, two players, club manager, federation manager, administrator; owned, unlinked and non-sports profiles; HTML and RSC.");
} finally {
  await prisma.$disconnect();
}
