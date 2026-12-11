/** The brand under the rail's logo: it opens a short menu of the brand's pages, as the rail design draws it. */

"use client";

import { useContext, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen, ChevronsUpDown, Image as ImageIcon, UserRound, X } from "lucide-react";

import { RailNavigate } from "@/components/rail-navigate";
import { brandInitial, campaignCount } from "@/lib/brand-words";
import "./brand-switcher.css";

export type BrandSummary = { name: string; host?: string; campaigns: number };

const pages = [
  { href: "/brand", label: "Brand profile", detail: "What you sell, who it’s for, links", Icon: UserRound },
  { href: "/brand/playbook", label: "Playbook", detail: "Strategy, messages, what needs your OK", Icon: BookOpen },
  { href: "/brand/assets", label: "Assets", detail: "Logos, colours, images, your files", Icon: ImageIcon },
] as const;

export function BrandSwitcher({ name, host, campaigns }: BrandSummary) {
  const pathname = usePathname();
  const railNavigate = useContext(RailNavigate);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Beside the rail on desktops; in the phone drawer the rail is already open, so the menu opens in place.
  const [open, setOpen] = useState<{ pathname: string; inline: boolean; at?: CSSProperties }>();
  const shown = open?.pathname === pathname ? open : undefined;

  function toggle() {
    if (shown) return setOpen(undefined);
    const target = button.current;
    const rail = target?.closest(".rail");
    if (!target || !rail) return;
    const inline = rail.classList.contains("rail-open");
    const top = target.getBoundingClientRect().top;
    // The rail's closed width is 76px; the menu keeps 8px from it, as in the design, even while the rail is open.
    setOpen({ pathname, inline, at: inline ? undefined : { top: Math.max(8, top - 4), left: rail.getBoundingClientRect().left + 84 } });
  }

  function close(focusButton = false) {
    setOpen(undefined);
    if (focusButton) button.current?.focus();
  }

  useEffect(() => {
    if (!shown) return;
    menu.current?.querySelector<HTMLElement>("a")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(undefined);
      button.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(undefined);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [shown]);

  const initial = brandInitial(name);
  const panel = shown && (
    <div ref={menu} id={menuId} className="brm" data-inline={shown.inline || undefined} style={shown.at} role="group" aria-label={`${name} brand`}>
      <div className="brm-h">
        <span className="brt big" aria-hidden="true">{initial}</span>
        <div>
          <strong>{name}</strong>
          <small>{host ? `${host} · ` : ""}{campaignCount(campaigns)}</small>
        </div>
        <button type="button" className="brm-x" aria-label="Close" onClick={() => close(true)}>
          <X size={15} strokeWidth={2.8} aria-hidden="true" />
        </button>
      </div>
      {pages.map(({ href, label, detail, Icon }) => (
        <Link key={href} href={href} className="brm-i" aria-current={pathname === href ? "page" : undefined}
          onClick={() => close()} onNavigate={railNavigate && (() => railNavigate(href))}>
          <Icon size={17} strokeWidth={2.3} aria-hidden="true" />
          <span><b>{label}</b><small>{detail}</small></span>
        </Link>
      ))}
    </div>
  );

  return (
    <>
      <button ref={button} type="button" className="brsw" aria-expanded={Boolean(shown)} aria-controls={shown ? menuId : undefined}
        aria-label={`Brand: ${name}. Open the brand’s pages`} onClick={toggle}>
        <span className="brt" aria-hidden="true">{initial}</span>
        <span className="rail-label brn"><strong>{name}</strong>{host && <small>{host}</small>}</span>
        <ChevronsUpDown className="rail-label brc" size={16} strokeWidth={2.4} aria-hidden="true" />
      </button>
      {panel && (shown.inline ? panel : createPortal(panel, document.body))}
    </>
  );
}
