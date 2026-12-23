/** A minutes setting's VALUE (0 or more, fractions allowed), else FALLBACK. */
export const minutesIn = (value: string | undefined, fallback: number): number => {
  const n = value == null || value === "" ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
