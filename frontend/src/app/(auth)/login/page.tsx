"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useContext, useState } from "react";

import { RememberSessionOption } from "@/components/auth/remember-session-option";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuthDisabledContext, useAuth } from "@/core/auth/AuthProvider";
import { isValidEmail } from "@/core/auth/email";
import { resolveAuthNextPath } from "@/core/auth/next-path";
import {
  loadRememberLoginPreference,
  saveRememberLoginPreference,
} from "@/core/auth/remember-login";
import {
  canCreateRegularAccount,
  fetchSetupStatus,
  type SetupStatusResponse,
} from "@/core/auth/setup";
import { parseAuthError } from "@/core/auth/types";
import { useI18n } from "@/core/i18n/hooks";
import type { Translations } from "@/core/i18n/locales/types";

/** The message for a `?error=` code, or the generic failure. */
function loginErrorMessage(t: Translations, code: string) {
  // The code comes from the URL, so only the table's own keys name a message.
  // An inherited key such as `__proto__` or `constructor` resolves to an
  // object or a function instead. The page renders the object, and
  // `useState` calls the function as an initializer; both can crash the page.
  return Object.hasOwn(t.login.errors, code)
    ? t.login.errors[code as keyof typeof t.login.errors]
    : t.login.authFailed;
}

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAuthenticated } = useAuth();
  const { t } = useI18n();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [isLogin, setIsLogin] = useState(true);
  const [ssoProviders, setSsoProviders] = useState<
    { id: string; display_name: string; type: string }[]
  >([]);
  const [setupStatus, setSetupStatus] = useState<SetupStatusResponse | null>(
    null,
  );
  const [setupStatusPhase, setSetupStatusPhase] = useState<
    "checking" | "ready" | "unavailable"
  >("checking");
  const [setupStatusAttempt, setSetupStatusAttempt] = useState(0);

  // Extract error from query params (e.g., ?error=sso_failed)
  const errorParam = searchParams.get("error");
  // Direct auth-page entry with a suspended session: the layout hands the
  // SSR account_disabled verdict down through context — the only place the
  // reason is known before a (deliberately generic) login attempt.
  const ssrDisabled = useContext(AuthDisabledContext);
  const [error, setError] = useState(
    errorParam
      ? loginErrorMessage(t, errorParam)
      : ssrDisabled
        ? t.login.errors.account_disabled
        : "",
  );
  // Soft hint shown after a failed login when SSO is configured: an SSO-only
  // account has no local password, so the backend returns a generic
  // "incorrect email or password" (deliberately, to avoid account enumeration).
  // Nudge the user toward the SSO buttons without confirming the account exists.
  const [showSsoHint, setShowSsoHint] = useState(false);
  const [loading, setLoading] = useState(false);

  // Get next parameter for validated redirect
  const nextParam = searchParams.get("next");
  const redirectPath = resolveAuthNextPath(nextParam);
  const regularSignupAllowed = canCreateRegularAccount({
    // A failed probe must not expose registration while the system's setup
    // state is unknown. Existing users can still sign in normally.
    checked: setupStatusPhase === "ready",
    status: setupStatus,
  });
  const systemNeedsAdminSetup = setupStatus?.needs_setup === true;
  const showSetupStatusUnavailable =
    setupStatusPhase === "unavailable" ||
    (setupStatusAttempt > 0 && setupStatusPhase === "checking");

  // Redirect if already authenticated. Replace, so Back does not return to a
  // sign-in page that immediately redirects again.
  useEffect(() => {
    if (isAuthenticated) {
      router.replace(redirectPath);
    }
  }, [isAuthenticated, redirectPath, router]);

  useEffect(() => {
    const preference = loadRememberLoginPreference();
    setRememberMe(preference.rememberMe);
    if (preference.email) {
      setEmail(preference.email);
    }
  }, []);

  // Fetch setup state and SSO providers
  useEffect(() => {
    let cancelled = false;

    setSetupStatusPhase("checking");
    void fetchSetupStatus()
      .then((data) => {
        if (cancelled) return;
        setSetupStatus(data);
        setSetupStatusPhase("ready");
        if (data.needs_setup) {
          setIsLogin(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSetupStatus(null);
          setSetupStatusPhase("unavailable");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [setupStatusAttempt]);

  // SSO providers are static for the page lifetime and should not be coupled to
  // setup-status retries.
  useEffect(() => {
    let cancelled = false;

    // Fetch SSO providers (OIDC) — buttons render only when configured
    void fetch("/api/v1/auth/providers")
      .then((r) => r.json())
      .then(
        (data: {
          providers: { id: string; display_name: string; type: string }[];
        }) => {
          if (!cancelled) {
            setSsoProviders(data.providers ?? []);
          }
        },
      )
      .catch(() => {
        // Ignore errors; no SSO providers shown
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setShowSsoHint(false);

    if (!isLogin && !regularSignupAllowed) {
      setError(t.login.adminSetupRequiredDescription);
      return;
    }

    // The form is `noValidate`, so the browser no longer rejects addresses
    // its `type="email"` rule dislikes (e.g. a non-ASCII local part, which
    // the backend accepts — #7488). Apply the permissive JS check instead.
    const address = email.trim();
    if (!isValidEmail(address)) {
      setError(t.login.errors.invalid_email);
      return;
    }

    if (password.length < (isLogin ? 6 : 8)) {
      setError(
        isLogin
          ? t.login.errors.password_too_short
          : t.login.errors.registration_password_too_short,
      );
      return;
    }

    setLoading(true);
    try {
      const endpoint = isLogin
        ? "/api/v1/auth/login/local"
        : "/api/v1/auth/register";
      const body = isLogin
        ? new URLSearchParams({
            password,
            remember_me: String(rememberMe),
            username: address,
          })
        : JSON.stringify({ email: address, password, remember_me: rememberMe });

      const headers: HeadersInit = isLogin
        ? { "Content-Type": "application/x-www-form-urlencoded" }
        : { "Content-Type": "application/json" };

      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body,
        credentials: "include", // Important: include HttpOnly cookie
      });

      if (!res.ok) {
        const data = await res.json();
        const authError = parseAuthError(data);
        // account_disabled is the one code with user-facing copy of its own
        // (#4063 gap 3): the backend message is not localized. Login-only:
        // sign-up keeps the backend message verbatim so a suspended
        // account's email cannot be probed through the register surface.
        setError(
          isLogin && authError.code === "account_disabled"
            ? t.login.errors.account_disabled
            : authError.message,
        );
        // On a failed login with SSO configured, surface a hint pointing at the
        // SSO buttons — the "wrong password" may really mean "this is an SSO account".
        if (isLogin && ssoProviders.length > 0) {
          setShowSsoHint(true);
        }
        return;
      }

      saveRememberLoginPreference({ email: address, rememberMe });

      // Both login and register set a cookie — redirect to workspace
      router.push(redirectPath);
    } catch {
      setError(t.login.networkError);
    } finally {
      setLoading(false);
    }
  };

  // A signed-in session is already on its way to `redirectPath` (see the
  // effect above), so it never sees the sign-in form.
  if (isAuthenticated) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-gradient-to-b from-[#fdf2f3] via-white to-[#fbf5ec] px-6 text-[#0a1628]">
        <p className="text-sm text-[#6b7280]">{t.login.pleaseWait}</p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-gradient-to-b from-[#fdf2f3] via-white to-[#fbf5ec] px-6 py-12 text-[#0a1628]">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 [background:radial-gradient(60%_60%_at_50%_0%,#fbf5ec_0%,transparent_70%)]"
      />
      <div className="relative z-10 w-full max-w-md">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-3 transition-opacity hover:opacity-80"
        >
          <Image
            src="/wri/android-chrome-192x192.png"
            alt="World Research Institute"
            width={40}
            height={40}
            className="rounded-sm"
            priority
          />
          <div className="flex flex-col leading-tight">
            <span className="text-base font-semibold tracking-tight text-[#0a1628]">
              WRI AI
            </span>
            <span className="text-[10px] uppercase tracking-wider text-[#7b1e2b]">
              World Research Institute
            </span>
          </div>
        </Link>

        <div className="rounded-2xl border border-[#e5e7eb] bg-white p-8 shadow-sm">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[#0a1628]">
              {isLogin ? t.login.signInTitle : t.login.createAccountTitle}
            </h1>
          </div>

          {/* Upstream #4371: a slow/unreachable Gateway must offer a retry rather than
              silently leaving the page in an unknown state. Styled to the WRI skin (amber
              keeps it distinct from the maroon setup notice below). */}
          {showSetupStatusUnavailable && (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-md border-l-2 border-amber-500 bg-amber-50 px-3 py-2 text-sm"
            >
              <p className="font-medium text-[#0a1628]">
                {t.login.serviceUnavailableTitle}
              </p>
              <p className="mt-1 text-[#4b5563]">
                {t.login.serviceUnavailableDescription}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={setupStatusPhase === "checking"}
                onClick={() => {
                  setSetupStatusPhase("checking");
                  setSetupStatusAttempt((attempt) => attempt + 1);
                }}
              >
                {setupStatusPhase === "checking"
                  ? t.login.pleaseWait
                  : t.login.retry}
              </Button>
            </div>
          )}

          {systemNeedsAdminSetup && (
            <div className="mt-4 rounded-md border-l-2 border-[#7b1e2b] bg-[#fdf2f3] px-3 py-2 text-sm">
              <p className="font-medium text-[#0a1628]">
                {t.login.adminSetupRequiredTitle}
              </p>
              <p className="mt-1 text-[#4b5563]">
                {t.login.adminSetupRequiredDescription}
              </p>
              <Link
                href="/setup"
                className="mt-2 inline-block font-medium text-[#7b1e2b] underline-offset-4 hover:underline"
              >
                {t.login.createAdminAccount}
              </Link>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="email"
                className="text-xs font-medium tracking-wide text-[#374151] uppercase"
              >
                {t.login.email}
              </label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.login.emailPlaceholder}
                required
                autoComplete="email"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="password"
                className="text-xs font-medium tracking-wide text-[#374151] uppercase"
              >
                {t.login.password}
              </label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.login.passwordPlaceholder}
                required
                minLength={isLogin ? 6 : 8}
                autoComplete={isLogin ? "current-password" : "new-password"}
              />
            </div>

            {error && (
              <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}
            <RememberSessionOption
              checked={rememberMe}
              onCheckedChange={setRememberMe}
            />

            <Button
              type="submit"
              className="h-11 w-full bg-[#7b1e2b] text-base font-semibold text-white hover:bg-[#9a2a39]"
              disabled={loading}
            >
              {loading
                ? t.login.pleaseWait
                : isLogin
                  ? t.login.signIn
                  : t.login.createAccount}
            </Button>
          </form>

          {ssoProviders.length > 0 && (
            <div className="mt-4 space-y-2">
              {isLogin && (
                <div className="relative my-4">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t border-[#e5e7eb]" />
                  </div>
                  <div className="relative flex justify-center text-xs uppercase">
                    <span className="bg-white px-2 text-[#6b7280]">
                      {t.login.orContinueWith}
                    </span>
                  </div>
                </div>
              )}
              {showSsoHint && (
                <p className="text-center text-sm text-[#6b7280]">
                  {t.login.ssoHint}
                </p>
              )}
              {ssoProviders.map((provider) => (
                <Button
                  key={provider.id}
                  type="button"
                  variant="outline"
                  className="h-11 w-full border-[#e5e7eb] text-[#0a1628] hover:bg-[#fbf5ec]"
                  disabled={loading}
                  onClick={() => {
                    window.location.href = `/api/v1/auth/oauth/${provider.id}?next=${encodeURIComponent(redirectPath)}&remember_me=${String(rememberMe)}`;
                  }}
                >
                  {t.login.continueWith(provider.display_name)}
                </Button>
              ))}
            </div>
          )}

          {regularSignupAllowed && (
            <div className="mt-6 text-center text-sm text-[#4b5563]">
              <button
                type="button"
                onClick={() => {
                  setIsLogin(!isLogin);
                  setError("");
                  setShowSsoHint(false);
                }}
                className="font-medium text-[#7b1e2b] underline-offset-4 hover:underline"
              >
                {isLogin ? t.login.noAccountSignUp : t.login.haveAccountSignIn}
              </button>
            </div>
          )}
        </div>

        <div className="mt-6 text-center text-xs text-[#6b7280]">
          <Link
            href="/"
            className="font-medium text-[#4b5563] underline-offset-4 hover:text-[#0a1628] hover:underline"
          >
            {t.login.backToHome}
          </Link>
        </div>
      </div>
    </div>
  );
}
