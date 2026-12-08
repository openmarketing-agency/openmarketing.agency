/** Displays missing workspace records inside the console’s existing main landmark. */

import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { Cushion } from "@/components/design-system";

export default function ConsoleNotFound() {
  return (
    <section className="ds-page" data-width="narrow" aria-labelledby="console-not-found-heading">
      <header className="ds-page-head">
        <div>
          <h1 id="console-not-found-heading">Page not found</h1>
          <p>Check the address or return to your campaigns.</p>
        </div>
      </header>
      <div><Cushion asChild><Link href="/dashboard"><ArrowLeft size={17} strokeWidth={2.6} aria-hidden="true" />Back to campaigns</Link></Cushion></div>
    </section>
  );
}
