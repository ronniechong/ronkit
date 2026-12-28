// Random numbers that are the same every time for the same seed.
export function newRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = state + 0x6d2b79f5 >>> 0;
    let t = Math.imul(state ^ state >>> 15, state | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32;
  };
  const chance = p => next() < p;
  const whole = (min, max) => min + Math.floor(next() * (max - min + 1));
  const pick = list => list[whole(0, list.length - 1)];
  const some = (list, p) => list.filter(() => chance(p));
  return { chance, whole, pick, some };
}
