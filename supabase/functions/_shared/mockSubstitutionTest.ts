export const mockSubstitutionTestKind = "mock_substitution_test";
export const mockSubstitutionTestTitle = "Mock substitution test";

const names = ["Alex Smith", "Jordan Lee", "Casey Brown", "Taylor Wilson", "Morgan Davis",
  "Riley Johnson", "Quinn Anderson", "Avery Thomas", "Cameron White", "Drew Martinez",
  "Jamie Garcia", "Peyton Robinson", "Skyler Clark"];

export function mockSubstitutionTestBody(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return;
  const { off, on } = input as { off?: number; on?: number };
  if (typeof off !== "number" || typeof on !== "number" || !Number.isInteger(off) || !Number.isInteger(on) || off === on) return;
  if (!names[off - 1] || !names[on - 1]) return;
  return `Player off: ${names[off - 1]} · Player on: ${names[on - 1]}`;
}
