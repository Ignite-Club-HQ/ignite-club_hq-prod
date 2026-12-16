import { useMemo, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Loader2, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageLoading } from "@/components/ui/page-loading";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/useAuth";
import { useIsAppAdmin } from "@/hooks/useIsAppAdmin";
import { supabase } from "@/integrations/supabase/client";
import { ISO_COUNTRY_CODES, countryName } from "@/lib/countries";
import {
  COUNTRY_STATUSES,
  COUNTRY_STATUS_HELP,
  COUNTRY_STATUS_LABEL,
  parseCountryStatus,
  resolveCountryStatus,
  type CountryStatus,
} from "@/lib/countryAvailability";
import { resolveAuthBackend } from "@/live/authBackendMode";
import {
  approveAdminClubRegistration,
  readAdminCountryAudit,
  readAdminCountryAvailability,
  readAdminRegistrationApprovals,
  revokeAdminClubRegistration,
  saveAdminCountryStatus,
  type CountryAuditEntry,
} from "@/live/adminCountryOperations";

const ROW_LIMIT = 40;
const STATUS_TONE: Record<CountryStatus, string> = {
  available: "bg-success/15 text-success border-success/30",
  pilot_only: "bg-info/15 text-info border-info/30",
  coming_soon: "bg-warning/15 text-warning border-warning/30",
  unavailable: "bg-muted text-muted-foreground border-border",
};
const ALL_COUNTRIES = [...ISO_COUNTRY_CODES].sort((a, b) => countryName(a).localeCompare(countryName(b)));
const when = (ms: number | string) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const shortId = (id: string) => (id.length > 16 ? `${id.slice(0, 5)}…${id.slice(-3)}` : id);
const failure = (error: unknown, fallback: string) => {
  console.warn("[CountryAvailability]", error);
  const message = error instanceof Error ? error.message : "";
  // Only our own plain-English messages are shown; backend text stays in the log.
  return /backend groups|account ID isn't valid/.test(message) ? message : fallback;
};

function describeAudit(entry: CountryAuditEntry): string {
  const place = countryName(entry.country);
  if (entry.action === "status") {
    return `${place}: ${COUNTRY_STATUS_LABEL[parseCountryStatus(entry.before)]} → ${COUNTRY_STATUS_LABEL[parseCountryStatus(entry.after)]}`;
  }
  if (entry.action === "approve") return `Approved account ${shortId(entry.subject)} for ${place}${entry.after ? ` — ${entry.after}` : ""}`;
  if (entry.action === "revoke") return `Removed approval of account ${shortId(entry.subject)} for ${place}`;
  return `${entry.action} · ${place}`;
}

export default function AdminCountryAvailabilityPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { isAppAdmin, isLoading: roleLoading } = useIsAppAdmin();
  const secure = resolveAuthBackend() === "icp";
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const filter = params.get("status") ?? "set";
  const setParam = (key: string, value: string) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const availability = useQuery({
    queryKey: ["admin-country-availability", user?.id],
    queryFn: readAdminCountryAvailability,
    enabled: !!isAppAdmin && secure,
  });
  const approvals = useQuery({
    queryKey: ["admin-country-approvals", user?.id],
    queryFn: readAdminRegistrationApprovals,
    enabled: !!isAppAdmin && secure,
  });
  const audit = useQuery({
    queryKey: ["admin-country-audit", user?.id],
    queryFn: readAdminCountryAudit,
    enabled: !!isAppAdmin && secure,
  });
  const interest = useQuery({
    queryKey: ["admin-country-interest", user?.id],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("country_interest_registrations")
        .select("id, email, contact_name, country_code, account_ref, created_at")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; email: string; contact_name: string | null; country_code: string; account_ref: string | null; created_at: string }>;
    },
    enabled: !!isAppAdmin && !secure,
  });

  const refreshAll = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ["admin-country-availability"] }),
    queryClient.invalidateQueries({ queryKey: ["admin-country-approvals"] }),
    queryClient.invalidateQueries({ queryKey: ["admin-country-audit"] }),
    queryClient.invalidateQueries({ queryKey: ["country-availability"] }),
  ]);

  const [savingCountry, setSavingCountry] = useState<string | null>(null);
  const changeStatus = useMutation({
    mutationFn: ({ country, status }: { country: string; status: CountryStatus }) => saveAdminCountryStatus(country, status),
    onMutate: ({ country }) => setSavingCountry(country),
    onSuccess: (_, { country, status }) => toast.success(`${countryName(country)} is now ${COUNTRY_STATUS_LABEL[status].toLowerCase()}.`),
    onError: (error) => toast.error(failure(error, "The change wasn't saved. Refresh and try again.")),
    onSettled: () => { setSavingCountry(null); void refreshAll(); },
  });

  const [account, setAccount] = useState("");
  const [approvalCountry, setApprovalCountry] = useState("");
  const [note, setNote] = useState("");
  const approve = useMutation({
    mutationFn: () => approveAdminClubRegistration(account, approvalCountry, note),
    onSuccess: () => { toast.success("Registration approved."); setAccount(""); setNote(""); },
    onError: (error) => toast.error(failure(error, "The approval wasn't saved. Refresh and try again.")),
    onSettled: () => void refreshAll(),
  });
  const revoke = useMutation({
    mutationFn: (row: { account: string; country: string }) => revokeAdminClubRegistration(row.account, row.country),
    onSuccess: () => toast.success("Approval removed."),
    onError: (error) => toast.error(failure(error, "The approval wasn't removed. Refresh and try again.")),
    onSettled: () => void refreshAll(),
  });
  const removeInterest = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await (supabase as any).from("country_interest_registrations").delete().eq("id", id).select("id").single();
      if (error || !data) throw error ?? new Error("Deletion was not confirmed");
    },
    onSuccess: () => toast.success("Entry removed."),
    onError: (error) => toast.error(failure(error, "The entry wasn't removed. Try again.")),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["admin-country-interest"] }),
  });

  const config = availability.data?.config ?? null;
  const rows = useMemo(() => {
    if (!config) return [];
    const term = search.trim().toLowerCase();
    return ALL_COUNTRIES
      .map((code) => ({ code, name: countryName(code), status: resolveCountryStatus(config, code), set: code in config.overrides || config.defaultAvailable.includes(code) }))
      .filter((row) => (term ? row.name.toLowerCase().includes(term) || row.code.toLowerCase() === term : true))
      .filter((row) => (term || filter === "all" ? true : filter === "set" ? row.set || row.status !== config.defaultStatus : row.status === filter));
  }, [config, search, filter]);
  const counts = useMemo(() => {
    const result: Record<CountryStatus, number> = { available: 0, pilot_only: 0, coming_soon: 0, unavailable: 0 };
    if (config) for (const code of ALL_COUNTRIES) result[resolveCountryStatus(config, code)]++;
    return result;
  }, [config]);

  if (roleLoading) return <PageLoading />;

  const header = (
    <div className="flex items-center gap-3">
      <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Back">
        <ArrowLeft className="h-5 w-5" />
      </Button>
      <div>
        <h1 className="text-2xl font-bold">Country Availability</h1>
        <p className="text-sm text-muted-foreground">Where new clubs can register</p>
      </div>
    </div>
  );

  if (!isAppAdmin) {
    return (
      <div className="py-6 space-y-6">
        {header}
        <p className="text-muted-foreground text-center">Access denied. App admin role required.</p>
      </div>
    );
  }

  const submitApproval = (event: FormEvent) => {
    event.preventDefault();
    if (!account.trim() || !approvalCountry || approve.isPending) return;
    approve.mutate();
  };

  return (
    <div className="py-6 space-y-6 max-w-3xl mx-auto">
      {header}

      <Card>
        <CardContent className="pt-6 space-y-1.5 text-sm text-muted-foreground">
          <p>These settings only decide where a <span className="font-medium text-foreground">new</span> club can register. Existing clubs, members travelling overseas, sign-in and invitations are never affected.</p>
          <p>Changes apply straight away on the website and in the phone apps.</p>
        </CardContent>
      </Card>

      {!secure && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Country settings need secure sign-in</CardTitle>
            <CardDescription>
              New clubs register through secure sign-in, so the country settings, approvals and change history are kept there. Sign in to admin with secure sign-in to change them. The email system does not accept new clubs.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {secure && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Countries</CardTitle>
            <CardDescription>
              {config ? `${counts.available} available · ${counts.pilot_only} pilot only · ${counts.coming_soon} coming soon · ${counts.unavailable} unavailable` : "Loading current settings…"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {availability.data?.mixed && (
              <p role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                Backend groups don't all hold the same settings. Set each affected country again to bring them back in line.
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input aria-label="Search countries" placeholder="Search countries" className="pl-9" value={search} onChange={(e) => setParam("q", e.target.value)} />
              </div>
              <Select value={filter} onValueChange={(value) => setParam("status", value === "set" ? "" : value)}>
                <SelectTrigger aria-label="Filter by status" className="sm:w-48"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="set">Open or changed</SelectItem>
                  <SelectItem value="all">All countries</SelectItem>
                  {COUNTRY_STATUSES.map((status) => <SelectItem key={status} value={status}>{COUNTRY_STATUS_LABEL[status]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {availability.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading countries…</p>}
            {availability.isError && (
              <div role="alert" className="space-y-2 text-sm">
                <p className="text-foreground">The country settings couldn't be loaded, so nothing can be changed right now.</p>
                <Button variant="outline" size="sm" onClick={() => void availability.refetch()}>Try again</Button>
              </div>
            )}
            {config && (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {rows.slice(0, ROW_LIMIT).map((row) => (
                  <li key={row.code} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                        <span className="truncate">{row.name}</span>
                        <span className="text-xs font-normal text-muted-foreground">{row.code}</span>
                        <Badge variant="outline" className={STATUS_TONE[row.status]}>{COUNTRY_STATUS_LABEL[row.status]}</Badge>
                      </p>
                      <p className="text-xs text-muted-foreground">{COUNTRY_STATUS_HELP[row.status]}</p>
                    </div>
                    <Select
                      value={row.status}
                      disabled={changeStatus.isPending}
                      onValueChange={(value) => { if (value !== row.status || availability.data?.mixed) changeStatus.mutate({ country: row.code, status: parseCountryStatus(value) }); }}
                    >
                      <SelectTrigger aria-label={`Status for ${row.name}`} className="sm:w-44">
                        {savingCountry === row.code ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : <SelectValue />}
                      </SelectTrigger>
                      <SelectContent>
                        {COUNTRY_STATUSES.map((status) => <SelectItem key={status} value={status}>{COUNTRY_STATUS_LABEL[status]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </li>
                ))}
                {rows.length === 0 && <li className="p-4 text-sm text-muted-foreground">No countries match.</li>}
              </ul>
            )}
            {config && rows.length > ROW_LIMIT && <p className="text-xs text-muted-foreground">Showing {ROW_LIMIT} of {rows.length} countries. Search to find another.</p>}
          </CardContent>
        </Card>
      )}

      {secure && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Approved registrations</CardTitle>
            <CardDescription>Let one account register clubs in a country that isn't openly available — for pilots and exceptions. The person finds their account ID on the registration screen.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={submitApproval} className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="approval-account">Account ID</Label>
                <Input id="approval-account" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="xxxxx-xxxxx-…" autoComplete="off" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="approval-country">Country</Label>
                <Select value={approvalCountry} onValueChange={setApprovalCountry}>
                  <SelectTrigger id="approval-country"><SelectValue placeholder="Choose a country" /></SelectTrigger>
                  <SelectContent className="max-h-[40vh]">
                    {ALL_COUNTRIES.map((code) => <SelectItem key={code} value={code}>{countryName(code)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="approval-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Input id="approval-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Auckland pilot club" />
              </div>
              <Button type="submit" className="sm:col-span-2" disabled={!account.trim() || !approvalCountry || approve.isPending}>
                {approve.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : "Approve registration"}
              </Button>
            </form>
            {approvals.isError && <p role="alert" className="text-sm text-foreground">The approvals couldn't be loaded. Refresh to try again.</p>}
            {approvals.data && (approvals.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">No accounts are approved yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {approvals.data.map((row) => (
                  <li key={`${row.account}|${row.country}`} className="flex items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{countryName(row.country)}{row.note ? ` — ${row.note}` : ""}</p>
                      <p className="truncate text-xs text-muted-foreground">{row.account} · {when(row.atMs)}</p>
                    </div>
                    <Button variant="ghost" size="icon" aria-label="Remove approval" disabled={revoke.isPending} onClick={() => revoke.mutate(row)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Registered interest</CardTitle>
          <CardDescription>People who asked to hear when Ignite reaches their country.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {secure && <p className="text-sm text-muted-foreground">This list is kept in the email system. Sign in to admin with email to read it.</p>}
          {interest.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…</p>}
          {interest.isError && <p role="alert" className="text-sm text-foreground">The interest list couldn't be loaded. Refresh to try again.</p>}
          {interest.data && (interest.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nobody has registered interest yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {interest.data.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{row.email}{row.contact_name ? ` · ${row.contact_name}` : ""}</p>
                    <p className="truncate text-xs text-muted-foreground">{countryName(row.country_code)} · {when(row.created_at)}{row.account_ref ? ` · account ${row.account_ref}` : ""}</p>
                  </div>
                  <Button variant="ghost" size="icon" aria-label="Remove entry" disabled={removeInterest.isPending} onClick={() => removeInterest.mutate(row.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          ))}
        </CardContent>
      </Card>

      {secure && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Change history</CardTitle>
            <CardDescription>Every change to a country's status or to an approval, newest first.</CardDescription>
          </CardHeader>
          <CardContent>
            {audit.isError && <p role="alert" className="text-sm text-foreground">The change history couldn't be loaded. Refresh to try again.</p>}
            {audit.data && (audit.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">No changes yet. Australia is available and every other country is coming soon.</p>
            ) : (
              <ul className="space-y-3">
                {audit.data.slice(0, 100).map((entry, index) => (
                  <li key={`${entry.atMs}-${index}`} className="text-sm">
                    <p className="text-foreground">{describeAudit(entry)}</p>
                    <p className="text-xs text-muted-foreground">{when(entry.atMs)} · admin {shortId(entry.actor)}</p>
                  </li>
                ))}
              </ul>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
