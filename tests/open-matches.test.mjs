import assert from "node:assert/strict";
import test from "node:test";
import { canJoinOpenMatch, visibleMatchClubs } from "../src/lib/open-matches.ts";
import { groupByFederation } from "../src/lib/federation-groups.ts";

test("restricted offers are included only for active members of that club", () => {
  const memberships = [{ clubId: "mine" }];
  for (const p of [null, { active: false, memberships }]) assert.deepEqual(visibleMatchClubs(p).OR, [{ publicCourtAccess: true }, { id: { in: [] } }]);
  assert.deepEqual(visibleMatchClubs({ active: true, memberships }).OR[1], { id: { in: ["mine"] } });
});
test("only other active players can join; competitive tolerance is inclusive at two levels", () => {
  const player = { id: "a", active: true, skillLevelConfirmed: true, skillLevel: 3 };
  const match = { type: "competitive", proposerPlayer: { id: "b", skillLevelConfirmed: true, skillLevel: 5 } };
  assert.equal(canJoinOpenMatch(null, match), false);
  assert.equal(canJoinOpenMatch({ ...player, id: "b" }, match), false);
  assert.equal(canJoinOpenMatch({ ...player, active: false }, match), false);
  assert.equal(canJoinOpenMatch(player, match), true);
  assert.equal(canJoinOpenMatch({ ...player, skillLevel: 2.99 }, match), false);
  assert.equal(canJoinOpenMatch({ ...player, skillLevelConfirmed: false }, match), false);
  assert.equal(canJoinOpenMatch({ ...player, skillLevelConfirmed: false }, { ...match, type: "friendly" }), true);
});
test("club management groups by federation ID, sorts clubs and shows unassigned last", () => {
  const a = { name: "Catalana", id: "1" }, b = { name: "Aragonesa", id: "2" };
  const rows = [{ name: "Zeta", federation: a }, { name: "Independiente" }, { name: "Ares", federation: a }, { name: "Club", federation: b }];
  const result = groupByFederation(rows, "ca", "Sense federació");
  assert.deepEqual(result.map(g => g.id), ["2", "1", null]);
  assert.deepEqual(result[1].rows.map(r => r.name), ["Ares", "Zeta"]);
});
