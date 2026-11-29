// An uneven fan keeps the sparks separated and the space above the twig clear.
export const sparkTracks = [
  [-1.28, 0.29],
  [0.85, 0.83],
  [-0.9, 0.81],
  [1.34, 0.18],
  [-1.16, -0.28],
  [0.46, 1.12],
  [1.2, -0.39],
  [-0.41, 1.05],
];

// The same projected centers drive the studio sprites and their optional Rive color accents.
export function sparkleAt(pose, index) {
  const t = (pose.burst - 0.028 * (index % 3)) / (1 - 0.028 * (index % 3));
  if (index >= pose.sparkleCount || t <= 0 || t >= 1) return null;
  const theta = ((index + 0.4) / pose.sparkleCount) * Math.PI;
  if (pose.crown > 0)
    return {
      x: Math.cos(theta) * (0.52 + 0.94 * t),
      y: 1.38 + 0.72 * Math.sin(theta) + (0.76 + 0.72 * Math.sin(theta)) * Math.sin(Math.PI * t),
      radius: 0.115 * Math.sin(Math.PI * t) ** 0.55,
      theta,
      opacity: 1,
    };
  const [x, y] = sparkTracks[index];
  const outward = 0.52 + 0.62 * (1 - (1 - t) ** 2);
  const single = pose.sparkleCount === 1;
  return {
    x: single ? -0.83 - 0.4 * t : x * outward,
    y: single ? 2.1 + 0.39 * Math.sin(Math.PI * t) : 1.8 + y * outward - 0.22 * t * t,
    scale: (1.13 + 0.32 * Math.sin(Math.PI * t)) * (1 - 0.48 * t) * (index % 3 === 1 ? 0.8 : 1) * (single ? 1.72 : 1),
    opacity: Math.min(1, t / 0.19) * (1 - t * t),
  };
}
