import { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useAuth } from '@/hooks/useAuth';
import { useIsAppAdmin } from '@/hooks/useIsAppAdmin';
import { deleteDmConversation, type DmDeletionScope } from '@/features/messaging/dmDeletion';
import { toast } from 'sonner';

type DeletionRequest = { conversationId: string; displayName: string; onDeleted: () => void; scope: DmDeletionScope };

// The confirmation lives outside the menu: menus unmount their items when they
// close, which previously took the dialog with them so nothing happened.
let current: DeletionRequest | undefined;
const listeners = new Set<(r: DeletionRequest | undefined) => void>();
function setRequest(r: DeletionRequest | undefined) { current = r; listeners.forEach(l => l(r)); }

export function DmDeletionActions({ conversationId, displayName, onDeleted, variant = 'dropdown' }: {
  conversationId: string;
  displayName: string;
  onDeleted: () => void;
  variant?: 'dropdown' | 'context';
}) {
  const { user } = useAuth();
  const { isAppAdmin } = useIsAppAdmin();
  if (!user) return null;
  const Item = variant === 'context' ? ContextMenuItem : DropdownMenuItem;
  const open = (scope: DmDeletionScope) => setRequest({ conversationId, displayName, onDeleted, scope });
  return <>
    <Item className="text-destructive" onSelect={() => open('me')}>
      <Trash2 className="h-4 w-4 mr-2" /> Delete for me
    </Item>
    {isAppAdmin && <Item className="text-destructive" onSelect={() => open('everyone')}>
      <Trash2 className="h-4 w-4 mr-2" /> Delete for everyone
    </Item>}
  </>;
}

export function DmDeletionDialogHost() {
  const { user } = useAuth();
  const [request, setLocal] = useState<DeletionRequest | undefined>(current);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => { listeners.add(setLocal); return () => { listeners.delete(setLocal); }; }, []);
  const scope = request?.scope;

  const confirm = async () => {
    if (!request || !user) return;
    setDeleting(true);
    try {
      await deleteDmConversation({ userId: user.id, conversationId: request.conversationId, scope: request.scope });
      toast.success(request.scope === 'me' ? 'Conversation deleted for you' : 'Conversation permanently deleted');
      setRequest(undefined);
      request.onDeleted();
    } catch (error) {
      console.error('[dm-delete] failed', error);
      const raw = error instanceof Error ? error.message : String(error);
      toast.error(/app admin required/i.test(raw)
        ? 'Only app admins can delete a conversation for both people.'
        : /not found/i.test(raw)
          ? 'This conversation no longer exists. Pull to refresh your messages.'
          : 'The conversation couldn’t be deleted. Check your connection and try again.');
    } finally { setDeleting(false); }
  };

  return (
    <AlertDialog open={!!request} onOpenChange={o => { if (!o && !deleting) setRequest(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{scope === 'everyone' ? 'Permanently delete for both people?' : 'Delete this conversation for you?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {scope === 'everyone'
              ? `This permanently erases your conversation with ${request?.displayName} and its messages for both accounts. This cannot be undone.`
              : `Your messages with ${request?.displayName} up to now will no longer be visible to you. They keep their copy. Genuinely new messages can still arrive.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={deleting}
            onClick={event => { event.preventDefault(); void confirm(); }}>
            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : scope === 'everyone' ? 'Delete permanently' : 'Delete for me'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
