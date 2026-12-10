/** Step icons for plan flow cards no tool does, by the glyph names the plan flow format allows. */

import {
  Archive, ArrowUpRight, AtSign, AudioLines, Award, Ban, Bandage, BookOpen, Bug, CalendarClock, CalendarDays,
  ChartColumn, ChartLine, CircleCheck, CircleDollarSign, ClipboardList, CloudUpload, CornerUpRight, Ear, Eye,
  FileChartColumn, FileText, Flag, FlaskConical, Funnel, GalleryHorizontal, Gauge, Gift, GitBranch, Handshake, Image,
  KeyRound, Languages, LifeBuoy, Link, Link2, ListChecks, ListFilter, ListOrdered, Mail, Map, Megaphone, MessageSquareText,
  Mic, MonitorPlay, MousePointerClick, Network, Newspaper, Palette, PanelsTopLeft, PenLine, Presentation, Radio,
  RefreshCw, Reply, Rocket, ScanSearch, Scissors, ScrollText, SearchCheck, Send, Share2, Shield, ShieldCheck, Signpost,
  Sparkle, Sparkles, Star, StickyNote, Swords, Tag, Target, Ticket, TrendingUp, TriangleAlert, UserPlus, Users,
  UsersRound, Video, Wrench, type LucideIcon,
} from "lucide-react";

import type { Glyph } from "@/lib/plan-flow";

export const glyphIcons: Record<Glyph, LucideIcon> = {
  baseline: Flag, keywords: KeyRound, listening: Ear, mentions: AtSign, competitors: Swords, audience: Users,
  trends: TrendingUp, news: Newspaper, "ai-answers": Sparkles, crawl: ScanSearch,
  plan: Map, brief: ClipboardList, "query-map": Network, goal: Target, prospects: ListFilter, "brand-kit": Palette,
  priorities: ListOrdered, "go-no-go": Signpost, schedule: CalendarDays,
  draft: PenLine, article: FileText, script: ScrollText, graphic: Image, video: Video, "screen-recording": MonitorPlay,
  demo: Presentation, clip: Scissors, podcast: Mic, voiceover: AudioLines, post: MessageSquareText,
  "landing-page": PanelsTopLeft, "case-study": BookOpen, translation: Languages, "launch-kit": Rocket,
  slides: GalleryHorizontal,
  review: Eye, approve: CircleCheck, polish: Sparkle, "fact-check": SearchCheck, gate: ShieldCheck, notes: StickyNote,
  blocked: Ban,
  publish: Send, email: Mail, scheduled: CalendarClock, release: Tag, version: GitBranch, deploy: CloudUpload,
  "submit-url": Link, "live-link": ArrowUpRight, share: Share2,
  reply: Reply, community: UsersRound, outreach: Megaphone, "link-request": Link2, partners: Handshake, events: Ticket,
  live: Radio, reviews: Star, support: LifeBuoy, giveaway: Gift,
  results: ChartColumn, growth: ChartLine, funnel: Funnel, signups: UserPlus, stars: Award, clicks: MousePointerClick,
  experiment: FlaskConical, speed: Gauge, report: FileChartColumn, revenue: CircleDollarSign, "re-check": ListChecks,
  fix: Wrench, bug: Bug, refresh: RefreshCw, redirect: CornerUpRight, alert: TriangleAlert, security: Shield,
  patch: Bandage, archive: Archive,
};
