import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { availableCourtCount, bookingCourts, courtLabel, courtPhotos, matchesCourtSearch, safeBookingReturn } from "../src/lib/court-catalogue.ts";
import { freeCourtNumbers } from "../src/lib/court-booking-time.ts";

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
  assert.deepEqual(freeCourtNumbers([1, 2, 3], reservations, start), [2, 3]);
  assert.deepEqual(freeCourtNumbers([], [], start), []);
});

test("physical resource numbers, labels and administrative limits are preserved", () => {
  const censusCourts = [
    { sourceId: "4", availability: "full", name: "Pista A" }, { sourceId: "11", availability: "partial", name: "Pista 11" },
    { sourceId: "1", availability: "unusable", name: "Pista 1" }, { sourceId: "x", availability: "full", name: "Unknown" }
  ];
  assert.deepEqual(bookingCourts({ availableCourts: 9, censusAvailableCourts: 2, censusCourts }), [{ number: 4, label: "A" }, { number: 11, label: "11" }]);
  assert.equal(bookingCourts({ availableCourts: 1, censusAvailableCourts: 2, censusCourts }).length, 1);
  assert.deepEqual(bookingCourts({ availableCourts: 9, censusAvailableCourts: null, censusCourts }), []);
  assert.equal(courtLabel(4, censusCourts), "A");
  assert.equal(courtLabel(3, censusCourts), "3");
  const t = { oneAvailableCourt: "pista disponible", manyAvailableCourts: "pistas disponibles" };
  assert.equal(availableCourtCount(1, t), "1 pista disponible");
  assert.equal(availableCourtCount(2, t), "2 pistas disponibles");
});

test("booking return URLs cannot redirect outside SquashFlow", () => {
  const path = "/clubs/794a2d98-e01d-407d-80d2-0028233df324/book?date=2026-12-14&hour=9&court=1";
  assert.equal(safeBookingReturn(path), path);
  for (const matchPath of ["/open-matches", "/open-matches?create=1#pick-club"]) assert.equal(safeBookingReturn(matchPath), matchPath);
  assert.equal(safeBookingReturn("/open-matches?next=//example.test"), "/dashboard");
  for (const value of ["//evil.example", "https://evil.example", "/\\evil.example", null, `${path}\n`]) assert.equal(safeBookingReturn(value), "/dashboard");
});

test("gallery accepts only local published court photos", () => {
  assert.equal(courtPhotos([{ url: "/courts/c01-abc.webp", alt: "Court" }]).length, 1);
  assert.deepEqual(courtPhotos([{ url: "javascript:alert(1)", alt: "Court" }]), []);
  assert.deepEqual(courtPhotos(null), []);
});

test("catalogue includes 37 playable sites and 81 courts, excludes private and penitentiary facilities", async () => {
  const catalogue = JSON.parse(await readFile(new URL("../data/catalunya-courts.json", import.meta.url), "utf8"));
  const selection = JSON.parse(await readFile(new URL("../data/court-photo-selection.json", import.meta.url), "utf8"));
  assert.equal(catalogue.filter((club) => club.availableCourts > 0).length, 37);
  assert.equal(catalogue.reduce((sum, club) => sum + (club.availableCourts ?? 0), 0), 81);
  assert.equal(catalogue.some(club => ["c38", "x00"].includes(club.id)), false);
  assert.equal(catalogue.filter(club => club.photos.length).length, 37);
  for (const club of catalogue) for (const photo of club.photos) {
    assert.ok(selection[club.id]?.length);
    assert.ok((await readFile(new URL(`../public${photo.url}`, import.meta.url))).length > 0);
    if (photo.court) assert.ok(club.courts.some((court) => court.id === photo.court && ["full", "partial"].includes(court.availability)), photo.url);
  }
});
