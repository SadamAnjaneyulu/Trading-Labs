/** A log move up or down, in points from a price. */
export const touchPoints = (move: number, from: number) => ({ up: from * Math.expm1(move), down: -from * Math.expm1(-move) });
