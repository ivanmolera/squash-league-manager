import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { courtDateKey, addDaysToCourtDateKey, courtLocalDateTimeToUtc, courtSlots, courtSlotEnd, overlapsCourtSlot } from "../../src/lib/court-booking-time.ts";

const app = new URL(process.env.SQUASHFLOW_TEST_ORIGIN);
const db = new URL(process.env.DATABASE_URL);
if (db.username !== "squashflow_test" || db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1") throw new Error("Local test environment required");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const prisma = new PrismaClient();
const browser = await chromium.launch({ executablePath: process.env.CHROME_BINARY, headless: true });
const nextDay = addDaysToCourtDateKey(courtDateKey(new Date()), 1);
const reservationIds = [];
const actors = [];
let restoreClub;
async function actor() {
  const token = randomBytes(32).toString("base64url");
  const user = await prisma.user.create({ data: {
    firebaseUid: randomUUID(), email: `${randomUUID()}@example.invalid`, emailVerified: true, displayName: "Test Player",
    roles: { create: { role: "player" } }, player: { create: { firstName: "Test", lastName: "Player", skillLevelConfirmed: true, skillLevel: 3 } },
    sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3600000) } }
  }, include: { player: true } });
  actors.push(user);
  return { user, token };
}
async function context(width, token, language = "es") {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "es-ES" });
  const cookie = (name, value) => ({ name, value, url: app.href });
  await ctx.addCookies([cookie("slm_cookies_accepted", "true"), cookie("slm_locale", language), ...(token ? [cookie("slm_session", token)] : [])]);
  return ctx;
}
try {
  const proposer = await actor(), joiner = await actor();
  const clubs = await prisma.club.findMany({ where: { active: true, managesCourtBookings: true }, include: { censusCourts: true } });
  const publicClub = clubs.find(c => c.publicCourtAccess && c.city === "Terrassa");
  const restricted = clubs.find(c => !c.publicCourtAccess);
  assert.ok(publicClub && restricted);
  restoreClub = { id: publicClub.id, data: { managerPlayerId: publicClub.managerPlayerId, logoUrl: publicClub.logoUrl } };
  await prisma.club.update({ where: { id: publicClub.id }, data: { managerPlayerId: proposer.user.player.id, logoUrl: "/icon.svg" } });
  let publicProposal;
  for (const club of [publicClub, restricted]) {
    const number = Number(club.censusCourts.find(c => ["partial", "full"].includes(c.availability)).sourceId);
    const occupied = await prisma.courtReservation.findMany({ where: { clubId: club.id, courtNumber: number, status: "active" }, select: { startsAt: true, endsAt: true } });
    const startsAt = courtSlots.map(s => courtLocalDateTimeToUtc(nextDay, s.hour, s.minute)).find(s => !occupied.some(r => overlapsCourtSlot(r, s)));
    assert.ok(startsAt);
    const reservation = await prisma.courtReservation.create({ data: {
      clubId: club.id, courtNumber: number, userId: proposer.user.id, playerId: proposer.user.player.id,
      startsAt, endsAt: courtSlotEnd(startsAt), matchProposal: { create: {
        clubId: club.id, proposerPlayerId: proposer.user.player.id, proposerUserId: proposer.user.id, type: "competitive"
      } }
    }, include: { matchProposal: true } });
    if (club === publicClub) publicProposal = reservation.matchProposal.id;
    reservationIds.push(reservation.id);
  }
  const selections = new Set();
  for (const [width, language, creditsLabel] of [[1440, "es", "Créditos de las fotografías"], [620, "ca", "Crèdits de les fotografies"], [390, "en", "Photo credits"]]) {
    const ctx = await context(width, undefined, language);
    const page = await ctx.newPage();
    await page.goto(app.href);
    assert.equal(await page.locator(".city-tile").count(), 5);
    for (let load = 0; load < 2; load++) {
      if (load) await page.reload();
      const links = await page.locator(".home-court").evaluateAll(cards => cards.map(c => c.getAttribute("href")).sort());
      assert.equal(new Set(links).size, 4);
      assert.equal(await page.locator(".home-court .court-count").count(), 4);
      assert.ok(links.every(link => clubs.some(c => link === `/clubs/${c.id}`)));
      selections.add(links.join("|"));
    }
    assert.equal(await page.locator(".home-court-section details").count(), 0);
    assert.equal(await page.locator(".home-section-heading a").getAttribute("href"), "/admin/clubs");
    assert.equal(await page.locator(".discovery-totals dd").last().innerText(), "37");
    const tiles = page.locator(".city-tiles");
    await tiles.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".city-cover")].every(i => i.complete && i.naturalWidth > 0));
    if (process.env.QA_OUTPUT) await tiles.screenshot({ path: `${process.env.QA_OUTPUT}/discovery-${width}.png` });
    await page.locator(".footer-entities").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".footer-entities img")].length === 3 && [...document.querySelectorAll(".footer-entities img")].every(i => i.complete && i.naturalWidth > 0));
    const credits = page.getByRole("link", { name: creditsLabel, exact: true });
    assert.equal(await credits.count(), 1);
    assert.equal(await page.locator(".footer-brand span + a").innerText(), creditsLabel);
    await credits.click();
    await page.waitForURL("**/photo-credits");
    assert.equal(await page.locator("main h1").innerText(), creditsLabel);
    assert.equal(await page.locator('.photo-credits li a[href^="https://commons.wikimedia.org/wiki/File:"]').count(), 5);
    assert.equal(await page.locator('.photo-credits li a[href^="https://creativecommons.org/"]').count(), 5);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goBack();
    await page.locator('.city-tile[href$="Terrassa"]').click();
    await page.waitForURL("**/admin/clubs?city=Terrassa");
    await page.locator(".court-card").first().waitFor();
    assert.equal(await page.locator(".court-card").count(), 2);
    await page.goto(new URL(`/admin/clubs?city=Terrassa&date=${nextDay}&map=0`, app).href);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator(".court-card-manager").count(), 1);
    assert.match(await page.locator(".court-card-manager").innerText(), /:\nTest Player$/);
    const card = page.locator(".court-card").filter({ has: page.getByRole("heading", { name: publicClub.name, exact: true }) });
    const crest = card.locator(".court-card-info img");
    assert.equal(await crest.getAttribute("src"), "/icon.svg");
    await crest.evaluate(img => img.decode());
    const logoBox = await crest.boundingBox(), titleBox = await card.locator(".court-card-title").boundingBox();
    assert.equal(logoBox.width, 60);
    assert.ok(logoBox.y >= titleBox.y + titleBox.height);
    assert.ok(Math.abs((logoBox.x + logoBox.width) - (titleBox.x + titleBox.width)) < 1);
    const otherClub = clubs.find(c => c.city === "Terrassa" && c.id !== publicClub.id);
    assert.equal(await page.locator(".court-card").filter({ has: page.getByRole("heading", { name: otherClub.name, exact: true }) }).locator(".court-card-info img").count(), otherClub.logoUrl ? 1 : 0);
    const checkAlignment = async () => {
      const positions = await page.locator(".court-card").evaluateAll(items => items.map(card => {
        const box = card.getBoundingClientRect();
        return [box.height, ...[".court-quick-slots", ".court-quick-slots a", ".court-card-link"].map(s => card.querySelector(s).getBoundingClientRect().top - box.top)];
      }));
      positions[0].forEach((value, i) => assert.ok(Math.abs(value - positions[1][i]) < 1, `card alignment at ${width}: ${JSON.stringify(positions)}`));
    };
    await checkAlignment();
    if (process.env.QA_OUTPUT) await page.locator(".court-card-grid").screenshot({ path: `${process.env.QA_OUTPUT}/slot-alignment-${width}.png` });
    // A club with just one remaining time must keep the same first row.
    await page.locator(".court-card").first().locator(".court-quick-slots a").evaluateAll(links => links.slice(1).forEach(a => a.remove()));
    await checkAlignment();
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
  assert.ok(selections.size > 1, "Featured court selection should vary across fresh page loads");
  const ctx = await context(1100, joiner.token);
  const page = await ctx.newPage();
  await page.goto(new URL("/open-matches?create=1", app).href);
  await page.locator('#pick-club select').selectOption(publicClub.id);
  await page.locator('#pick-club button').click();
  await page.waitForURL(`**/clubs/${publicClub.id}#reservas`);
  assert.equal(await page.locator("#reservas .court-booking-table tbody tr").count(), 17);
  await page.goto(new URL(`/admin/clubs?city=Terrassa&date=${nextDay}&map=0`, app).href);
  await page.locator('select[name="hour"]').selectOption("08:45");
  await page.locator(".catalogue-filters button[type=submit]").click();
  await page.waitForURL(url => url.searchParams.get("hour") === "08:45");
  const quick = page.locator(`.court-quick-slots a[href*="${publicClub.id}"]`);
  assert.equal(await quick.count(), 1);
  assert.match(await quick.innerText(), /08:45\s+45 min/);
  await quick.click();
  await page.waitForURL(url => url.searchParams.get("minute") === "45" && url.pathname.endsWith("/book"));
  assert.match(await page.locator(".booking-confirmation-data").innerText(), /08:45 - 09:30 · 45 min/);
  await page.locator(".booking-confirmation-data form button").click();
  await page.waitForURL("**/bookings/**");
  const direct = await prisma.courtReservation.findUniqueOrThrow({ where: { id: new URL(page.url()).pathname.split("/").pop() } });
  reservationIds.push(direct.id);
  assert.equal(+direct.startsAt, +courtLocalDateTimeToUtc(nextDay, 8, 45));
  assert.equal(+direct.endsAt, +courtSlotEnd(direct.startsAt));
  assert.ok(await page.locator(".booking-ticket-qr img").count());
  await page.goto(new URL(`/clubs/${publicClub.id}/book?date=${nextDay}&hour=9&court=${direct.courtNumber}`, app).href);
  assert.equal(await page.locator(".booking-confirmation-data form").count(), 0);
  assert.ok(await page.locator(".booking-confirmation-data [role=alert]").isVisible());
  await page.goto(new URL("/open-matches", app).href);
  await page.locator(`.match-card-action form:has(input[value="${publicProposal}"]) button`).click();
  await page.waitForURL("**/bookings/**");
  assert.ok(await page.locator(".booking-ticket-qr img").count());
  const accepted = await prisma.matchProposal.count({ where: { clubId: publicClub.id, acceptorUserId: joiner.user.id, status: "accepted" } });
  assert.equal(accepted, 1);
  await page.goto(new URL(`/clubs/${publicClub.id}?bookingDate=${nextDay}#reservas`, app).href);
  const row = page.locator("#reservas tbody tr").filter({ has: page.getByRole("rowheader", { name: "11:45", exact: true }) });
  const picker = row.locator("details").first();
  await picker.locator("summary").click();
  const form = await picker.locator(".slot-booking-form").evaluate(el => Object.fromEntries(new FormData(el)));
  await picker.locator(".slot-booking-form button").click();
  await page.waitForURL(url => url.pathname === `/clubs/${publicClub.id}` && url.searchParams.get("bookingNotice") === "proposed");
  assert.ok(await page.locator("#reservas [role=status]").isVisible());
  await page.waitForFunction(() => [...document.querySelectorAll("#reservas tbody tr")].find(r => r.querySelector("th")?.textContent === "11:45")?.querySelector(".reserved-slot"));
  const proposed = await prisma.courtReservation.findFirstOrThrow({ where: { userId: joiner.user.id, startsAt: courtLocalDateTimeToUtc(nextDay, 11, 45), matchProposal: { is: { type: "friendly" } } } });
  assert.equal(+proposed.endsAt, +courtSlotEnd(proposed.startsAt));
  const duplicate = await ctx.request.post(new URL("/open-matches/propose", app).href, { form, headers: { Origin: app.origin }, maxRedirects: 0 });
  assert.equal(duplicate.status(), 303);
  assert.match(duplicate.headers().location, /bookingNotice=proposalFailed/);
  assert.equal(await prisma.courtReservation.count({ where: { clubId: publicClub.id, startsAt: proposed.startsAt, courtNumber: proposed.courtNumber } }), 1);
  await ctx.close();
  console.log("Desktop, tablet, mobile: four random courts per load, club crests, translated footer credits, aligned slots, 45-minute bookings and QR verified.");
} finally {
  await browser.close();
  if (restoreClub) await prisma.club.update({ where: { id: restoreClub.id }, data: restoreClub.data });
  await prisma.courtReservation.deleteMany({ where: { OR: [{ id: { in: reservationIds } }, { userId: { in: actors.map(u => u.id) } }] } });
  await prisma.user.deleteMany({ where: { id: { in: actors.map(u => u.id) } } });
  await prisma.player.deleteMany({ where: { id: { in: actors.map(u => u.player.id) } } });
  await prisma.$disconnect();
}
