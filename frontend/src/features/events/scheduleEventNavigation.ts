import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { resolveLocalAuthMode } from "@/lab/localRuntimeMode";
import { eventKeys } from "@/lab/eventQueryKeys";

export function useOpenEvent() {
  const navigate = useNavigate();
  const fromSchedule = useLocation().pathname === "/events";
  const { user, profile } = useAuth();
  const queryClient = useQueryClient();
  return useCallback((eventId: string) => {
    if (user?.id && resolveAuthBackend() === "icp" && !resolveLocalAuthMode(window.location.search, true)) {
      // Start only the tapped event. The page joins the same in-flight query;
      // never block navigation or prefetch every event in the Schedule.
      void queryClient.prefetchQuery({
        queryKey: eventKeys.rsvps(eventId),
        queryFn: async ({ signal }) => {
          const { readEventAttendance } = await import("./eventAttendanceRead");
          if (signal.aborted) throw new DOMException("Read cancelled", "AbortError");
          const rows = await readEventAttendance(eventId, { id: user.id, profile }, undefined, signal);
          if (!rows) throw new Error("Attendance connection changed");
          return rows;
        },
        meta: { persist: false },
        retry: false,
        staleTime: 0,
      });
    }
    navigate(`/events/${eventId}`, fromSchedule ? { state: { fromSchedule } } : undefined);
  }, [fromSchedule, navigate, user?.id, profile, queryClient]);
}

export function useReturnToSchedule() {
  const navigate = useNavigate();
  const fromSchedule = useLocation().state?.fromSchedule === true;
  return () => {
    if (fromSchedule) navigate(-1);
    else navigate("/events");
  };
}
