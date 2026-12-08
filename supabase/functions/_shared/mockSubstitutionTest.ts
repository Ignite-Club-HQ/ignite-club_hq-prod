export const mockSubstitutionTestKind = "mock_substitution_test";
export const mockSubstitutionTestTitle = "Sub due";

export function personalSubstitutionDetails(input: unknown): { key: string; body: string } | undefined {
  if (!input || typeof input !== "object") return;
  const { key, preview } = input as { key?: unknown; preview?: unknown };
  if (typeof key !== "string" || !/^pitch-sub-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[12]-\d{1,5}-self$/.test(key)) return;
  if (typeof preview !== "string" || Array.from(preview).length > 140 || /[\u0000-\u001f\u007f]/.test(preview)) return;
  if (!preview.startsWith("Player off: ") || !preview.includes(" · Player on: ")) return;
  return { key, body: preview };
}
