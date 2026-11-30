import Link from "next/link";

import { logoutAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { getSessionUser } from "@/lib/dal";

/**
 * Server Component: reads the session for the header. `getSessionUser` never
 * redirects, so public pages keep working when nobody is signed in.
 */
export async function SessionNav() {
  const user = await getSessionUser();

  if (!user) {
    return (
      <>
        <Link href="/login" className="text-muted-foreground hover:text-foreground">
          Sign in
        </Link>
        <Button asChild size="sm"><Link href="/register">Create account</Link></Button>
      </>
    );
  }

  return (
    <>
      <span className="hidden max-w-[16rem] truncate text-muted-foreground sm:inline" title={user.email}>
        {user.email}
      </span>
      <form action={logoutAction}>
        <Button type="submit" variant="outline" size="sm">
          Sign out
        </Button>
      </form>
    </>
  );
}
