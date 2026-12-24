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

test("a finished turn rings once and does not remind", () => {
  const at = (t) => ({ needs: [], finishes: t < 5 ? [] : [{ key: "f1" }], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 600, at), [5]);
});

test("a finish that was not to be heard stays silent for good", () => {
  const at = (t) => ({ needs: [], finishes: [{ key: "f1", quiet: t < 50 }], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 100, at), []);
  const muted = (t) => ({ needs: [], finishes: [{ key: "f1" }, ...(t < 80 ? [] : [{ key: "f2" }])], quiet: t < 50 });
  assert.deepEqual(ring(new Chime(), 0, 100, muted), [80]);
});

test("a turn that ends with a question rings once, then reminds", () => {
  const at = () => ({ needs: need("a"), finishes: [{ key: "f1" }], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 600, at), [0, 120]);
});

test("what cannot be judged yet is decided on a later tick", () => {
  const seen = (quiet) => (t) => ({ needs: [{ key: "a", quiet: t < 3 ? null : quiet }], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 100, seen(false)), [3]);
  assert.deepEqual(ring(new Chime(), 0, 100, seen(true)), []);
});

test("an answer that is missing now and then does not swallow the reminder", () => {
  const at = (t) => ({ needs: [{ key: "a", quiet: t % 2 ? null : false }], quiet: false });
  assert.deepEqual(ring(new Chime(), 0, 300, at), [0, 120]);
});

test("a finished turn never swallows the alert that follows it, nor the other way round", () => {
  const chime = new Chime(), at = (now, needs, finishes) => chime.tick({ needs: needs.map((key) => ({ key, quiet: false })), finishes: finishes.map((key) => ({ key, quiet: false })), quiet: false }, now);
  assert.equal(at(0, [], ["turn 1"]), true);
  assert.equal(at(5000, ["approve"], []), true);
  assert.equal(at(11_000, [], ["turn 2"]), true);
  assert.equal(at(14_000, [], ["turn 2", "another session"]), false); // finishes still share a ring
});

test("what happens at almost the same time makes one sound", () => {
  const chime = new Chime(), finishes = [{ key: "turn", quiet: false }];
  assert.equal(chime.tick({ needs: [{ key: "ask", quiet: null }], finishes, quiet: false }, 0), true);
  assert.equal(chime.tick({ needs: [{ key: "ask", quiet: false }], finishes, quiet: false }, 1000), false);
});
