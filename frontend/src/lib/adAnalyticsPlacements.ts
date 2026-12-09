export const carouselAdContexts = {
  home: "home_page",
  events: "events_page",
  messages: "messages_inbox_page",
  "event-detail": "event_detail_page",
  schedule: "schedule_page",
} as const;

export type CarouselAdLocation = keyof typeof carouselAdContexts;
export type AdAnalyticsContext = typeof carouselAdContexts[CarouselAdLocation] | "chat_thread_page" | "media_header_page";

export const adAnalyticsContextLabels: Record<AdAnalyticsContext | "messages_page", string> = {
  home_page: "Home",
  events_page: "Events",
  schedule_page: "Schedule",
  event_detail_page: "Event detail",
  messages_inbox_page: "Messages inbox",
  chat_thread_page: "Chat thread",
  media_header_page: "Media header",
  messages_page: "Legacy messages, threads and media",
};
