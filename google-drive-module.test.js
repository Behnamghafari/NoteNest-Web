import test from "node:test";
import assert from "node:assert/strict";

test("Google Identity loader retries with a fresh script after a network failure", async () => {
  const scripts = [];
  let attempts = 0;
  globalThis.window = {};

  globalThis.document = {
    querySelector(selector) {
      return scripts.find(script =>
        !script.removed && selector.includes("data-notenest-google-identity")
      ) || null;
    },
    createElement(tag) {
      assert.equal(tag, "script");
      return {
        dataset: {},
        listeners: {},
        addEventListener(name, callback) {
          this.listeners[name] = callback;
        },
        remove() {
          this.removed = true;
        }
      };
    },
    head: {
      append(script) {
        scripts.push(script);
        attempts += 1;
        queueMicrotask(() => {
          if (attempts === 1) {
            script.listeners.error();
            return;
          }
          window.google = { accounts: { oauth2: {} } };
          script.listeners.load();
        });
      }
    }
  };

  const googleDrive = await import("./google-drive-module.js?loader-retry-test");
  await assert.rejects(
    googleDrive.prepareGoogleIdentity(),
    /بارگذاری سرویس ورود گوگل/
  );

  await googleDrive.prepareGoogleIdentity();
  assert.equal(attempts, 2);
  assert.equal(Boolean(window.google?.accounts?.oauth2), true);
});
