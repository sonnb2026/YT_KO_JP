import test from "node:test";
import assert from "node:assert/strict";
import { isShort, durationSeconds, SHORT_MAX_SECONDS } from "./shorts.mjs";

test("durationSeconds", () => {
  assert.equal(durationSeconds("PT59S"), 59);
  assert.equal(durationSeconds("PT2M26S"), 146);
  assert.equal(durationSeconds("PT1H2M3S"), 3723);
  assert.equal(durationSeconds("P0D"), 0);
  assert.equal(durationSeconds(undefined), 0);
});

test("<= 3 phút là Short, > 3 phút là video thường", () => {
  assert.equal(SHORT_MAX_SECONDS, 180);
  assert.equal(isShort({ title: "x", duration: "PT60S" }), true);
  assert.equal(isShort({ title: "x", duration: "PT3M" }), true);
  assert.equal(isShort({ title: "x", duration: "PT3M1S" }), false);
  assert.equal(isShort({ title: "x", duration: "PT18M53S" }), false);
});

test("tiêu đề có #shorts là Short dù dài hơn 3 phút", () => {
  assert.equal(isShort({ title: "Yandex Go NOT WORKING!? #shorts #travel", duration: "PT5M" }), true);
  assert.equal(isShort({ title: "Trip #Short", duration: "PT10M" }), true);
  assert.equal(isShort({ title: "Top 10 shortlist", duration: "PT10M" }), false);
});

test("live / công chiếu chưa phát (thời lượng 0) không bị coi là Short", () => {
  assert.equal(isShort({ title: "Live stream", duration: "P0D" }), false);
  assert.equal(isShort({ title: "Premiere", duration: "PT0S" }), false);
});
