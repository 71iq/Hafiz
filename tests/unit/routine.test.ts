import { practiceRoutine, awakeRoutine, inRoutine } from "@/lib/engagement/routine";
import { timingStarts } from "@/lib/engagement/timing";
import { engagementTimes } from "@/lib/engagement/clock";
import { addDays, diffDays } from "@/lib/habit/dates";
import { CLOCK, D, at, widgetInput } from "../jest/widget-input";
const sample = (n: number, minute: (age: number) => number = () => 1080) =>
  timingStarts(
    Array.from({ length: n }, (_, i) => CLOCK.at(addDays(D, -i - 1), minute(i + 1))),
    CLOCK,
  );
const score = (n: number) => practiceRoutine(sample(n), CLOCK, D);
it("learns one start per prior date and increases the lead", () => {
  expect(score(3)).toBeNull();
  expect(practiceRoutine([...sample(3), ...sample(3), ...timingStarts([at(D, 15)], CLOCK)], CLOCK, D)).toBeNull();
  expect(score(4)).toMatchObject({ from: at(D, 17, 51), strong: false });
  expect(score(7)).toMatchObject({ from: at(D, 17, 45), strong: false });
  expect(score(14)).toEqual({ center: at(D, 18), from: at(D, 17, 30), until: at(D, 18, 45), strong: true });
  expect(inRoutine(score(14), at(D, 17, 30))).toBe(true);
  expect(inRoutine(score(14), at(D, 18, 45))).toBe(false);
  expect(practiceRoutine([...sample(14, () => 1170), ...sample(14)].reverse(), CLOCK, D)).toEqual(score(14));
});
it("distinguishes weekday routines, changing prayer anchors and an unreliable split", () => {
  expect(
    practiceRoutine(
      sample(28, (d) => (d % 7 ? 1080 : 840)),
      CLOCK,
      D,
    )?.center,
  ).toEqual(at(D, 14));
  expect(
    practiceRoutine(
      sample(14, (d) => (d % 2 ? 480 : 1200)),
      CLOCK,
      D,
    ),
  ).toBeNull();
  expect(
    practiceRoutine(
      sample(21, (d) => (d <= 3 ? 840 : 1080)),
      CLOCK,
      D,
    ),
  ).toBeNull();
  expect(practiceRoutine(sample(21).slice(0, -7), CLOCK, D)).toBeNull();
  const rows = sample(14, (d) => d + 360);
  expect(practiceRoutine(rows, CLOCK, D, (d) => (d === D ? 340 : 300 + diffDays(d, D)))?.center).toEqual(at(D, 6, 40));
  expect(practiceRoutine(rows, CLOCK, D, () => null)).toBeNull();
  expect(
    awakeRoutine(
      practiceRoutine(
        sample(14, () => 60),
        CLOCK,
        D,
      ),
      engagementTimes(widgetInput().clockInput, D),
    ),
  ).toBeNull();
});
