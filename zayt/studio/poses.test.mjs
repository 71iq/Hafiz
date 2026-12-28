import assert from "node:assert/strict";
import test from "node:test";
import { idlePose, practiceNames, rest, sample, stillPose } from "./poses.mjs";

test("a hop compresses the drop, then the lower layers settle after contact", () => {
  const hop = { id: "A06", seconds: 1.6 };
  const frames = Array.from({ length: 39 }, (_, i) => sample(hop, i / 24));
  const landing = frames.findIndex((p, i) => i > 0 && !p.root[1] && frames[i - 1].root[1] > 0);
  assert.ok(landing > 0);
  const grounded = frames.slice(landing);
  const peak = (values) => values.indexOf(Math.max(...values));
  const squash = peak(grounded.map((p) => 1 - p.height));
  const spread = peak(grounded.map((p) => p.pressure));
  assert.ok(spread > squash);
  assert.ok(grounded.slice(spread).some((p) => p.pressure < 0));
  assert.deepEqual(sample(hop, hop.seconds), rest());
});

test("sampling a turn out of order yields the same bend and leaf position", () => {
  const a = idlePose("curious", 0.86);
  assert.ok(Math.abs(a.bend) > 0.01);
  idlePose("curious", 2.41);
  sample({ id: "A07", seconds: 3 }, 0.61);
  assert.deepEqual(idlePose("curious", 0.86), a);
});

test("the drop returns to the poster shape at both ends of every idle loop", () => {
  for (const name of [...practiceNames, "rest", "warm", "wave", "eager", "sit", "shimmer", "milestone"]) {
    const held = stillPose(name);
    for (const t of [0, 4]) {
      const pose = idlePose(name, t);
      for (const key of ["height", "width", "pressure", "bend", "lean", "twig", "leaf", "leafFollower"]) {
        assert.ok(Math.abs(pose[key] - held[key]) < 1e-8, name + " " + key);
      }
    }
  }
});

test("the face and gestures match the still at each loop seam", () => {
  for (const name of [...practiceNames, "warm", "wave", "shimmer", "milestone"]) {
    const held = stillPose(name);
    for (const t of [0, 4]) {
      const p = idlePose(name, t);
      for (const [key, value] of Object.entries(held.face)) {
        assert.ok(Math.abs(p.face[key] - value) < 1e-8, name + " " + key);
      }
      for (const key of ["cheeks", "sweat", "spray", "scatter", "surprise", "fullness"]) {
        assert.ok(Math.abs(p[key] - held[key]) < 1e-8, name + " " + key);
      }
    }
  }
});
