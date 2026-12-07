import { useEffect, useRef, useState } from "react";
import type { IcpSubstitutionNotice } from "@/live/icpForegroundAlertPreview";
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

export function IcpSubstitutionMessage({ notice, fallback }: {
  notice: IcpSubstitutionNotice;
  fallback: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<{ notice: IcpSubstitutionNotice; text: string }>();

  useEffect(() => {
    const privateSession = capturePrivateProfileSession();
    let generation = 0;
    let inView = typeof IntersectionObserver === "undefined";
    let retired = false;

    const refresh = () => {
      const current = ++generation;
      setPreview(undefined);
      if (retired || !inView || document.visibilityState !== "visible") return;
      const active = () => {
        privateSession();
        if (current !== generation || document.visibilityState !== "visible") {
          throw new Error("Substitution preview is no longer visible");
        }
      };
      void Promise.all([import("@/live/featureRouter"), import("@/live/icpForegroundAlertPreview")])
        .then(async ([{ withFeatureBackend }, { readIcpSubstitutionNotice }]) => {
          active();
          const text = await withFeatureBackend("notifications", {
            supabase: () => undefined,
            icp: ctx => readIcpSubstitutionNotice(ctx, notice, active),
          }, { shared: "person" });
          active();
          if (text) setPreview({ notice, text });
        })
        .catch(() => undefined);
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
  }, [notice]);

  return <span ref={element}>{preview?.notice === notice ? preview.text : fallback}</span>;
}
