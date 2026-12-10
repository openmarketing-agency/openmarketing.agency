/**
 * A product launch drawn as the board's own submission form, filled in with exactly what OMA will send: the fields
 * each board asks for, in its order, with its character limits, chosen options, images and launch day. Fields come
 * from the draft's JSON (see `product-launches.md` in oma-campaigns); the agent validates the same limits on save.
 */

import type { ReactNode } from "react";
import { CalendarDays, Check, ImageIcon, Link2 } from "lucide-react";

import { platformName } from "@/lib/publication-labels";
import type { CampaignPublication } from "@/lib/server/agent-publications";

type Item = CampaignPublication;
type Data = Record<string, unknown>;

type FieldKind = "text" | "long" | "chips" | "image" | "gallery" | "choice" | "date" | "link" | "links" | "flag" | "maker";
export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  hint?: string;
  required?: boolean;
  /** Characters allowed, as [minimum, maximum]. */
  limit?: [number, number];
  /** The board's options, as [value sent, label shown]. */
  options?: [string | boolean, string][];
  /** For a launch day: what the open-day keyword means on this board. */
  firstOpen?: string;
}
interface Board { heading: string; sections: { title: string; fields: Field[] }[] }

const name: Field = { key: "$name", label: "Name", kind: "text", required: true };
const website: Field = { key: "$url", label: "Website", kind: "link", required: true };
const tagline = (limit: [number, number]): Field => ({ key: "tagline", label: "Tagline", kind: "text", required: true, limit });
const logo: Field = { key: "logo_url", label: "Logo", kind: "image", required: true };
const screenshots: Field = { key: "screenshot_urls", label: "Screenshots", kind: "gallery" };

/** Each board's form, field for field. Unknown boards get the shared browser-board form. */
const boards: Record<string, Board> = {
  "product-hunt": { heading: "Submit a launch", sections: [
    { title: "Main info", fields: [
      { ...name, label: "Name of the launch", limit: [1, 40] },
      tagline([1, 60]),
      { ...website, label: "Link to the launch" },
      { key: "additional_links", label: "Additional links", kind: "links" },
      { key: "twitter_handle", label: "X account of the launch", kind: "text" },
      { key: "description", label: "Description", kind: "long", required: true, limit: [6, 500] },
      { key: "topics", label: "Topics", kind: "chips", required: true, hint: "Up to 3" },
    ] },
    { title: "Images and media", fields: [
      { key: "thumbnail_url", label: "Thumbnail", kind: "image", required: true, hint: "Square, at least 240 × 240" },
      { key: "gallery_urls", label: "Gallery", kind: "gallery", hint: "Up to 8 images, 1270 × 760 recommended" },
      { key: "video_url", label: "Video", kind: "link" },
    ] },
    { title: "Makers", fields: [
      { key: "maker", label: "Did you work on this product?", kind: "choice",
        options: [[true, "I worked on this product"], [false, "I didn't work on this product"]] },
    ] },
    { title: "Extras", fields: [
      { key: "pricing", label: "Pricing", kind: "choice", required: true,
        options: [["free", "Free"], ["free_options", "Paid (with a free trial or plan)"], ["payment_required", "Paid"]] },
      { key: "first_comment", label: "First comment", kind: "long", limit: [1, 20000], hint: "Posted as the maker when the launch goes live" },
    ] },
    { title: "Launch", fields: [
      { key: "launch_date", label: "Launch date", kind: "date", firstOpen: "next-open", hint: "Goes live at 12:01 a.m. Pacific" },
    ] },
  ] },
  tinylaunch: { heading: "Launch your startup", sections: [
    { title: "Startup", fields: [
      name, website, tagline([1, 60]),
      { key: "description", label: "Description", kind: "long", required: true },
      { key: "category", label: "Category", kind: "chips", required: true },
      { ...logo, hint: "PNG, JPEG or WebP, up to 200 KB" },
    ] },
    { title: "Maker profile", fields: [{ key: "maker", label: "Maker", kind: "maker", required: true }] },
    { title: "Launch", fields: [
      { key: "launch_date", label: "Launch date", kind: "date", firstOpen: "next-free", hint: "Free launches are checked by a moderator" },
    ] },
  ] },
  "saas-page": { heading: "Submit your product", sections: [
    { title: "Basics", fields: [
      name, website, tagline([10, 180]),
      { key: "description", label: "Short description", kind: "long", required: true, limit: [50, 500] },
      { key: "longDescription", label: "Long description", kind: "long", required: true, limit: [200, 5000] },
    ] },
    { title: "Media", fields: [
      { key: "logo", label: "Logo", kind: "image", required: true },
      { key: "images", label: "Screenshots", kind: "gallery", required: true, hint: "1 to 5 images" },
    ] },
    { title: "Details", fields: [
      { key: "category", label: "Category", kind: "chips", required: true },
      { key: "tags", label: "Tags", kind: "chips", required: true },
      { key: "productType", label: "Product type", kind: "text", required: true },
      { key: "pricingModel", label: "Pricing model", kind: "text", required: true },
      { key: "hasFreePlan", label: "Free plan", kind: "flag", required: true },
      { key: "developmentStage", label: "Development stage", kind: "text", required: true },
      { key: "alternatives", label: "Alternatives", kind: "chips" },
      { key: "promoCode", label: "Promo code", kind: "text" },
      { key: "makerCountry", label: "Maker country", kind: "text" },
    ] },
    { title: "Launch", fields: [{ key: "weekStart", label: "Launch week", kind: "date", required: true, hint: "The weekly board starts on Monday" }] },
  ] },
  "toolfound-mcp": { heading: "Submit a tool", sections: [
    { title: "Tool", fields: [name, website, { key: "$text", label: "Description", kind: "long", required: true }] },
  ] },
};

