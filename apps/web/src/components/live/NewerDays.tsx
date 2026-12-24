/**
 * How each forecast did when it was checked, unchanged, on 355 days it was not built on. The figures are from
 * docs/FORECAST_CHECK.md: change them only with a new run recorded there.
 */
export const CHECKED = "355 days, 10 July 2025 to 22 December 2026";

export function NewerDays({ passed, children }: { passed: boolean; children: React.ReactNode }) {
  return (
    <p className={`text-[15px] ${passed ? "text-dim" : "font-medium text-caution"}`}>
      <b>{passed ? "Held on newer days." : "Failed on newer days."}</b> {children} Checked on {CHECKED}, with the forecast built only on days before 18 November 2024.
    </p>
  );
}
