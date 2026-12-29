export type IiMethod = "apple" | "google" | "microsoft";
export function iiMethod(value: unknown): IiMethod | undefined {
  return value === "apple" || value === "google" || value === "microsoft" ? value : undefined;
}
