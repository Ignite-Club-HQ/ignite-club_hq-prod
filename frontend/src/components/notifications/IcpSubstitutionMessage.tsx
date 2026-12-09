import { useEffect, useMemo, useRef, useState } from "react";
import type { IcpSubstitutionNotice } from "@/live/icpForegroundAlertPreview";
import { cachedIcpSubstitutionInboxPreview, loadIcpSubstitutionInboxPreview } from "@/live/icpSubstitutionInboxPreview";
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
  const [preview, setPreview] = useState(() => ({ source, text: cachedIcpSubstitutionInboxPreview(source) }));

  useEffect(() => {
    const privateSession = capturePrivateProfileSession();
    let generation = 0;
    let inView = typeof IntersectionObserver === "undefined" ? true : undefined;
    let retired = false;

    const refresh = () => {
      const current = ++generation;
      if (retired || inView === false || document.visibilityState !== "visible") {
        setPreview({ source, text: undefined });
        return;
      }
      const text = cachedIcpSubstitutionInboxPreview(source);
      setPreview({ source, text });
      if (text || !inView) return;
      void loadIcpSubstitutionInboxPreview(source).then(text => {
        if (current !== generation || document.visibilityState !== "visible") return;
        privateSession();
        setPreview({ source, text });
      }).catch(() => undefined);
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

  return <span ref={element}>{(preview.source === source ? preview.text : undefined) || fallback}</span>;
}
