import { useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useAuth } from '@/hooks/useAuth';
import { useIsAppAdmin } from '@/hooks/useIsAppAdmin';
import { deleteDmConversation, type DmDeletionScope } from '@/features/messaging/dmDeletion';
import { toast } from 'sonner';

export function DmDeletionActions({ conversationId, displayName, onDeleted, variant = 'dropdown' }: {
  conversationId: string;
  displayName: string;
  onDeleted: () => void;
  variant?: 'dropdown' | 'context';
}) {
  const { user } = useAuth();
  const { isAppAdmin } = useIsAppAdmin();
  const [scope, setScope] = useState<DmDeletionScope>();
  const [deleting, setDeleting] = useState(false);
  if (!user) return null;

  const confirm = async () => {
    if (!scope) return;
    setDeleting(true);
    try {
      await deleteDmConversation({ userId: user.id, conversationId, scope });
      toast.success(scope === 'me' ? 'Conversation deleted for you' : 'Conversation permanently deleted');
      setScope(undefined);
      onDeleted();
    } catch (error) {
      console.error('[dm-delete] failed', error);
      toast.error('The conversation couldn’t be deleted. Check your connection and try again.');
    } finally { setDeleting(false); }
  };

  const Item = variant === 'context' ? ContextMenuItem : DropdownMenuItem;
  return <>
    <Item className="text-destructive" onSelect={() => setScope('me')}>
      <Trash2 className="h-4 w-4 mr-2" /> Delete for me
    </Item>
    {isAppAdmin && <Item className="text-destructive" onSelect={() => setScope('everyone')}>
      <Trash2 className="h-4 w-4 mr-2" /> Delete for everyone
    </Item>}
    <AlertDialog open={!!scope} onOpenChange={open => { if (!open && !deleting) setScope(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{scope === 'everyone' ? 'Permanently delete for both people?' : 'Delete this conversation for you?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {scope === 'everyone'
              ? `This permanently erases your conversation with ${displayName} and its messages for both accounts. This cannot be undone.`
              : `Your messages with ${displayName} up to now will no longer be visible to you. They keep their copy. Genuinely new messages can still arrive.`}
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
  </>;
}
