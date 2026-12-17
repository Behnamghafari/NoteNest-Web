const ITERATIONS = 600_000;
const encoder = new TextEncoder();

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Invalid app-lock record.");
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)),
    character => character.charCodeAt(0));
  if (toBase64Url(bytes) !== value) throw new TypeError("Invalid app-lock encoding.");
  return bytes;
}

export function isValidAppLockPassword(password) {
  return typeof password === "string" && /^[A-Za-z0-9]{4,8}$/.test(password);
}

async function deriveVerifier(password, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]
  );
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256
  ));
}

export async function createAppLockRecord(password) {
  if (!isValidAppLockPassword(password)) {
    throw new TypeError("App-lock password must contain 4 to 8 ASCII letters or digits.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const verifier = await deriveVerifier(password, salt, ITERATIONS);
  try {
    return {
      version: 1,
      kdf: "PBKDF2-HMAC-SHA256",
      iterations: ITERATIONS,
      salt: toBase64Url(salt),
      verifier: toBase64Url(verifier)
    };
  } finally {
    verifier.fill(0);
  }
}

export async function verifyAppLockPassword(password, record) {
  if (!isValidAppLockPassword(password) || !record || record.version !== 1 ||
      record.kdf !== "PBKDF2-HMAC-SHA256" || !Number.isInteger(record.iterations) ||
      record.iterations < 100_000 || record.iterations > 2_000_000) return false;
  let salt;
  let expected;
  let actual;
  try {
    salt = fromBase64Url(record.salt);
    expected = fromBase64Url(record.verifier);
    if (salt.length !== 16 || expected.length !== 32) return false;
    actual = await deriveVerifier(password, salt, record.iterations);
    let difference = 0;
    for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
    return difference === 0;
  } catch {
    return false;
  } finally {
    actual?.fill(0);
    expected?.fill(0);
    salt?.fill(0);
  }
}
