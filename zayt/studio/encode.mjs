import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { out, bin, select, mkdir, frameDir, nameFrame } from "./common.mjs";

// Lossless alpha and colour let the final decoded canvas equal the first pixel for pixel.
function chunks(bytes) {
  const parts = [];
  for (let i = 12; i < bytes.length; ) {
    const size = bytes.readUInt32LE(i + 4);
    const end = i + 8 + size + (size % 2);
    parts.push(bytes.subarray(i, end));
    i = end;
  }
  return parts;
}

// A delta-coded endpoint can leave the previous RGB under zero alpha. Write the
// same full replacement canvas at each end so even straight RGBA matches A01.
function closeSeam(dest, job, dir) {
  const rest = execFileSync(path.join(bin, "cwebp"), [
    "-quiet",
    "-lossless",
    "-m",
    "3",
    path.join(dir, "rest.png"),
    "-o",
    "-",
  ]);
  const payload = chunks(rest).find((part) => part.toString("ascii", 0, 4) === "VP8L");
  const encoded = fs.readFileSync(dest),
    parts = chunks(encoded);
  const frames = parts.filter((part) => part.toString("ascii", 0, 4) === "ANMF");
  for (const part of [frames[0], frames.at(-1)]) {
    const header = Buffer.alloc(24);
    header.write("ANMF");
    header.writeUInt32LE(16 + payload.length, 4);
    header.writeUIntLE(job.size[0] - 1, 14, 3);
    header.writeUIntLE(job.size[1] - 1, 17, 3);
    part.copy(header, 20, 20, 23);
    header[23] = 2 | (part[23] & 1); // Replace; retain the encoder's disposal for the next delta.
    parts[parts.indexOf(part)] = Buffer.concat([header, payload]);
  }
  const result = Buffer.concat([encoded.subarray(0, 12), ...parts]);
  result.writeUInt32LE(result.length - 8, 4);
  fs.writeFileSync(dest, result);
}
export function encode(job, dir = frameDir(job), dest = path.join(out, job.media)) {
  mkdir(path.dirname(dest));
  if (job.mode === "still") {
    execFileSync(path.join(bin, "cwebp"), ["-quiet", "-lossless", "-m", "3", path.join(dir, nameFrame(0)), "-o", dest]);
    return;
  }
  const args = ["-loop", String(job.loop_count || 1), "-lossless", "-m", "2", "-kmax", "0"];
  const boundary = (i) => Math.round((job.seconds * 1000 * i) / job.nominal_samples);
  for (let i = 0; i < job.nominal_samples; i++)
    args.push("-d", String(boundary(i + 1) - boundary(i)), path.join(dir, nameFrame(i)));
  execFileSync(path.join(bin, "img2webp"), [...args, "-o", dest]);
  closeSeam(dest, job, dir);
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const jobs = select(process.argv.slice(2));
  if (!jobs.length) throw Error("No export selected");
  for (const job of jobs) {
    encode(job);
    console.log(job.key);
  }
}
