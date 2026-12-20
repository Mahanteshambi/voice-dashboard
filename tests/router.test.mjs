// Run with: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { route, apply } from "../web/router.js";

const vocab = JSON.parse(readFileSync(new URL("./vocab.fixture.json", import.meta.url)));
const cases = JSON.parse(readFileSync(new URL("./phrases.json", import.meta.url)));
const initial = { vars: {}, breakdown: "region" };

const sorted = (o) => Object.fromEntries(Object.entries(o).sort());

let passed = 0;
for (const c of cases) {
  test(c.say, () => {
    const action = route(c.say, vocab);
    if (c.expect_type) {
      assert.equal(action.type, c.expect_type, JSON.stringify(action));
    } else {
      const next = apply(structuredClone(c.start || initial), action, vocab, initial);
      assert.deepEqual(
        { vars: sorted(next.vars), breakdown: next.breakdown },
        { vars: sorted(c.expect.vars), breakdown: c.expect.breakdown },
        `action was ${JSON.stringify(action)}`,
      );
    }
    passed++;
  });
}

test("routing is fast (< 2 ms per phrase)", () => {
  const t = performance.now();
  for (let i = 0; i < 20; i++) for (const c of cases) route(c.say, vocab);
  const per = (performance.now() - t) / (20 * cases.length);
  assert.ok(per < 2, `${per.toFixed(3)} ms per phrase`);
});
