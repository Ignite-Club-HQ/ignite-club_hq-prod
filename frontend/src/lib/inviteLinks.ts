import { getPublicAppUrl } from "./publicAppUrl";

/** Public invitation address: never derive share links from a WebView/local host. */
export const PUBLIC_INVITE_ORIGIN = getPublicAppUrl();
