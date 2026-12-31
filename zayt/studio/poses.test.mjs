import assert from "node:assert/strict";
import test from "node:test";
import { idlePose, practiceNames, rest, routineNames, sample, stillPose } from "./poses.mjs";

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

test("each new gesture changes the silhouette and recovers its starting pose", () => {
  const silhouettes = new Set();
  for (const name of routineNames) {
    const held = stillPose(name);
    silhouettes.add(JSON.stringify([held.lean, held.arms, held.kick, held.height, held.cheeks]));
    const samples = Array.from({ length: 49 }, (_, frame) => idlePose(name, frame / 12));
    assert.ok(samples.some(p =>
      Math.abs(p.lean - held.lean) > 0.08 || Math.abs(p.height - held.height) > 0.04 ||
      Math.abs(p.arms[0] - held.arms[0]) > 30 || Math.abs(p.bead[1] - held.bead[1]) > 0.4), name);
    for (const pose of [samples[0], samples.at(-1)]) {
      for (const channel of ["root", "kick", "arms", "wrists", "bead"]) {
        assert.ok(pose[channel].every((value, i) => Math.abs(value - held[channel][i]) < 1e-8), name + " " + channel);
      }
    }
  }
  assert.equal(silhouettes.size, 9);
});
