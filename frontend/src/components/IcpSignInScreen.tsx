import { signInCheckpoint } from "@/lib/signInCheckpoint";
import type { IiMethod } from "@/live/iiMethod";
import { ExternalLink, ArrowRight, Fingerprint, Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isLikelyInAppBrowser } from "@/lib/internetIdentitySignInHelp";
import { readRedirectParam, safeSessionGet } from "@/lib/authRedirectStorage";
import { AuthLegalLinks } from "@/components/AuthLegalLinks";
import { AuthBrand } from "@/components/AuthBrand";

interface IcpSignInScreenProps {
  onGoogleWindow?: () => void;
  onRestart?: () => void;
  onExistingEmail?: () => void;
  shellStyle: React.CSSProperties;
  onContinue: (method?: IiMethod) => void;
  busy: boolean;
  preparing: boolean;
  native: boolean;
  online: boolean;
  error: string | null;
}

// Android can request an external browser. iOS embedded browsers do not
// provide a reliable web API for opening Safari; do not claim otherwise.
export function externalChromeHref(): string | null {
  if (!/Android/i.test(navigator.userAgent)) return null;
  const url = new URL(window.location.href);
  if (url.protocol !== "https:") return null;
  const next = readRedirectParam(url.search) ?? safeSessionGet("redirectAfterAuth");
  if (next?.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")) {
    url.searchParams.set("next", next);
  }
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url.href)};end`;
}

function SignInMethods({ onContinue, disabled }: {
  onContinue: IcpSignInScreenProps["onContinue"];
  disabled: boolean;
}) {
  return (
    <>
      <p className="mt-2 text-center text-sm text-muted-foreground">For a passkey, tap Continue and follow the prompts on id.ai.</p>
      <div className="my-4 flex items-center gap-3 text-sm font-medium text-foreground">
        <span className="h-px flex-1 bg-border" />Or continue with<span className="h-px flex-1 bg-border" />
      </div>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <button type="button" onClick={() => onContinue("google")} disabled={disabled}
          className="group min-w-0 rounded-xl text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50">
          <span aria-hidden="true" className="mb-1 flex h-14 items-center justify-center rounded-xl border border-foreground/30 bg-background transition-colors group-hover:bg-muted">
            <svg className="h-7 w-7" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
          </span>
          Google
        </button>
        <button type="button" onClick={() => onContinue("apple")} disabled={disabled}
          className="group min-w-0 rounded-xl text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50">
          <span aria-hidden="true" className="mb-1 flex h-14 items-center justify-center rounded-xl border border-foreground/30 bg-background transition-colors group-hover:bg-muted">
            <svg className="h-7 w-7 text-foreground" viewBox="0 0 24 24" fill="currentColor">
              <path d="M17.05 12.54c.03 3.27 2.86 4.36 2.89 4.38-.03.08-.45 1.55-1.49 3.07-.9 1.31-1.83 2.62-3.3 2.65-1.44.03-1.91-.85-3.56-.85-1.65 0-2.17.82-3.53.88-1.42.05-2.5-1.42-3.4-2.72C2.81 17.28 1.4 12.4 3.3 9.1a5.27 5.27 0 0 1 4.46-2.7c1.4-.03 2.73.94 3.58.94.86 0 2.46-1.16 4.15-.99.71.03 2.7.29 3.98 2.16-.1.06-2.45 1.42-2.42 4.03ZM14.34 4.58c.75-.91 1.26-2.17 1.12-3.43-1.08.04-2.39.72-3.16 1.63-.69.8-1.3 2.08-1.14 3.31 1.2.09 2.42-.61 3.18-1.51Z" />
            </svg>
          </span>
          Apple
        </button>
        <button type="button" onClick={() => onContinue("microsoft")} disabled={disabled}
          className="group min-w-0 rounded-xl text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50">
          <span aria-hidden="true" className="mb-1 flex h-14 items-center justify-center rounded-xl border border-foreground/30 bg-background transition-colors group-hover:bg-muted">
            <svg className="h-6 w-6" viewBox="0 0 21 21">
              <path fill="#f25022" d="M0 0h10v10H0z" />
              <path fill="#7fba00" d="M11 0h10v10H11z" />
              <path fill="#00a4ef" d="M0 11h10v10H0z" />
              <path fill="#ffb900" d="M11 11h10v10H11z" />
            </svg>
          </span>
          Microsoft
        </button>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">Returning? Use the same method you used to join.</p>
    </>
  );
}

export function IcpSignInScreen({ onGoogleWindow, onRestart, onExistingEmail, shellStyle, onContinue, busy, preparing, native, online, error }: IcpSignInScreenProps) {
  const checkpoint = signInCheckpoint();
  const embedded = !native && isLikelyInAppBrowser();
  const browserHref = embedded ? externalChromeHref() : null;

  return (
    <main className="flex flex-col bg-background overflow-hidden" style={shellStyle}>
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-6 sm:py-8">
        <div className="my-auto w-full shrink-0 max-w-sm py-2 text-center">
          <AuthBrand hideTagline />
          <h2 className="my-7 text-2xl font-bold tracking-tight text-foreground">Sign in or join Ignite</h2>
          <div>
            <Button type="button" size="lg" className="h-14 w-full rounded-xl text-lg font-semibold shadow-none"
              onClick={() => onContinue()} disabled={busy || preparing || !online} aria-busy={busy || preparing}>
              {busy || preparing ? (
                <><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {busy ? "Signing you in…" : "Getting sign-in ready…"}</>
              ) : (
                <><Fingerprint aria-hidden="true" /> Continue <ArrowRight className="h-5 w-5" aria-hidden="true" /></>
              )}
            </Button>
            <SignInMethods onContinue={onContinue} disabled={busy || preparing || !online} />
            <p className="mt-3 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              {/* Official id.ai symbol, inline for native and canister hosting. */}
              <svg aria-hidden="true" viewBox="0 0 46 46" className="h-7 w-7 shrink-0" fill="currentColor">
                <path d="M46 23c0-6.07-5.02-11-11.18-11-2.57 0-5.37 1.33-8.33 3.96a37.1 37.1 0 0 0-3.53 3.65c-3.2-3.62-7.5-7.61-11.78-7.61A11.27 11.27 0 0 0 .31 20.45 11.04 11.04 0 0 0 11.1 34c2.56 0 5.44-1.33 8.4-3.96a37.1 37.1 0 0 0 3.53-3.65c3.2 3.62 7.5 7.61 11.78 7.61 5.18 0 9.7-3.63 10.87-8.45.2-.82.31-1.67.31-2.55Zm-22.18-3.4a35.26 35.26 0 0 1 3.1-3.15c2.84-2.52 5.5-3.8 7.9-3.8 5.81 0 10.54 4.64 10.54 10.35 0 .8-.1 1.6-.28 2.38a6.02 6.02 0 0 1-1.52 2.2c-1.44 1.36-3.38 2.05-5.78 2.05A7.28 7.28 0 0 0 42.17 23c0-4-3.3-7.26-7.35-7.26-1.58 0-3.51 1-5.75 2.99-1 .9-2.02 1.94-3.1 3.2l-.42.49-2.16-2.34.43-.49zM20 23.1a34.35 34.35 0 0 1-3.5 3.69c-2.63 2.33-4.34 2.82-5.32 2.82-3.7 0-6.7-2.96-6.7-6.61a6.66 6.66 0 0 1 7.2-6.57c1.9.74 3.6 1.93 4.63 2.88.82.77 2.32 2.33 3.7 3.8zm2.18 3.3a35.38 35.38 0 0 1-3.1 3.15c-2.8 2.49-5.56 3.8-7.98 3.8-2.8 0-5.44-1.08-7.41-3.04a10.24 10.24 0 0 1-2.77-9.69c.03-.1.42-1.16 1.52-2.2 1.44-1.36 3.38-2.05 5.78-2.05A7.28 7.28 0 0 0 3.83 23c0 4 3.3 7.26 7.35 7.26 1.58 0 3.51-1 5.75-2.99 1-.9 2.02-1.94 3.1-3.2l.42-.49 2.15 2.34-.42.49zM26 22.9a34.35 34.35 0 0 1 3.5-3.69c2.63-2.33 4.34-2.82 5.32-2.82 3.7 0 6.7 2.96 6.7 6.61 0 3.65-3 6.6-6.7 6.61-.14 0-.3 0-.5-.04a15.42 15.42 0 0 1-4.63-2.88 95.96 95.96 0 0 1-3.7-3.8zm19.69 2.66z" />
              </svg>
              Powered by Internet Identity
            </p>
          </div>
          {error && <p className="mt-5 text-sm leading-relaxed text-destructive" role="alert">{error.split("Continue securely").join("Continue")}</p>}
          {!online && <p className="mt-5 text-sm text-destructive" role="alert">You're offline. Reconnect to sign in.</p>}
          {onExistingEmail && (
            <Button type="button" variant="outline" className="mt-5 min-h-12 w-full text-foreground"
              disabled={busy || !online} onClick={onExistingEmail}>
              <Mail aria-hidden="true" className="mr-2 h-5 w-5" />Sign in with email
            </Button>
          )}
          {onRestart && (
            <div className="mt-4 text-sm" role="status">
              <p>Finish signing in with Google in the other tab. If it’s stuck, close that tab first.</p>
              <Button type="button" variant="link" onClick={onRestart}>Restart sign-in</Button>
            </div>
          )}
          <details className="mt-4 text-sm text-muted-foreground">
            <summary className="cursor-pointer list-none py-3 font-semibold text-primary [&::-webkit-details-marker]:hidden">Trouble signing in?</summary>
            <div className="space-y-3 rounded-xl border p-4 text-left leading-relaxed">
              {onGoogleWindow && !native && !embedded && /Android/i.test(navigator.userAgent) && (
                <div>
                  <p>Seeing “Unable to connect” after choosing Google? Try your linked Google account in a separate tab through Internet Identity.</p>
                  <Button type="button" variant="outline" className="mt-2 min-h-12 w-full whitespace-normal text-foreground"
                    disabled={busy || preparing || !online} onClick={onGoogleWindow}>Try Google in a new tab</Button>
                </div>
              )}
              <p className="font-semibold text-foreground">Already have an Ignite account?</p>
              <p>On id.ai, check the name shown. Choose <strong>Sign in with passkey</strong> or use <strong>Show all options</strong> if it’s hidden.</p>
              <p>No matching passkey? Try the device and password manager you originally used. On Android, check the Google account selected in Google Password Manager.</p>
              <p>Keep your saved passkey. Creating a new identity won’t restore your clubs. Only use a provider already linked to your identity.</p>
              <p>Open <a href="https://id.ai/" target="_blank" rel="noopener noreferrer" className="font-semibold text-primary underline">Internet Identity</a> to recover your original identity or add this device. Then return here and tap Continue.</p>
              {checkpoint && <p className="border-t pt-3 text-xs">Last sign-in step on this tab: {checkpoint}</p>}
            </div>
          </details>
          {embedded && (
            <aside className="mt-5 border-t border-border pt-4 text-left text-sm" aria-label="Browser sign-in guidance">
              <h2 className="font-medium text-foreground">Open Ignite in your browser</h2>
              <p className="mt-2 leading-relaxed text-muted-foreground">Secure sign-in may not work inside this app. Open this page in your device's browser to continue.</p>
              {browserHref && <Button asChild variant="link" className="mt-2 h-auto px-0"><a href={browserHref}><ExternalLink aria-hidden="true" />Open in browser</a></Button>}
            </aside>
          )}
        </div>
        <footer className="mt-6 shrink-0 text-center text-xs text-muted-foreground">
          <p className="mb-3">You must be 18 or older to create an account.</p>
          <AuthLegalLinks />
        </footer>
      </div>
    </main>
  );
}