/** LaunchOnIt, DevHunt, Fazier and Peerlist: what their forms ask, plus each board's own field. */
const browserExtras: Record<string, Field> = {
  devhunt: { key: "github_url", label: "GitHub repository", kind: "link" },
  fazier: { key: "pricing", label: "Pricing", kind: "text" },
  peerlist: { key: "categories", label: "Categories", kind: "chips" },
  launchonit: { key: "use_cases", label: "Use cases", kind: "chips" },
};

function boardForm(platform: string): Board {
  const known = boards[platform];
  if (known) return known;
  const extra = browserExtras[platform];
  return { heading: "Submit your product", sections: [
    { title: "Product", fields: [name, website, tagline([1, 60]),
      { key: "description", label: "Description", kind: "long", required: true }, ...(extra ? [extra] : [])] },
    { title: "Media", fields: [logo, screenshots] },
  ] };
}

/** A launch board's form fields in the order the board asks for them, for an editor that follows the same form. */
export function launchFormFields(platform: string): Field[] {
  return boardForm(platform).sections.flatMap(({ fields }) => fields);
}

/** The draft's fields: its JSON, or for a plain-text board (Toolfound) the text itself. */
export function launchFields(item: Pick<Item, "content">): Data | null {
  try {
    const value: unknown = JSON.parse(item.content.text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Data : null;
  } catch {
    return null;
  }
}

function valueOf(item: Item, data: Data, key: string): unknown {
  if (key === "$name") return item.content.title;
  if (key === "$url") return item.target?.url;
  if (key === "$text") return item.content.text;
  return data[key];
}

const filled = (value: unknown) => value !== undefined && value !== null && value !== ""
  && !(Array.isArray(value) && value.length === 0);

function text(value: unknown) {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  // SaaS Page and some boards take a comma-separated string.
  return text(value).split(",").map((part) => part.trim()).filter(Boolean);
}

function httpsImage(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.protocol === "https:" ? url.href : "";
}

/** A launch day as the board's scheduler shows it. */
export function launchDay(value: unknown, firstOpen = "next-open") {
  const raw = text(value);
  if (!raw || raw === firstOpen || raw === "next-open" || raw === "next-free") return "The first open day";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(raw + "T12:00:00Z") : null;
  return day && !Number.isNaN(day.getTime())
    ? new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(day)
    : raw;
}

/** What a reviewer should know about a field before approving: empty but required, or outside the board's limits. */
export function fieldProblem(field: Field, value: unknown): string | undefined {
  if (field.kind === "date" && !field.required) return undefined;
  if (!filled(value)) return field.required ? "Not filled in" : undefined;
  if (field.limit && typeof value === "string") {
    const length = [...value].length;
    if (length > field.limit[1]) return `${length - field.limit[1]} over the limit`;
    if (length < field.limit[0]) return `${field.limit[0] - length} short of the minimum`;
  }
  return undefined;
}

function Counter({ field, value }: { field: Field; value: unknown }) {
  if (!field.limit || typeof value !== "string") return null;
  const length = [...value].length;
  const bad = length > field.limit[1] || length < field.limit[0];
  return <span className="np-lf-count" data-over={bad || undefined}>{length}/{field.limit[1]}</span>;
}

function Box({ children, long }: { children: ReactNode; long?: boolean }) {
  return <div className="np-lf-box" data-long={long || undefined}>{children}</div>;
}

function Value({ field, value }: { field: Field; value: unknown }) {
  switch (field.kind) {
    case "long":
      return <Box long>{text(value)}</Box>;
    case "link":
      return <Box><Link2 size={14} aria-hidden="true" className="np-lf-icon" />{text(value)}</Box>;
    case "links":
      return <div className="np-lf-stack">{list(value).map((link) => <Box key={link}>
        <Link2 size={14} aria-hidden="true" className="np-lf-icon" />{link}</Box>)}</div>;
    case "chips":
      return <ul className="np-lf-chips">{list(value).map((chip) => <li key={chip}>{chip}</li>)}</ul>;
    case "date":
      return <Box><CalendarDays size={14} aria-hidden="true" className="np-lf-icon" />{launchDay(value, field.firstOpen)}</Box>;
    case "flag":
      return <Box>{value === true ? "Yes" : value === false ? "No" : text(value)}</Box>;
    case "choice": {
      const chosen = field.key === "maker" && value === undefined ? true : value;
      return <div className="np-lf-options" role="radiogroup" aria-label={field.label} aria-readonly="true">
        {(field.options ?? []).map(([option, label]) => {
          const on = option === chosen;
          return <span key={String(option)} role="radio" aria-checked={on} data-on={on || undefined}>
            <span className="np-lf-radio" aria-hidden="true">{on && <Check size={11} strokeWidth={3.5} />}</span>{label}
          </span>;
        })}
      </div>;
    }
    case "maker": {
      const maker = value && typeof value === "object" ? value as Data : {};
      const fullName = [text(maker.first_name), text(maker.last_name)].filter(Boolean).join(" ");
      return <div className="np-lf-maker">
        <span className="np-lf-avatar" aria-hidden="true">{fullName.slice(0, 1).toUpperCase() || "·"}</span>
        <span><strong>{fullName || "Maker"}</strong>{text(maker.handle) && <span>@{text(maker.handle)}</span>}
          {text(maker.x_handle) && <span>X {text(maker.x_handle)}</span>}</span>
      </div>;
    }
    case "image": {
      const src = httpsImage(value);
      return <span className="np-lf-image" data-square="">
        {/* Board images are the public files the board will fetch. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src ? <img src={src} alt={`${field.label} that will be uploaded`} referrerPolicy="no-referrer" />
          : <ImageIcon size={20} aria-hidden="true" />}
      </span>;
    }
    case "gallery": {
      const sources = list(value).map(httpsImage).filter(Boolean);
      return <ul className="np-lf-gallery">{sources.map((src, index) => <li key={src}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={`${field.label} image ${index + 1}`} referrerPolicy="no-referrer" />
      </li>)}</ul>;
    }
    default:
      return <Box>{text(value)}</Box>;
  }
}

function FormField({ field, value }: { field: Field; value: unknown }) {
  const problem = fieldProblem(field, value);
  // Options and the launch day always draw: an unchosen option set shows the choices with none picked.
  const drawn = filled(value) || field.kind === "choice" || field.kind === "date";
  return (
    <div className="np-lf" data-problem={problem ? "" : undefined}>
      <div className="np-lf-label">
        <span>{field.label}{field.required && <span className="np-lf-required" aria-hidden="true"> *</span>}</span>
        <Counter field={field} value={value} />
      </div>
      {drawn ? <Value field={field} value={value} /> : <Box><span className="np-lf-empty">{problem ?? "Left empty"}</span></Box>}
      {problem && drawn && <p className="np-lf-problem">{problem}</p>}
      {field.hint && <p className="np-lf-hint">{field.hint}</p>}
    </div>
  );
}

/** The launch as the board's form, filled in. Optional fields the draft leaves empty are not drawn. */
export function LaunchPreview({ item }: { item: Item }) {
  const board = platformName(item.platform);
  const form = boardForm(item.platform);
  const data = launchFields(item) ?? {};
  return (
    <article className="np np-launch" data-board={item.platform} aria-label={`${board} submission form, filled in`}>
      <header className="np-launch-head">
        <span className="np-launch-board">{board}</span>
        <h3>{form.heading}</h3>
        <span className="np-launch-day"><CalendarDays size={13} aria-hidden="true" />
          {item.launchDate ? launchDay(item.launchDate) : launchDay(data.launch_date ?? data.weekStart)}</span>
      </header>
      {form.sections.map((section) => {
        const shown = section.fields.filter((field) => field.required || field.kind === "choice"
          || filled(valueOf(item, data, field.key)));
        if (!shown.length) return null;
        return <section key={section.title} className="np-launch-section" aria-label={section.title}>
          <h4>{section.title}</h4>
          {shown.map((field) => <FormField key={field.key} field={field} value={valueOf(item, data, field.key)} />)}
        </section>;
      })}
      <footer className="np-launch-foot">OMA fills in and submits this form only after you approve it.</footer>
    </article>
  );
}
