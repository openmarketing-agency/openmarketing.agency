"use client";
import { useActionState, useState } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { registerAction, type AuthFormState } from "@/app/actions/auth";
import { Cushion } from "@/components/design-system";
import { PasswordField } from "@/components/password-field";
export function RegisterForm() {
  const [email, setEmail] = useState("");
  const [state, action, pending] = useActionState<AuthFormState, FormData>(
    registerAction,
    undefined,
  );

  return (
    <form action={action} className="auth-form" aria-busy={pending}>
      <div className="ds-field">
        <label htmlFor="email">Email address</label>
        <input
          id="email"
          name="email"
          className="ds-input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          autoComplete="email"
          placeholder="you@company.com"
          required
        />
      </div>
      <PasswordField register />
      <PasswordField register confirm />
      {state?.error && <p className="ds-problem" role="alert">{state.error}</p>}
      <Cushion type="submit" tone="navy" className="auth-submit" disabled={pending}>
        {pending ? (
          <>
            Creating your account…
            <LoaderCircle size={17} className="spin" aria-hidden="true" />
          </>
        ) : (
          <>
            Create account
            <ArrowRight size={18} strokeWidth={2.6} aria-hidden="true" />
          </>
        )}
      </Cushion>
    </form>
  );
}
