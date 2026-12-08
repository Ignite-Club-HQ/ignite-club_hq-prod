import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { invalidateNotificationSurfaces } from '@/features/notifications/cachePolicy';
import { toast } from '@/hooks/use-toast';
import { sendMyMockSubTest } from '@/lib/pitchBoardRepository';
import type { SubstitutionEvent } from './types';

function nextMockPair(plan: readonly SubstitutionEvent[]) {
  for (const move of plan) {
    if (move.executed || move.skipped) continue;
    const off = Number(/^mock-(\d+)$/.exec(move.playerOut.id)?.[1]);
    const on = Number(/^mock-(\d+)$/.exec(move.playerIn.id)?.[1]);
    if (off >= 1 && off <= 13 && on >= 1 && on <= 13 && off !== on) return { off, on };
  }
  return { off: 1, on: 2 };
}

export function MockSubTestButton({ plan }: { plan: readonly SubstitutionEvent[] }) {
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: ({ off, on }: { off: number; on: number }) => sendMyMockSubTest(off, on),
    onSuccess: ({ push }) => {
      invalidateNotificationSurfaces(queryClient);
      toast({
        title: 'Mock substitution added to your inbox',
        description: { queued: 'Phone alert queued.', sent: 'Phone alert sent.', unconfirmed: 'Phone delivery could not be confirmed.' }[push],
      });
    },
    onError: (error: Error) => toast({ title: "Couldn't send mock substitution test", description: error.message, variant: 'destructive' }),
  });

  return (
    <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={() => mutate(nextMockPair(plan))}>
      {isPending ? 'Sending test…' : 'Send mock sub test to me'}
    </Button>
  );
}
