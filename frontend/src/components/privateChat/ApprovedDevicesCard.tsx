import { useEffect, useState } from 'react';
import { Copy, Link, ShieldCheck, Trash2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

type Device = { device_id: string; revoked_at_ms: [] | [bigint] };
export function ApprovedDevicesCard({ userId }: { userId: string }) {
  const [visible, setVisible] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [approver, setApprover] = useState('');
  const [request, setRequest] = useState('');
  const [approval, setApproval] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<string>();
  const { toast } = useToast();
  async function setup() {
    const { createAutomaticDevSetup } = await import('@/live/privateChat/automaticSetup');
    const result = await createAutomaticDevSetup(userId, 'device-bootstrap');
    if (!result || result.binding().environment !== 'opencloud-dev') { result?.close(); return undefined; }
    return result;
  }
  async function load() {
    const connection = await setup();
    if (!connection) return;
    try {
      const list = (await connection.registeredDevices()).filter(d => d.revoked_at_ms.length === 0);
      setVisible(true); setDevices(list); setApprover(old => list.some(d => d.device_id === old) ? old : list[0]?.device_id ?? '');
    } finally { connection.close(); }
  }
  useEffect(() => { void load().catch(() => undefined); }, [userId]);
  async function run(action: 'request' | 'approve' | 'complete' | 'revoke') {
    if (busy) return;
    setBusy(true);
    const connection = await setup().catch(() => undefined);
    try {
      if (!connection) throw new Error();
      if (action === 'request') { setRequest(await connection.beginDeviceAddition(approver)); setApproval(''); }
      if (action === 'approve') setApproval(await connection.approveDevice(request));
      if (action === 'complete') {
        await connection.completeDeviceAddition(approval); setRequest(''); setApproval('');
        toast({ title: 'Device approved', description: 'Existing devices remain authorised.' }); await load();
      }
      if (action === 'revoke' && revoke) {
        await connection.revokeDevice(revoke); setRevoke(undefined); await load();
        toast({ title: 'Device revoked', description: 'It cannot receive future encrypted messages.' });
      }
    } catch {
      toast({ variant: 'destructive', title: 'Device approval could not finish', description: 'Check the selected device and code. If the code expired, create a new request.' });
    } finally { connection?.close(); setBusy(false); }
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast({ title: 'Code copied' }); }
    catch { toast({ title: 'Could not copy', description: 'Select and copy the code instead.' }); }
  }
  if (!visible) return null;
  return <Card>
    <CardHeader className="flex flex-row items-center justify-between"><CardTitle className="text-base">Approved encrypted-chat devices</CardTitle>
      <Button variant="ghost" size="icon" title="Refresh devices" onClick={() => void load().catch(() => toast({ title: 'Devices could not load' }))}><RefreshCw className="h-4 w-4" /></Button>
    </CardHeader>
    <CardContent className="space-y-4">
      <div>{devices.map((d, index) => <div key={d.device_id} className="flex items-center justify-between border-b py-2">
        <span className="text-sm" title={d.device_id}>Device {index + 1} · {d.device_id.slice(0, 8)}</span>
        <Button variant="ghost" size="icon" title="Revoke device" disabled={busy} onClick={() => setRevoke(d.device_id)}><Trash2 className="h-4 w-4" /></Button>
      </div>)}</div>
      <Tabs defaultValue="add"><TabsList><TabsTrigger value="add">Add this device</TabsTrigger><TabsTrigger value="approve">Approve another device</TabsTrigger></TabsList>
        <TabsContent value="add" className="space-y-3">
          <Select value={approver} onValueChange={setApprover}><SelectTrigger aria-label="Approving device"><SelectValue placeholder="Existing authorised device" /></SelectTrigger>
            <SelectContent>{devices.map((d, i) => <SelectItem key={d.device_id} value={d.device_id}>Device {i + 1} · {d.device_id.slice(0, 8)}</SelectItem>)}</SelectContent>
          </Select>
          <Button disabled={busy || !approver} onClick={() => void run('request')}><Link className="mr-2 h-4 w-4" />Create approval request</Button>
          {request && <div className="flex items-start gap-2"><Textarea aria-label="Approval request" readOnly value={request} className="min-w-0 break-all font-mono text-xs" /><Button variant="ghost" size="icon" title="Copy approval request" onClick={() => void copy(request)}><Copy className="h-4 w-4" /></Button></div>}
          <Textarea aria-label="Signed device approval" placeholder="Signed approval from your existing device" value={approval} onChange={e => setApproval(e.target.value)} className="min-w-0 font-mono text-xs" />
          <Button disabled={busy || !approval.trim()} onClick={() => void run('complete')}><ShieldCheck className="mr-2 h-4 w-4" />Finish adding device</Button>
        </TabsContent>
        <TabsContent value="approve" className="space-y-3">
          <Textarea aria-label="New device request" placeholder="Approval request from your new device" value={request} onChange={e => setRequest(e.target.value)} className="min-w-0 font-mono text-xs" />
          <Button disabled={busy || !request.trim()} onClick={() => void run('approve')}><ShieldCheck className="mr-2 h-4 w-4" />Approve device</Button>
          {approval && <div className="flex items-start gap-2"><Textarea aria-label="Approval response" readOnly value={approval} className="min-w-0 font-mono text-xs" /><Button variant="ghost" size="icon" title="Copy signed approval" onClick={() => void copy(approval)}><Copy className="h-4 w-4" /></Button></div>}
        </TabsContent>
      </Tabs>
      <AlertDialog open={Boolean(revoke)} onOpenChange={open => { if (!open) setRevoke(undefined); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Revoke this device?</AlertDialogTitle><AlertDialogDescription>Future encrypted messages will no longer be available on this device. Previously decrypted messages cannot be erased remotely.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={() => void run('revoke')}>Revoke device</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
    </CardContent>
  </Card>;
}