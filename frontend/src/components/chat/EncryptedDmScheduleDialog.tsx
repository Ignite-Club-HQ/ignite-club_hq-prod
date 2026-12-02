import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { EncryptedScreenSession } from '@/live/privateChat/screenSession';
import type { EncryptedDmSchedule } from '@/live/privateChat/vetkeysDmTransport';

function label(row: EncryptedDmSchedule): string {
  if ('Pending' in row.status) return 'Scheduled';
  if ('Sent' in row.status) return 'Sent';
  if ('Cancelled' in row.status) return 'Cancelled';
  return 'Delivery stopped. Encrypt and schedule again if needed.';
}

export default function EncryptedDmScheduleDialog({ session, initialMessage, replyTo, onClose, onScheduled }: {
  session: EncryptedScreenSession; initialMessage: string; replyTo?: string; onClose: () => void; onScheduled: () => void;
}) {
  const [body, setBody] = useState(initialMessage);
  const [when, setWhen] = useState('');
  const [rows, setRows] = useState<EncryptedDmSchedule[]>([]);
  const [next, setNext] = useState<string>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void session.listAccountDmSchedules().then(page => {
      if (!disposed) { setRows(page.rows); setNext(page.next[0]); }
    }).catch(() => { if (!disposed) setError('Could not load scheduled messages.'); });
    return () => { disposed = true; mounted.current = false; };
  }, [session]);

  async function readPage(after?: string) {
    const page = await session.listAccountDmSchedules(after);
    if (!mounted.current) return;
    setRows(previous => after ? [...previous, ...page.rows] : page.rows);
    setNext(page.next[0]);
  }

  function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setError('');
    void action().catch(reason => {
      if (mounted.current) setError(reason instanceof Error ? reason.message : 'Scheduled DM operation failed.');
    }).finally(() => {
      busy.current = false;
      if (mounted.current) setWorking(false);
    });
  }

  async function schedule() {
    const epoch = new Date(when).getTime();
    if (!Number.isFinite(epoch) || epoch <= Date.now()) throw new Error('Choose a future delivery time.');
    const job = await session.scheduleAccountDm(crypto.randomUUID(), body, BigInt(epoch), replyTo);
    if (!mounted.current) return;
    setBody('');
    setWhen('');
    setRows(current => [job, ...current]);
    onScheduled();
  }

  return <Dialog open onOpenChange={open => { if (!open && !working) onClose(); }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Schedule an encrypted DM</DialogTitle>
        <DialogDescription>Delivery stops if the conversation’s encryption permissions change before the chosen time.</DialogDescription>
      </DialogHeader>
      <label className="space-y-1 text-sm">Message<Textarea value={body} onChange={event => setBody(event.target.value)} disabled={working} /></label>
      <label className="space-y-1 text-sm">Deliver at<Input type="datetime-local" value={when} onChange={event => setWhen(event.target.value)} disabled={working} /></label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => run(schedule)} disabled={working || !body.trim() || !when}>Schedule DM</Button>
        <Button variant="outline" onClick={() => run(() => readPage())} disabled={working}>Refresh schedules</Button>
      </div>
      {rows.length > 0 && <ul aria-label="Scheduled encrypted DMs" className="space-y-2 text-sm">
        {rows.map(row => <li key={row.message_id} className="flex items-center justify-between gap-2 rounded-md border p-2">
          <span>{new Date(Number(row.at)).toLocaleString()} · {label(row)}</span>
          {'Pending' in row.status && <Button variant="outline" size="sm" disabled={working} onClick={() => run(async () => {
            await session.cancelAccountDmSchedule(row.message_id);
            if (mounted.current) setRows(current => current.map(item => item.message_id === row.message_id ? { ...item, status: { Cancelled: null } } : item));
          })}>Cancel DM</Button>}
        </li>)}
      </ul>}
      {next && <Button variant="ghost" disabled={working} onClick={() => run(() => readPage(next))}>Load more</Button>}
    </DialogContent>
  </Dialog>;
}
