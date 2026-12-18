import test from "node:test";
import assert from "node:assert/strict";
import { formatPersianDateTime } from "./persian-date.js";

test("formats note timestamps with the Persian calendar and Persian digits", () => {
  const formatted = formatPersianDateTime(Date.UTC(2026, 11, 18, 12, 30));
  assert.match(formatted, /۱۴۰۵/);
  assert.match(formatted, /[۰-۹]/);
  assert.match(formatted, /آذر/);
});

test("returns a safe placeholder for missing or invalid timestamps", () => {
  assert.equal(formatPersianDateTime(null), "—");
  assert.equal(formatPersianDateTime(undefined), "—");
  assert.equal(formatPersianDateTime("not-a-date"), "—");
});
