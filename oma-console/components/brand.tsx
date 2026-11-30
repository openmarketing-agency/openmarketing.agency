import Image from "next/image";
import Link from "next/link";

export function Brand({ href = "/dashboard", onNavigate }: { href?: string; onNavigate?: () => void }) {
  return (
    <Link href={href} onNavigate={onNavigate} className="brand" aria-label="OMA home">
      <Image src="/oma-wordmark.svg" width={96} height={28} alt="" loading="eager" unoptimized />
    </Link>
  );
}
