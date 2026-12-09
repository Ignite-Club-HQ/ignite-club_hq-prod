import { useEffect, useMemo, useRef, useState } from "react";
import type { IcpSubstitutionNotice } from "@/live/icpForegroundAlertPreview";
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

export function IcpSubstitutionMessage({ notice, fallback }: {
  notice: IcpSubstitutionNotice;
  fallback: string;
}) {
  // Polling and mark-as-read can recreate the same inbox row. Keep the name
  // lookup bound to its contents so that doesn't blank a visible preview.
  const { id, user, kind, club, idempotency_key, created_at_ms } = notice;
  const related = notice.related_id[0];
  const source = useMemo(() => ({
    id, user, kind, club, idempotency_key, created_at_ms, related_id: related ? [related] : [],
  }), [id, user, kind, club, idempotency_key, created_at_ms, related]);
  const element = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<{ source: IcpSubstitutionNotice; text?: string | null }>();

  useEffect(() => {
    const privateSession = capturePrivateProfileSession();
    let generation = 0;
    let inView = typeof IntersectionObserver === "undefined";
    let retired = false;

    const refresh = () => {
      const current = ++generation;
      const visible = () => !retired && inView && document.visibilityState === "visible";
      if (!visible()) {
        setPreview(undefined);
        return;
      }
      setPreview({ source });
      const active = () => {
        privateSession();
        if (current !== generation || !visible()) {
          throw new Error("Substitution preview is no longer visible");
        }
      };
      void Promise.all([import("@/live/featureRouter"), import("@/live/icpForegroundAlertPreview")])
        .then(async ([{ withFeatureBackend }, { readIcpSubstitutionNotice }]) => {
          active();
          const text = await withFeatureBackend("notifications", {
            supabase: () => undefined,
            icp: ctx => readIcpSubstitutionNotice(ctx, source, active),
          }, { shared: "person" });
          active();
          setPreview({ source, text: text || null });
        })
        .catch(() => {
          if (current === generation && visible()) setPreview({ source, text: null });
        });
    };
    const observer = inView ? undefined : new IntersectionObserver(([entry]) => {
      if (entry && inView !== entry.isIntersecting) {
        inView = entry.isIntersecting;
        refresh();
      }
    });
    if (element.current) observer?.observe(element.current);
    const stop = onPrivateProfileSessionRetired(() => {
      retired = true;
      refresh();
    });
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      retired = true;
      generation++;
      observer?.disconnect();
      stop();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [source]);

  const current = preview?.source === source ? preview : undefined;
  const loading = current !== undefined && current.text === undefined;
  return <span ref={element} aria-busy={loading || undefined}>{loading ? "Loading player names…" : current?.text ?? fallback}</span>;
}
