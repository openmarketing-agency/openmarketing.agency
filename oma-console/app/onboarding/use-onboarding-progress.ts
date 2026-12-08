/** Live onboarding progress for the research and plan screens: polled every few seconds, paused in background tabs. */

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

const pollMs = 3_000;

export function useOnboardingProgress(initial?: OnboardingProgress) {
  const router = useRouter();
  const [progress, setProgress] = useState(initial);
  const [offline, setOffline] = useState(!initial);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (disposed) return;
      if (!document.hidden) {
        try {
          const response = await fetch("/api/onboarding", { cache: "no-store" });
          if (response.status === 401) return router.replace("/login");
          if (!disposed && response.ok) {
            setProgress(await response.json() as OnboardingProgress);
            setOffline(false);
          } else if (!disposed) setOffline(true);
        } catch {
          if (!disposed) setOffline(true);
        }
      }
      if (!disposed) timer = setTimeout(poll, pollMs);
    }
    timer = setTimeout(poll, pollMs);
    const resume = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [router]);

  return { progress, offline };
}

/** The browser's clock, ticking each second. Null until hydration, so server and client render the same first frame. */
export function useNow() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const first = setTimeout(update, 0);
    const tick = setInterval(update, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(tick);
    };
  }, []);
  return now;
}

/** Shows progress in the browser tab, so a background tab still says how far along onboarding is. */
export function useTabTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
