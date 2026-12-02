import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key)
};
// Sync 1.5.2: formatRating formatea con Intl usando la locale del sistema
// (I18n.getLocale() → navigator.languages), y upstream corre su CI en un
// runner con locale en-US. En una máquina es-* Intl escribe "7,5" y el test
// cae aunque el código sea exactamente el de upstream. Se fija la locale del
// entorno — la misma técnica que ratingDialogAmbientDismiss.test.mjs, que ya
// inyecta navigator.language "en-US" — sin tocar ninguna aserción.
Object.defineProperty(globalThis.navigator, "language", {
  get: () => "en-US",
  configurable: true
});
Object.defineProperty(globalThis.navigator, "languages", {
  get: () => ["en-US"],
  configurable: true
});
const { nextRatingValue, formatRating } = await import("../js/ui/components/ratingDialog.js");

// Android RatingStars select() and formatRating (c4b07d284).
test("stars move one point at a time within 1..10, digits jump and 0 means 10", () => {
  assert.equal(nextRatingValue(0, { step: 1 }), 1);
  assert.equal(nextRatingValue(1, { step: -1 }), 1);
  assert.equal(nextRatingValue(10, { step: 1 }), 10);
  assert.equal(nextRatingValue(5, { step: 1 }, true), 4, "RTL reverses Left/Right");
  assert.equal(nextRatingValue(3, { digit: 7 }), 7);
  assert.equal(nextRatingValue(3, { digit: 0 }), 10);
  assert.equal(formatRating(8), "8");
  assert.equal(formatRating(7.5), "7.5");
});
