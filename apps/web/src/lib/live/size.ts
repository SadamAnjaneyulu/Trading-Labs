/** Whole lots that lose no more than `risk` rupees if price moves `move` points against them. Null until the inputs make sense. */
export function lotsFor(risk: number, move: number, lot: number): { perLot: number; lots: number } | null {
  if (!(risk > 0 && move > 0 && Number.isFinite(risk) && Number.isInteger(lot) && lot > 0)) return null;
  const perLot = move * lot;
  return { perLot, lots: Math.floor(risk / perLot) };
}
