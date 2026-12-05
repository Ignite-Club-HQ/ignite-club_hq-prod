import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export function useOpenEvent() {
  const navigate = useNavigate();
  const fromSchedule = useLocation().pathname === "/events";
  return useCallback((eventId: string) => {
    navigate(`/events/${eventId}`, fromSchedule ? { state: { fromSchedule } } : undefined);
  }, [fromSchedule, navigate]);
}

export function useReturnToSchedule() {
  const navigate = useNavigate();
  const fromSchedule = useLocation().state?.fromSchedule === true;
  return () => {
    if (fromSchedule) navigate(-1);
    else navigate("/events");
  };
}
