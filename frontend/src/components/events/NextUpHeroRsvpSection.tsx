import { useState, type ReactNode } from "react";
import { AlertCircle, Loader2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type RsvpStatus = "going" | "maybe" | "not_going";

interface RsvpOption {
  status: RsvpStatus;
  label: string;
  icon: ReactNode;
  activeClass: string;
  inactiveHint: string;
}

interface EventChild {
  id: string;
  name: string;
}

interface ChildRsvp {
  child_id: string;
  status: string;
}

interface NextUpHeroRsvpSectionProps {
  needsRsvp?: boolean;
  childrenOnEvent: EventChild[];
  childRsvpPending: boolean;
  childRsvpPendingChildId?: string;
  childRsvpPendingStatus?: RsvpStatus;
  childRsvps?: ChildRsvp[];
  currentStatus: RsvpStatus | null;
  guardianUnrespondedCount: number;
  hasGuardianChildren: boolean;
  heroDataReady: boolean;
  onChildRsvp: (childId: string, status: RsvpStatus) => void;
  onRsvp: (status: RsvpStatus) => void;
  onToggleParentRsvp: () => void;
  parentFirstEvent: boolean;
  parentRsvpOpen: boolean;
  rsvpGroupNoun: string;
  rsvpOptions: RsvpOption[];
  rsvpPending: boolean;
  rsvpPendingStatus?: RsvpStatus;
  rsvpSummaryTotalCount: number;
}

interface RsvpChoiceButtonProps {
  activeClass: string;
  ariaLabel: string;
  className: string;
  disabled?: boolean;
  icon: ReactNode;
  inactiveHint: string;
  isActive: boolean;
  isPending?: boolean;
  label: string;
  onClick: () => void;
}

function RsvpChoiceButton({
  activeClass,
  ariaLabel,
  className,
  disabled = false,
  icon,
  inactiveHint,
  isActive,
  isPending = false,
  label,
  onClick,
}: RsvpChoiceButtonProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={isActive}
      aria-label={ariaLabel}
      className={`${className} transition-colors motion-reduce:transition-none ${
        isActive ? `${activeClass} font-semibold` : `${inactiveHint} font-medium`
      }`}
      disabled={disabled}
      onClick={() => !isActive && onClick()}
    >
      {isPending ? (
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
      ) : (
        icon
      )}
      <span className="whitespace-nowrap">{label}</span>
    </Button>
  );
}

function RsvpRequired() {
  return <span role="status" className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-rsvp-maybe">
    <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" /> RSVP required
  </span>;
}

export function NextUpHeroRsvpSection({
  needsRsvp = false, childrenOnEvent, childRsvpPending,
  childRsvpPendingChildId, childRsvpPendingStatus, childRsvps,
  currentStatus, hasGuardianChildren, onChildRsvp, onRsvp,
  parentFirstEvent, rsvpOptions, rsvpPending, rsvpPendingStatus,
}: NextUpHeroRsvpSectionProps) {
  // A stale selection must never target a child no longer on this event's team.
  const [selection, setSelection] = useState<string | null>(null);
  const children = hasGuardianChildren ? childrenOnEvent : [];
  const selectedId = selection === "self" || children.some(child => child.id === selection)
    ? selection : (!parentFirstEvent ? children[0]?.id : undefined) ?? "self";
  const child = children.find(child => child.id === selectedId);
  const status = child ? childRsvps?.find(row => row.child_id === child.id)?.status : currentStatus;
  const pending = child ? childRsvpPending : rsvpPending;
  const pendingStatus = child
    ? (childRsvpPendingChildId === child.id ? childRsvpPendingStatus : undefined)
    : rsvpPendingStatus;
  const label = child ? child.name : "Your RSVP";

  return (
    <div className="space-y-2">
      <div className="flex h-9 min-w-0 items-center justify-between gap-2">
        {children.length > 0 ? (
          <Select value={selectedId ?? "self"} onValueChange={setSelection}>
            <SelectTrigger aria-label="RSVP for" className="h-9 min-w-0 flex-1 gap-1 border-border/60 bg-card px-2 text-xs font-semibold shadow-none [&>span]:truncate">
              <SelectValue>{child ? `RSVP for ${child.name}` : "Yourself (parent)"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {children.map(child => <SelectItem key={child.id} value={child.id}>{child.name}</SelectItem>)}
              <SelectItem value="self">Yourself (parent)</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <p className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
            <User className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />Your RSVP
          </p>
        )}
        {needsRsvp && !status && <RsvpRequired />}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {rsvpOptions.map(({ status: option, label: choice, icon, activeClass, inactiveHint }) => (
          <RsvpChoiceButton
            key={option}
            activeClass={activeClass}
            ariaLabel={`${child ? `${label} RSVP` : "RSVP"} ${choice}`}
            className="h-11 min-w-0 gap-1 rounded-md px-1 text-xs"
            disabled={pending}
            icon={icon}
            inactiveHint={inactiveHint}
            isActive={status === option}
            isPending={pending && pendingStatus === option}
            label={choice}
            onClick={() => child ? onChildRsvp(child.id, option) : onRsvp(option)}
          />
        ))}
      </div>
    </div>
  );
}
