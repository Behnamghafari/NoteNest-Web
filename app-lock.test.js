import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createAppLockRecord, isValidAppLockPassword, verifyAppLockPassword
} from "./app-lock.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

test("app lock accepts only 4 to 8 ASCII letters and digits", () => {
  for (const password of ["Ab12", "A1b2C3d4", "1234", "abcd"]) {
    assert.equal(isValidAppLockPassword(password), true);
  }
  for (const password of ["abc", "123456789", "ab 12", "رمز۱۲۳۴", "abcd-12", ""]) {
    assert.equal(isValidAppLockPassword(password), false);
  }
});

test("app lock record verifies correct password and rejects incorrect password", async () => {
  const record = await createAppLockRecord("Ab12Cd");
  assert.equal(record.version, 1);
  assert.equal(record.kdf, "PBKDF2-HMAC-SHA256");
  assert.equal(await verifyAppLockPassword("Ab12Cd", record), true);
  assert.equal(await verifyAppLockPassword("ab12cd", record), false);
  assert.equal(await verifyAppLockPassword("wrong", record), false);
});

test("app lock rejects malformed or weakened verifier records", async () => {
  assert.equal(await verifyAppLockPassword("Ab12", null), false);
  const record = await createAppLockRecord("Ab12");
  assert.equal(await verifyAppLockPassword("Ab12", { ...record, iterations: 1 }), false);
  assert.equal(await verifyAppLockPassword("Ab12", { ...record, verifier: "bad!" }), false);
});
