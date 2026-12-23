const test = require("node:test");
const assert = require("node:assert/strict");
const { Chime } = require("../src/chime");

const SEC = 1000;
const need = (...keys) => keys.map((key) => ({ key }));
/** Ticks once a second and returns the seconds at which it rang. */
function ring(chime, from, to, at) {
  const rang = [];
  for (let t = from; t <= to; t++) if (chime.tick(at(t), t * SEC)) rang.push(t);
  return rang;
}

test("rings at once, again after two minutes, then never", () => {
  assert.deepEqual(ring(new Chime(), 0, 600, () => ({ needs: need("a"), quiet: false })), [0, 120]);
});

test("alerts within ten seconds share one ring, also the second time", () => {
  const at = (t) => ({ needs: need(...["a", "b", "c"].slice(0, 1 + Math.floor(t / 4))), quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 600, at), [0, 120]);
});

test("a later alert gets its own ring", () => {
  const at = (t) => ({ needs: t < 30 ? need("a") : need("a", "b"), quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 100, at), [0, 30]);
});

test("nothing while quiet, then the two-minute reminder", () => {
  const at = (t) => ({ needs: need("a"), quiet: t < 60 });
  assert.deepEqual(ring(new Chime(), 0, 600, at), [120]);
});

test("a reminder missed while quiet rings once the user leaves the terminal", () => {
  const at = (t) => ({ needs: need("a"), quiet: t < 300 });
  assert.deepEqual(ring(new Chime(), 0, 900, at), [300]);
});

test("a handled alert stops, and a new one starts over", () => {
  const at = (t) => ({ needs: t < 50 ? need("a") : t < 200 ? [] : need("b"), quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 600, at), [0, 200, 320]);
});

test("an alert the user is looking at does not silence the others", () => {
  const at = (t) => ({ needs: [{ key: "a", quiet: true }, ...(t < 30 ? [] : [{ key: "b", quiet: false }])], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 200, at), [30, 150]);
});
