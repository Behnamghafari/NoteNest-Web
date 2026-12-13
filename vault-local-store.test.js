import test from "node:test";
import assert from "node:assert/strict";
import { getEncryptedVault, putEncryptedVault, removeEncryptedVault } from "./vault-local-store.js";

const fingerprint = "a".repeat(64);

test("rejects account identifiers that are not SHA-256 fingerprints", async () => {
  await assert.rejects(() => getEncryptedVault("gmail@example.com"), /fingerprint/);
  await assert.rejects(() => removeEncryptedVault(""), /fingerprint/);
  await assert.rejects(() => putEncryptedVault("short", "{}"), /fingerprint/);
});

test("rejects malformed encrypted documents before touching IndexedDB", async () => {
  await assert.rejects(() => putEncryptedVault(fingerprint, "not-json"), SyntaxError);
  await assert.rejects(() => putEncryptedVault(fingerprint, "[]"), /JSON object/);
});

test("requires ciphertext document text", async () => {
  await assert.rejects(() => putEncryptedVault(fingerprint, ""), /encrypted vault document/);
});
