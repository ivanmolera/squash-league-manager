import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { courtDateKey, addDaysToCourtDateKey, courtLocalDateTimeToUtc } from "../../src/lib/court-booking-time.ts";

const app = new URL(process.env.SQUASHFLOW_TEST_ORIGIN);
const db = new URL(process.env.DATABASE_URL);
if (db.username !== "squashflow_test" || db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1") throw new Error("Local test environment required");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const prisma = new PrismaClient();
const browser = await chromium.launch({ executablePath: process.env.CHROME_BINARY, headless: true });
const nextDay = addDaysToCourtDateKey(courtDateKey(new Date()), 1);
const reservationIds = [];
async function actor() {
  const token = randomBytes(32).toString("base64url");
  const user = await prisma.user.create({ data: {
    firebaseUid: randomUUID(), email: `${randomUUID()}@example.invalid`, emailVerified: true, displayName: "Test Player",
    roles: { create: { role: "player" } }, player: { create: { firstName: "Test", lastName: "Player", skillLevelConfirmed: true, skillLevel: 3 } },
    sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3600000) } }
  }, include: { player: true } });
  return { user, token };
}
async function context(width, token) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "es-ES" });
  const cookie = (name, value) => ({ name, value, url: app.href });
  await ctx.addCookies([cookie("slm_cookies_accepted", "true"), cookie("slm_locale", "es"), ...(token ? [cookie("slm_session", token)] : [])]);
  return ctx;
}
try {
  const proposer = await actor(), joiner = await actor();
  const clubs = await prisma.club.findMany({ where: { active: true, managesCourtBookings: true }, include: { censusCourts: true } });
  const publicClub = clubs.find(c => c.publicCourtAccess && c.city === "Terrassa");
  const restricted = clubs.find(c => !c.publicCourtAccess);
  assert.ok(publicClub && restricted);
  for (const club of [publicClub, restricted]) {
    const number = Number(club.censusCourts.find(c => ["partial", "full"].includes(c.availability)).sourceId);
    const occupied = await prisma.courtReservation.findMany({ where: { clubId: club.id, courtNumber: number, status: "active" }, select: { startsAt: true } });
    const startsAt = Array.from({ length: 13 }, (_, h) => courtLocalDateTimeToUtc(nextDay, 8+h)).find(s => !occupied.some(r => +r.startsAt === +s));
    assert.ok(startsAt);
    const reservation = await prisma.courtReservation.create({ data: {
      clubId: club.id, courtNumber: number, userId: proposer.user.id, playerId: proposer.user.player.id,
      startsAt, endsAt: new Date(startsAt.getTime() + 3600000), matchProposal: { create: {
        clubId: club.id, proposerPlayerId: proposer.user.player.id, proposerUserId: proposer.user.id, type: "competitive"
      } }
    } });
    reservationIds.push(reservation.id);
  }
  for (const width of [1440, 390]) {
    const ctx = await context(width);
    const page = await ctx.newPage();
    await page.goto(app.href);
    assert.equal(await page.locator(".city-tile").count(), 5);
    assert.equal(await page.locator(".home-court .court-count").count(), 38);
    const tiles = page.locator(".city-tiles");
    await tiles.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".city-cover")].every(i => i.complete && i.naturalWidth > 0));
    if (process.env.QA_OUTPUT) await tiles.screenshot({ path: `${process.env.QA_OUTPUT}/discovery-${width}.png` });
    await page.locator(".footer-entities").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".footer-entities img")].length === 3 && [...document.querySelectorAll(".footer-entities img")].every(i => i.complete && i.naturalWidth > 0));
    await page.locator('.city-tile[href$="Terrassa"]').click();
    await page.waitForURL("**/admin/clubs?city=Terrassa");
    await page.locator(".court-card").first().waitFor();
    assert.equal(await page.locator(".court-card").count(), 2);
    const heights = await page.locator(".court-card").evaluateAll(items => items.map(el => el.getBoundingClientRect().height));
    assert.ok(Math.max(...heights) - Math.min(...heights) < 1, `card heights at ${width}: ${heights}`);
    await page.goto(new URL("/open-matches", app).href);
    assert.ok(await page.locator(".open-match-card").count() > 0);
    assert.ok(!(await page.locator(".open-match-grid").innerText()).includes(restricted.name));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.QA_OUTPUT) await page.screenshot({ path: `${process.env.QA_OUTPUT}/matches-${width}.png` });
    await page.locator('select[name="type"]').selectOption("friendly");
    await page.locator(".match-filters button[type=submit]").click();
    await page.waitForURL(url => url.searchParams.get("type") === "friendly");
    await page.locator(".match-empty").waitFor();
    assert.equal(await page.locator(".open-match-card").count(), 0);
    await ctx.close();
  }
  const ctx = await context(1100, joiner.token);
  const page = await ctx.newPage();
  await page.goto(new URL("/open-matches?create=1", app).href);
  await page.locator('#pick-club select').selectOption(publicClub.id);
  await page.locator('#pick-club button').click();
  await page.waitForURL(`**/clubs/${publicClub.id}#reservas`);
  assert.ok(await page.locator("#reservas .court-booking-table th").count() > 1);
  await page.goto(new URL("/open-matches", app).href);
  await page.locator(`#match-club-${publicClub.id} .match-card-action button`).click();
  await page.waitForURL("**/bookings/**");
  assert.ok(await page.locator(".booking-ticket-qr img").count());
  const accepted = await prisma.matchProposal.count({ where: { clubId: publicClub.id, acceptorUserId: joiner.user.id, status: "accepted" } });
  assert.equal(accepted, 1);
  await ctx.close();
  console.log("Desktop/mobile: city assets and logos loaded, equal card heights, filters, member-only visibility, propose flow, join and QR confirmed.");
} finally {
  await browser.close();
  await prisma.courtReservation.deleteMany({ where: { id: { in: reservationIds } } });
  await prisma.$disconnect();
}
