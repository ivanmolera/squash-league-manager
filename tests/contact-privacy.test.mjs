import assert from "node:assert/strict";
import test from "node:test";
import { ownsPlayerContact, playerProfileFields, privateContactUpdate } from "../src/lib/contact-privacy.ts";
import { publicAccountName } from "../src/lib/names.ts";

test("unclaimed and other people's contacts are private, including for administrative edits", () => {
  for (const [viewer, owner] of [[undefined, undefined], [null, null], ["admin", null], ["admin", "player"], ["other", "player"]]) {
    assert.equal(ownsPlayerContact(viewer, owner), false);
    assert.deepEqual(privateContactUpdate(viewer, owner, "new@example.test", "123"), {});
  }
  assert.deepEqual(privateContactUpdate("player", "player", "own@example.test", null), { contactEmail: "own@example.test", contactPhone: null });
  for (const key of ["contactEmail", "contactPhone", "user", "showContactPublic"]) assert.equal(key in playerProfileFields, false);
});

test("nameless accounts can be distinguished without exposing a contact as the label", () => {
  for (const displayName of [null, "", "private@example.test", "+34 600 111 111"]) {
    assert.equal(publicAccountName({ id: "01234567-abcd", displayName }), "#01234567");
  }
  assert.equal(publicAccountName({ id: "1", displayName: "Test Person" }), "Test Person");
});
