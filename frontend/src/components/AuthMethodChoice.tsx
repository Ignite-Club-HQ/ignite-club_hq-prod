import { Button } from "@/components/ui/button";

interface AuthMethodChoiceProps {
  value: "supabase" | "icp";
  onChange: (value: "supabase" | "icp") => void;
  disabled?: boolean;
}

/** A deliberate account switch, never an account merge or migration. */
export function AuthMethodChoice({ value, onChange, disabled }: AuthMethodChoiceProps) {
  return (
    <Button
      type="button"
      variant="link"
      className="min-h-11 text-xs text-muted-foreground"
      disabled={disabled}
      onClick={() => onChange(value === "supabase" ? "icp" : "supabase")}
    >
      Use a different sign-in method
    </Button>
  );
}
