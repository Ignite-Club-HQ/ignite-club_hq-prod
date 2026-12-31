import { KeyRound, Mail } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface AuthMethodChoiceProps {
  value: "supabase" | "icp";
  onChange: (value: "supabase" | "icp") => void;
  disabled?: boolean;
}

/** A deliberate account switch, never an account merge or migration. */
export function AuthMethodChoice({ value, onChange, disabled }: AuthMethodChoiceProps) {
  const [open, setOpen] = useState(false);
  const choose = (next: "supabase" | "icp") => {
    if (disabled) return;
    setOpen(false);
    onChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="link" className="min-h-11 text-xs text-muted-foreground" disabled={disabled} onClick={() => setOpen(true)}>Use a different sign-in method</Button>
      <DialogContent className="max-w-sm rounded-lg">
        <DialogHeader>
          <DialogTitle>Choose how to sign in</DialogTitle>
          <DialogDescription>Use the same method you used to join Ignite.</DialogDescription>
        </DialogHeader>
        <Button type="button" className="h-auto min-h-12 flex-col gap-1 whitespace-normal rounded-lg px-2 py-3"
          aria-pressed={value === "icp"} disabled={disabled} onClick={() => choose("icp")}>
          <span className="flex items-center gap-2"><KeyRound aria-hidden="true" />Sign in with Internet Identity</span>
          <span className="text-xs font-normal">Passkey, Google, Apple or Microsoft</span>
        </Button>
        <Button type="button" variant="outline" className="h-12 rounded-lg" aria-pressed={value === "supabase"} disabled={disabled} onClick={() => choose("supabase")}>
          <Mail aria-hidden="true" />Sign in with email
        </Button>
      </DialogContent>
    </Dialog>
  );
}
