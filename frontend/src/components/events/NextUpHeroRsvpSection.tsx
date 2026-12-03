import type { ReactNode } from "react";
import { AlertCircle, Baby, Check, ChevronDown, Loader2, User, Users } from "lucide-react";
import { Button } from "@/components/ui/button";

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
  needsRsvp = false,
  childrenOnEvent,
  childRsvpPending,
  childRsvpPendingChildId,
  childRsvpPendingStatus,
  childRsvps,
  currentStatus,
  guardianUnrespondedCount,
  hasGuardianChildren,
  heroDataReady,
  onChildRsvp,
  onRsvp,
  onToggleParentRsvp,
  parentFirstEvent,
  parentRsvpOpen,
  rsvpGroupNoun,
  rsvpOptions,
  rsvpPending,
  rsvpPendingStatus,
  rsvpSummaryTotalCount,
}: NextUpHeroRsvpSectionProps) {
  if (hasGuardianChildren && !parentFirstEvent) {
    const teammatesGoing = rsvpSummaryTotalCount;
    const isSingleChild = childrenOnEvent.length === 1;
    const soleChild = isSingleChild ? childrenOnEvent[0] : null;
    const soleChildFirst = soleChild ? (soleChild.name.split(" ")[0] || soleChild.name) : "";
    const soleChildRsvp = soleChild ? childRsvps?.find((r) => r.child_id === soleChild.id) : undefined;

    const applyAllPending = childRsvpPending;
    const applyAllToChildren = (status: RsvpStatus) => {
      childrenOnEvent.forEach((child) => {
        const existing = childRsvps?.find((r) => r.child_id === child.id);
        if (existing?.status === status) return;
        onChildRsvp(child.id, status);
      });
    };

    const childStatusLines = childrenOnEvent
      .map((child) => {
        const r = childRsvps?.find((rsvp) => rsvp.child_id === child.id);
        const first = child.name.split(" ")[0] || child.name;
        if (r?.status === "going") return `${first} is going`;
        if (r?.status === "maybe") return `${first} might go`;
        if (r?.status === "not_going") return `${first} can't go`;
        return null;
      })
      .filter(Boolean) as string[];

    return (
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
          <Baby className="h-3.5 w-3.5 text-primary shrink-0" />
          {isSingleChild ? (
            <span className="min-w-0 break-words">RSVP for {soleChild?.name}</span>
          ) : (
            <span>RSVP for your {rsvpGroupNoun}</span>
          )}
        </div>

        {isSingleChild && needsRsvp && <RsvpRequired />}
        {isSingleChild ? (
          <div className="grid grid-cols-3 gap-1.5">
            {rsvpOptions.map(({ status, label, icon, activeClass, inactiveHint }) => {
              const isActive = soleChildRsvp?.status === status;
              const isThisPending =
                childRsvpPending &&
                childRsvpPendingChildId === soleChild?.id &&
                childRsvpPendingStatus === status;
              return (
                <RsvpChoiceButton
                  key={status}
                  activeClass={activeClass}
                  ariaLabel={`${soleChildFirst} RSVP ${label}`}
                  className="flex-1 min-w-0 gap-1 px-2 text-[12px] h-11 rounded-md"
                  disabled={childRsvpPending}
                  icon={icon}
                  inactiveHint={inactiveHint}
                  isActive={isActive}
                  isPending={isThisPending}
                  label={label}
                  onClick={() => { if (soleChild) onChildRsvp(soleChild.id, status); }}
                />
              );
            })}
          </div>
        ) : (
          <div className="space-y-1.5">
            {childrenOnEvent.map((child) => {
              const childRsvp = childRsvps?.find((r) => r.child_id === child.id);
              const first = child.name.split(" ")[0] || child.name;
              const isUnresponded = !childRsvp;
              return (
                <div key={child.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    <span className="min-w-0 break-words font-semibold text-foreground">{child.name}</span>
                    {isUnresponded && needsRsvp && (
                      <RsvpRequired />
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {rsvpOptions.map(({ status, label, icon, activeClass, inactiveHint }) => {
                      const isActive = childRsvp?.status === status;
                      const isThisPending =
                        childRsvpPending &&
                        childRsvpPendingChildId === child.id &&
                        childRsvpPendingStatus === status;
                      return (
                        <RsvpChoiceButton
                          key={`${child.id}-${status}`}
                          activeClass={activeClass}
                          ariaLabel={`${child.name} RSVP ${label}`}
                          className="h-11 min-w-0 gap-1 px-2 text-[12px] rounded-md"
                          disabled={childRsvpPending}
                          icon={icon}
                          inactiveHint={inactiveHint}
                          isActive={isActive}
                          isPending={isThisPending}
                          label={label}
                          onClick={() => onChildRsvp(child.id, status)}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[10px] text-muted-foreground">Apply to all:</span>
              {rsvpOptions.map(({ status, label, icon }) => (
                <Button
                  variant="outline"
                  size="sm"
                  key={`all-${status}`}
                  type="button"
                  disabled={applyAllPending}
                  onClick={() => applyAllToChildren(status)}
                  className="h-11 min-w-0 gap-1 rounded-md border-muted-foreground/30 px-2 text-[11px] text-foreground shadow-none"
                  aria-label={`Apply ${label} to all children`}
                >
                  {icon}
                  <span>{label}</span>
                </Button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-1">
          {childStatusLines.length > 0 ? (
            childStatusLines.map((line, i) => (
              <div key={i} className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-medium">
                <User className="h-3 w-3 shrink-0 opacity-60" />
                <span className="min-w-0 break-words">{line}</span>
              </div>
            ))
          ) : null}
          {teammatesGoing > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Users className="h-3 w-3 shrink-0 opacity-60" />
              <span>{teammatesGoing} {teammatesGoing === 1 ? "teammate" : "teammates"} going</span>
            </div>
          )}
        </div>

        <div className="pt-0.5">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={onToggleParentRsvp}
            aria-expanded={parentRsvpOpen}
            className="h-11 max-w-full justify-start gap-1 px-0 text-[11px] text-muted-foreground hover:bg-transparent hover:text-foreground touch-manipulation"
          >
            <span>
              {currentStatus ? "Your attendance" : "Are you attending too?"}
            </span>
            <ChevronDown className={`h-3 w-3 transition-transform ${parentRsvpOpen ? "rotate-180" : ""}`} />
          </Button>
          {parentRsvpOpen && (
            <div className="grid grid-cols-3 gap-1.5 pt-1.5">
              {rsvpOptions.map(({ status, label, icon, activeClass, inactiveHint }) => {
                const isActive = currentStatus === status;
                const isThisPending = rsvpPending && rsvpPendingStatus === status;
                return (
                  <RsvpChoiceButton
                    key={`parent-${status}`}
                    activeClass={activeClass}
                    ariaLabel={`Your RSVP ${label}`}
                    className="flex-1 min-w-0 h-11 gap-1 px-2 text-[12px] rounded-md"
                    disabled={rsvpPending}
                    icon={icon}
                    inactiveHint={inactiveHint}
                    isActive={isActive}
                    isPending={isThisPending}
                    label={label}
                    onClick={() => onRsvp(status)}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
          <User className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          {parentFirstEvent && hasGuardianChildren ? "Your attendance" : "Your RSVP"}
        </p>
        {needsRsvp && <RsvpRequired />}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {rsvpOptions.map(({ status, label, icon, activeClass, inactiveHint }) => {
          const isActive = currentStatus === status;
          const isThisPending = rsvpPending && rsvpPendingStatus === status;
          return (
            <RsvpChoiceButton
              key={status}
              activeClass={activeClass}
              ariaLabel={`RSVP ${label}`}
              className="flex-1 min-w-0 gap-1 px-2 text-[12px] h-11 rounded-md"
              disabled={rsvpPending}
              icon={icon}
              inactiveHint={inactiveHint}
              isActive={isActive}
              isPending={isThisPending}
              label={label}
              onClick={() => onRsvp(status)}
            />
          );
        })}
      </div>

      {heroDataReady && rsvpSummaryTotalCount > 0 && <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{rsvpSummaryTotalCount} {rsvpSummaryTotalCount === 1 ? "teammate" : "teammates"} going</span>
      </div>}

      {parentFirstEvent && hasGuardianChildren && (
        <div className="pt-0.5">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={onToggleParentRsvp}
            aria-expanded={parentRsvpOpen}
            className="h-11 max-w-full justify-start gap-1 px-0 text-[11px] text-muted-foreground hover:bg-transparent hover:text-foreground touch-manipulation"
          >
            <Baby className="h-3 w-3" />
            <span>RSVP your {childrenOnEvent.length === 1 ? "child" : "children"} too?</span>
            <ChevronDown className={`h-3 w-3 transition-transform ${parentRsvpOpen ? "rotate-180" : ""}`} />
          </Button>
          {parentRsvpOpen && (
            <div className="space-y-2 pt-2">
              {childrenOnEvent.map((child) => {
                const childRsvp = childRsvps?.find((r) => r.child_id === child.id);
                const first = child.name.split(" ")[0] || child.name;
                return (
                  <div key={child.id} className="space-y-1">
                    <div className="break-words text-[12px] font-medium text-foreground">{child.name}</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {rsvpOptions.map(({ status, label, icon, activeClass, inactiveHint }) => {
                        const isActive = childRsvp?.status === status;
                        return (
                          <Button
                            key={`${child.id}-${status}`}
                            variant="outline"
                            size="sm"
                            aria-pressed={isActive}
                            aria-label={`${child.name} RSVP ${label}`}
                            className={`h-11 min-w-0 gap-1 px-2 text-[12px] rounded-md transition-colors motion-reduce:transition-none ${
                              isActive ? `${activeClass} font-semibold` : `${inactiveHint} font-medium`
                            }`}
                            disabled={childRsvpPending}
                            onClick={() => !isActive && onChildRsvp(child.id, status)}
                          >
                            {isActive ? <Check className="h-3 w-3" /> : icon}
                            <span className="whitespace-nowrap">{label}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
