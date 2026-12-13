import assert from "node:assert/strict";
import test from "node:test";
import { COURT_SLOT_MINUTES, courtBookingUrl, courtLocalDateTimeToUtc, courtSlotEnd, courtSlots, formatCourtBookingTime, freeCourtNumbers, isBookableCourtSlot } from "../src/lib/court-booking-time.ts";
import { safeBookingReturn } from "../src/lib/court-catalogue.ts";

test("the full day fits 17 consecutive 45-minute slots, including in summer and winter time", () => {
  assert.equal(COURT_SLOT_MINUTES, 45);
  assert.equal(courtSlots.length, 17);
  assert.equal(courtSlots[0].time, "08:00");
  assert.equal(courtSlots.at(-1).time, "20:00");
  for (const date of ["2026-03-29", "2026-10-25"]) {
    const opens = courtLocalDateTimeToUtc(date, 8);
    for (const [i, slot] of courtSlots.entries()) {
      const start = courtLocalDateTimeToUtc(date, slot.hour, slot.minute);
      assert.equal(+start, +opens + i * 45 * 60_000);
      assert.equal(formatCourtBookingTime(start), slot.time);
      assert.equal(formatCourtBookingTime(courtSlotEnd(start)), courtSlots[i + 1]?.time ?? "20:45");
      assert.equal(isBookableCourtSlot(start, opens), true);
    }
  }
});

test("only on-grid future starts in the current or next Madrid week can be booked", () => {
  const date = "2026-12-14";
  const now = courtLocalDateTimeToUtc(date, 8, 44);
  assert.equal(isBookableCourtSlot(courtLocalDateTimeToUtc(date, 8, 45), now), true);
  for (const [hour, minute] of [[7, 15], [8, 0], [9, 0], [20, 45], [21, 0]]) {
    assert.equal(isBookableCourtSlot(courtLocalDateTimeToUtc(date, hour, minute), now), false);
  }
  assert.equal(isBookableCourtSlot(new Date(+courtLocalDateTimeToUtc(date, 8, 45) + 1), now), false);
  assert.equal(isBookableCourtSlot(new Date(NaN), now), false);
  assert.equal(isBookableCourtSlot(courtLocalDateTimeToUtc("2026-12-27", 20), now), true);
  assert.equal(isBookableCourtSlot(courtLocalDateTimeToUtc("2026-12-28", 8), now), false);
});

test("a legacy hourly ticket blocks all overlapping slots but never an adjacent one", () => {
  const at = (h, m) => courtLocalDateTimeToUtc("2026-12-14", h, m);
  const legacy = { courtNumber: 1, startsAt: at(9, 0), endsAt: at(10, 0) };
  for (const start of [at(8, 45), at(9, 30)]) assert.deepEqual(freeCourtNumbers([1, 2], [legacy], start), [2]);
  const next = { courtNumber: 1, startsAt: at(8, 45), endsAt: at(9, 30) };
  for (const start of [at(8, 0), at(9, 30)]) assert.deepEqual(freeCourtNumbers([1], [next], start), [1]);
});

test("the confirmation and login return preserve the selected minutes and court", () => {
  const id = "794a2d98-e01d-407d-80d2-0028233df324";
  const path = courtBookingUrl(id, "2026-12-14", courtSlots[1], 2);
  assert.equal(path, `/clubs/${id}/book?date=2026-12-14&hour=8&minute=45&court=2`);
  assert.equal(safeBookingReturn(path), path);
});
