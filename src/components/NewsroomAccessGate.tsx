import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

type AccessState = "loading" | "signed_out" | "mfa_required" | "authorized" | "error";
const ssoProviderId = import.meta.env.VITE_NEWSROOM_SSO_PROVIDER_ID?.trim();
const allowDevelopmentPassword = import.meta.env.DEV;

export default function NewsroomAccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AccessState>("loading");
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setState("loading");
    const sessionResult = await supabase.auth.getSession();
    const nextSession = sessionResult.data.session;
    setSession(nextSession);
    if (sessionResult.error) {
      setMessage("The authentication service could not verify this session.");
      setState("error");
      return;
    }
    if (!nextSession) {
      setState("signed_out");
      return;
    }
    const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (assurance.error) {
      setMessage("The authentication service could not verify MFA assurance.");
      setState("error");
      return;
    }
    setState(assurance.data.currentLevel === "aal2" ? "authorized" : "mfa_required");
  }, []);

  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { data } = supabase.auth.onAuthStateChange(() => {
      // Supabase advises deferring follow-up client calls outside the auth callback.
      timer = setTimeout(() => { void refresh(); }, 0);
    });
    return () => {
      if (timer) clearTimeout(timer);
      data.subscription.unsubscribe();
    };
  }, [refresh]);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const result = await supabase.auth.signInWithPassword({ email, password });
    setPassword("");
    setBusy(false);
    if (result.error) {
      setMessage("Sign-in failed. Check the owner-issued account details.");
      return;
    }
    await refresh();
  }

  async function signInWithSso() {
    if (!ssoProviderId) return;
    setBusy(true);
    setMessage("");
    const result = await supabase.auth.signInWithSSO({
      providerId: ssoProviderId,
      options: { redirectTo: window.location.href },
    });
    if (result.error) {
      setBusy(false);
      setMessage("Single sign-on could not be started. Contact the newsroom owner.");
    }
  }

  async function verifyMfa(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const factors = await supabase.auth.mfa.listFactors();
    const factor = factors.data?.totp.find((candidate) => candidate.status === "verified");
    if (factors.error || !factor) {
      setBusy(false);
      setMessage("No verified TOTP factor is enrolled. Ask the owner to complete MFA enrollment.");
      return;
    }
    const result = await supabase.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: totp,
    });
    setTotp("");
    setBusy(false);
    if (result.error) {
      setMessage("The MFA code was rejected.");
      return;
    }
    await refresh();
  }

  if (state === "loading") {
    return <AccessPanel title="VERIFYING ACCESS">Checking the signed session and MFA assurance…</AccessPanel>;
  }
  if (state === "authorized") return <>{children}</>;

  return (
    <AccessPanel title="PRIVATE NEWSROOM">
      <p className="mb-4 text-sm text-muted-foreground">
        Accounts are owner-issued. There is no public registration, anonymous editing, or social profile surface.
      </p>
      {state === "signed_out" && (
        <div className="space-y-3">
          {ssoProviderId ? (
            <button className="brutalist-border bg-primary px-4 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy} type="button" onClick={() => void signInWithSso()}>
              {busy ? "REDIRECTING…" : "SIGN IN WITH NEWSROOM SSO"}
            </button>
          ) : allowDevelopmentPassword ? (
            <form className="space-y-3" onSubmit={signIn}>
              <p className="text-xs text-muted-foreground">Development fallback only. Production builds require a configured SSO provider.</p>
              <label className="block text-xs font-mono font-bold">
                EMAIL
                <input className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <label className="block text-xs font-mono font-bold">
                PASSWORD
                <input className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
              </label>
              <button className="brutalist-border bg-primary px-4 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy} type="submit">
                {busy ? "VERIFYING…" : "SIGN IN"}
              </button>
            </form>
          ) : (
            <p role="alert" className="text-xs text-destructive">Newsroom access is disabled until the owner configures the SSO provider.</p>
          )}
        </div>
      )}
      {state === "mfa_required" && (
        <form className="space-y-3" onSubmit={verifyMfa}>
          <p className="text-xs font-mono">FIRST FACTOR VERIFIED · MFA REQUIRED</p>
          <label className="block text-xs font-mono font-bold">
            AUTHENTICATOR CODE
            <input className="mt-1 w-full brutalist-border bg-background p-2 font-sans font-normal" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" required value={totp} onChange={(event) => setTotp(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          </label>
          <div className="flex gap-2">
            <button className="brutalist-border bg-primary px-4 py-2 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50" disabled={busy || totp.length !== 6} type="submit">
              VERIFY MFA
            </button>
            <button className="brutalist-border px-4 py-2 font-mono text-xs" type="button" onClick={() => void supabase.auth.signOut()}>SIGN OUT</button>
          </div>
        </form>
      )}
      {state === "error" && <button className="brutalist-border px-4 py-2 font-mono text-xs" onClick={() => void refresh()}>RETRY</button>}
      {message && <p role="alert" className="mt-3 text-xs text-destructive">{message}</p>}
      {session && <p className="mt-4 font-mono text-[10px] text-muted-foreground">SESSION: {session.user.email ?? session.user.id}</p>}
    </AccessPanel>
  );
}

function AccessPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="container flex min-h-[70vh] items-center justify-center py-12">
      <section className="brutalist-border w-full max-w-md bg-card p-6">
        <h1 className="mb-3 font-mono text-lg">{title}</h1>
        {children}
      </section>
    </main>
  );
}
