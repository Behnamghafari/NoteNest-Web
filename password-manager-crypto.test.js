import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPasswordManagerMetadata, unlockPasswordManager,
  encryptPasswordManagerSnapshot, decryptPasswordManagerSnapshot
} from "./password-manager-crypto.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

test("Password Manager key requires both the Android root key and master password", async () => {
  const root = new Uint8Array(32).map((_, i) => i);
  const wrongRoot = new Uint8Array(32).map((_, i) => i + 3);
  const { metadata, key } = await createPasswordManagerMetadata(root, "master-pass");
  try {
    const unlocked = await unlockPasswordManager(root, "master-pass", metadata);
    try { assert.deepEqual(unlocked, key); } finally { unlocked.fill(0); }
    await assert.rejects(() => unlockPasswordManager(root, "wrong-pass", metadata));
    await assert.rejects(() => unlockPasswordManager(wrongRoot, "master-pass", metadata));
  } finally { root.fill(0); wrongRoot.fill(0); key.fill(0); }
});

test("Password Manager encrypted payload uses its independent AAD and detects tampering", async () => {
  const root = new Uint8Array(32).fill(9);
  const { metadata, key } = await createPasswordManagerMetadata(root, "master-pass");
  const plain = new TextEncoder().encode("secret record");
  try {
    const encrypted = await encryptPasswordManagerSnapshot(key, plain);
    assert.equal(JSON.stringify(encrypted).includes("secret record"), false);
    const restored = await decryptPasswordManagerSnapshot(key, encrypted);
    try { assert.deepEqual(restored, plain); } finally { restored.fill(0); }
    const changed = { ...encrypted, ciphertext: encrypted.ciphertext.slice(0, -2) + "AA" };
    await assert.rejects(() => decryptPasswordManagerSnapshot(key, changed));
    const unlocked = await unlockPasswordManager(root, "master-pass", metadata);
    try { assert.deepEqual(unlocked, key); } finally { unlocked.fill(0); }
  } finally { root.fill(0); key.fill(0); plain.fill(0); }
});

test("Password Manager metadata rejects unsupported KDF parameters", async () => {
  const root = new Uint8Array(32).fill(4);
  const { metadata, key } = await createPasswordManagerMetadata(root, "master-pass");
  try {
    await assert.rejects(() => unlockPasswordManager(root, "master-pass", { ...metadata, iterations: 1 }));
  } finally { root.fill(0); key.fill(0); }
});
