// Two original, mono SoundPool cues. The drop is a damped water transient;
// the glint uses inharmonic glass partials struck almost at the same time.
import path from "node:path";
import { androidRes, save } from "./common.mjs";
const rate = 48000,
  tau = 2 * Math.PI;
function filter(input, b, a) {
  const out = new Float64Array(input.length);
  for (let i = 0; i < input.length; i++)
    out[i] =
      b[0] * input[i] +
      b[1] * (input[i - 1] || 0) +
      b[2] * (input[i - 2] || 0) -
      a[0] * (out[i - 1] || 0) -
      a[1] * (out[i - 2] || 0);
  return out;
}
// BS.1770 K-weighting at 48 kHz, 400 ms blocks with 75% overlap.
function loudness(samples) {
  const shelf = filter(
    samples,
    [1.53512485958697, -2.69169618940638, 1.19839281085285],
    [-1.69065929318241, 0.73248077421585],
  );
  const signal = filter(shelf, [1, -2, 1], [-1.99004745483398, 0.99007225036621]),
    energy = [];
  for (let start = 0; start + 19200 <= signal.length; start += 4800) {
    let power = 0;
    for (let i = start; i < start + 19200; i++) power += signal[i] ** 2;
    energy.push(power / 19200);
  }
  const mean = (a) => a.reduce((sum, n) => sum + n, 0) / a.length;
  const absolute = energy.filter((n) => n > 10 ** ((-70 + 0.691) / 10));
  return -0.691 + 10 * Math.log10(mean(absolute.filter((n) => n >= mean(absolute) / 10)));
}
for (const name of ["drop", "glint"]) {
  const duration = name === "drop" ? 0.5 : 0.62,
    samples = new Float64Array(Math.round(rate * duration));
  let seed = 0x5a617974,
    lastNoise = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate,
      attack = 1 - Math.exp(-t * 450);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    const impulse = (noise - lastNoise) * 0.08 * Math.exp(-t * 130);
    lastNoise = noise;
    let voice;
    if (name === "drop") {
      const phase = 298 * t + 17.2 * (1 - Math.exp(-26 * t));
      voice =
        0.83 * Math.sin(tau * phase) * Math.exp(-t * 12.5) +
        0.21 * Math.sin(tau * (phase * 1.63 + 0.18)) * Math.exp(-t * 24);
    } else {
      voice = 0;
      for (const [hz, gain, decay, delay] of [
        [1287, 0.54, 12, 0],
        [2123, 0.28, 17, 0.008],
        [3389, 0.17, 24, 0.016],
        [1001, 0.14, 21, 0.033],
      ]) {
        const u = t - delay;
        if (u > 0) voice += gain * Math.sin(tau * hz * u) * (1 - Math.exp(-u * 620)) * Math.exp(-u * decay);
      }
    }
    samples[i] = (voice + impulse) * attack * Math.min(1, (duration - t) / 0.035);
  }
  const gain = 10 ** ((-18 - loudness(samples)) / 20);
  const pcm = Buffer.alloc(44 + samples.length * 2);
  pcm.write("RIFF");
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(samples.length * 2, 40);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    samples[i] *= gain;
    peak = Math.max(peak, Math.abs(samples[i]));
    pcm.writeInt16LE(Math.round(samples[i] * 32767), 44 + i * 2);
  }
  save(path.join(androidRes, "raw", "zayt_" + name + ".wav"), pcm);
  console.log(
    name,
    duration,
    "seconds,",
    loudness(samples).toFixed(2),
    "LUFS,",
    (20 * Math.log10(peak)).toFixed(2),
    "dBFS peak",
  );
}
