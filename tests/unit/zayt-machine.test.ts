import { FIDGETS, MOMENTS, POSTURES, TRICKS, zaytMoment } from "@/lib/zayt/machine";

it("provides every engagement pose, a finite action and its resting posture", () => {
  expect(Object.keys(POSTURES)).toEqual(["rest", "warm", "wave", "eager", "sit", "shimmer", "milestone"]);
  expect(Object.keys(MOMENTS)).toEqual([
    "A04",
    "A06",
    "A06b",
    "A06c",
    "A07",
    "A08",
    "A08s",
    "A10",
    "A11",
    "A15",
    "A17",
    "A20",
    "A21",
  ]);
  expect(FIDGETS).toContain("blink");
  expect(zaytMoment("A11").pose).toBe("sit");
  expect(zaytMoment("A15").ms).toBeGreaterThan(zaytMoment("A07").ms);
  expect(zaytMoment("A07").ms).toBeGreaterThan(zaytMoment("A06").ms);
});

it("maps first-week days one through six and bounds older or missing progress", () => {
  expect([NaN, -1, 1, 2, 3, 4, 5, 6, 14].map((day) => zaytMoment("A20", day).trigger)).toEqual([
    "A20_1",
    "A20_1",
    "A20_1",
    "A20_2",
    "A20_3",
    "A20_4",
    "A20_5",
    "A20_6",
    "A20_6",
  ]);
});

it("there is one growth beat on the two highest celebration animations", () => {
  for (const [index, trick] of TRICKS.entries()) {
    for (const moment of ["A07", "A15"] as const)
      expect(zaytMoment(moment, 0, index + 1).trigger).toBe(`${moment}_${trick}`);
    expect(zaytMoment("A06", 0, index + 1).trigger).toBe("A06");
  }
  expect(zaytMoment("A07", 0, 0)).toMatchObject({ trigger: "A07", sparkle: 0 });
  expect(zaytMoment("A15", 0, 9)).toMatchObject({ trigger: "A15_splashCrown", sparkle: 1 });
  const colors = Array.from({ length: 25 }, (_, i) => zaytMoment("A15", 0, 9 + i).sparkle);
  expect(new Set(colors).size).toBe(colors.length);
  expect(Math.max(...colors)).toBeLessThan(5);
});
