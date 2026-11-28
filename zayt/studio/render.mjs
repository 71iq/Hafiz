import fs from "node:fs";
import path from "node:path";
import { select, frameDir, nameFrame, mkdir, json, sha } from "./common.mjs";
import { sample, rest } from "./poses.mjs";
import { encode } from "./encode.mjs";
import { camera } from "./capture.mjs";

const jobs = select(process.argv.slice(2));
if (!jobs.length) throw Error("Specify pilot, all, an ID or an export key");
await camera(async (capture) => {
  for (const job of jobs) {
    const dir = frameDir(job),
      count = job.nominal_samples,
      hashes = [],
      poses = [];
    const style = { variant: job.variant };
    mkdir(dir);
    const reference = await capture(job.size, rest(), style, null, path.join(dir, "rest.png"));
    const seen = new Map([[JSON.stringify(rest()), { file: "rest.png", hash: reference }]]);
    for (let i = 0; i < count; i++) {
      const pose = sample(job, count === 1 ? 0 : (job.seconds * i) / (count - 1));
      const key = JSON.stringify(pose),
        file = nameFrame(i),
        prior = seen.get(key);
      if (prior) {
        fs.copyFileSync(path.join(dir, prior.file), path.join(dir, file));
        hashes.push(prior.hash);
      } else {
        const hash = await capture(job.size, pose, style, null, path.join(dir, file));
        hashes.push(hash);
        seen.set(key, { file, hash });
      }
      poses.push(pose);
    }
    if (hashes[0] !== reference || hashes.at(-1) !== reference) throw Error(job.key + " does not meet rest");
    json(path.join(dir, "capture.json"), { hashes, sequence: sha(hashes.join("\n")), poses });
    if (process.argv.includes("--encode")) encode(job);
    console.log(job.key, count);
  }
});
