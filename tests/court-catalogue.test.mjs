import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { courtPhotos, freeCourtNumbers, matchesCourtSearch, safeBookingReturn } from "../src/lib/court-catalogue.ts";

test("club search ignores accents, case and punctuation and can be cleared", () => {
  const club = { name: "Club Natació Sabadell", city: "Sabadell", province: "Barcelona" };
  assert.equal(matchesCourtSearch(club, "natacio BARCELONA"), true);
  assert.equal(matchesCourtSearch(club, "Girona"), false);
  assert.equal(matchesCourtSearch(club, ""), true);
});

test("availability removes overlaps but allows adjacent reservations", () => {
  const start = new Date("2026-12-14T09:00:00Z");
  const reservations = [
    { courtNumber: 1, startsAt: new Date("2026-12-14T09:30:00Z"), endsAt: new Date("2026-12-14T10:30:00Z") },
    { courtNumber: 2, startsAt: new Date("2026-12-14T08:00:00Z"), endsAt: start }
  ];
  assert.deepEqual(freeCourtNumbers(3, reservations, start), [2, 3]);
  assert.deepEqual(freeCourtNumbers(0, [], start), []);
});

test("booking return URLs cannot redirect outside SquashFlow", () => {
  const path = "/clubs/794a2d98-e01d-407d-80d2-0028233df324/book?date=2026-12-14&hour=9&court=1";
  assert.equal(safeBookingReturn(path), path);
  for (const value of ["//evil.example", "https://evil.example", "/\\evil.example", null, `${path}\n`]) assert.equal(safeBookingReturn(value), "/dashboard");
});

test("gallery accepts only local published court photos", () => {
  assert.equal(courtPhotos([{ url: "/courts/c01-abc.webp", alt: "Court" }]).length, 1);
  assert.deepEqual(courtPhotos([{ url: "javascript:alert(1)", alt: "Court" }]), []);
  assert.deepEqual(courtPhotos(null), []);
});

test("the census contains 39 usable facilities and 85 courts without private photos or home location", async () => {
  const catalogue = JSON.parse(await readFile(new URL("../data/catalunya-courts.json", import.meta.url), "utf8"));
  assert.equal(catalogue.filter((club) => club.availableCourts > 0).length, 39);
  assert.equal(catalogue.reduce((sum, club) => sum + (club.availableCourts ?? 0), 0), 85);
  const privateCourt = catalogue.find((club) => club.id === "c38");
  assert.equal(privateCourt.address, null);
  assert.equal(privateCourt.latitude, null);
  assert.deepEqual(privateCourt.photos, []);
  assert.equal(privateCourt.restricted, true);
  for (const club of catalogue) for (const photo of club.photos) {
    if (photo.court) assert.ok(club.courts.some((court) => court.id === photo.court && ["full", "partial"].includes(court.availability)), photo.url);
  }
});
