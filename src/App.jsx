import React, { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./supabaseClient";
import { loadCloudStateWithRetry, saveCloudState, flushCloudStateSync, getLocalCache, getSnapshots, hasRealData, onSyncStatusChange } from "./lib/cloudSync";
import logoUrl from "./logo.png";
import logoUrlDay from "./logo2.png";
import meditationAudio from "./meditation.mp3";
import tradovateLogoUrl from "./tradovate.png";
import tradingviewLogoUrl from "./TV.png";

// ─── THEME — DR. JOURNAL (Neon) ─────────────────────────────────────────────────
// C is intentionally a single mutable object — every component reads C.xxx at
// render time, so mutating its properties (via applyTheme) re-colors the whole
// app without needing to thread theme through every component as a prop.
// Palette locked to the Dr. Journal brand marks: #A1E503 (neon green), #000000
// (black), #FEFEFE (white). There's one accent (Neon), but it now comes in a
// Night (black/white) and Day (white/near-black) variant — C.logoUrl also
// switches with mode, since Day mode uses a separate logo asset (logo2.png)
// designed to sit on a light background.
const C = {
  bg: "#000000", surface: "#0A0A0A", surfaceHigh: "#1A1A1A",
  border: "#242424", borderLight: "#333333",
  accent: "#A1E503", accentDim: "#A1E50322", accentHover: "#8CCB02",
  accent2: "#39FF9E", accent2Dim: "#39FF9E22", accent2Hover: "#22D983",
  purple: "#B026FF", purpleDim: "#B026FF1f",
  red: "#FF2965", redDim: "#FF296522",
  yellow: "#FFD400", yellowDim: "#FFD40022",
  blue: "#00E5FF", blueDim: "#00E5FF22",
  text: "#FEFEFE", textMuted: "#A6A6A6", textDim: "#6E6E6E",
  sidebar: "#000000",
  logoUrl,
};

// Night — black background, white text, full-brightness neon semantic colors.
const NIGHT_BASE = {
  bg: "#000000", surface: "#0A0A0A", surfaceHigh: "#1A1A1A", border: "#242424", borderLight: "#333333",
  text: "#FEFEFE", textMuted: "#A6A6A6", textDim: "#6E6E6E", sidebar: "#000000",
  purple: "#B026FF", purpleDim: "#B026FF1f", red: "#FF2965", redDim: "#FF296522",
  yellow: "#FFD400", yellowDim: "#FFD40022", blue: "#00E5FF", blueDim: "#00E5FF22",
  logoUrl,
};
// Day — soft off-white background, dark (near-black) text, and deeper/more
// saturated versions of the semantic colors so red/yellow/blue/purple keep
// enough contrast against a light background (the night versions are tuned
// to glow on black and wash out on white).
const DAY_BASE = {
  bg: "#F6F8F2", surface: "#FFFFFF", surfaceHigh: "#EDF1E7", border: "#DCE3D2", borderLight: "#C7D0BB",
  text: "#12160F", textMuted: "#565F51", textDim: "#828C7C", sidebar: "#FFFFFF",
  purple: "#7A1FCC", purpleDim: "#7A1FCC1f", red: "#D6003C", redDim: "#D6003C1a",
  yellow: "#9C7300", yellowDim: "#9C73001a", blue: "#0088B3", blueDim: "#0088B31a",
  logoUrl: logoUrlDay,
};

// Slate — an alternative navy/slate palette (opt-in via Settings →
// Appearance). Dark-only: no light variant was specified for it, so
// selecting Slate ignores the Day/Night mode setting.
const SLATE_BASE = {
  bg: "#020617", surface: "#0F172B", surfaceHigh: "#324155", border: "#1E293B", borderLight: "#334155",
  text: "#F1F5F9", textMuted: "#94A3B8", textDim: "#64748B", sidebar: "#020617",
  purple: "#A78BFA", purpleDim: "#A78BFA1f", red: "#DF6C69", redDim: "#DF6C6922",
  yellow: "#FBBF24", yellowDim: "#FBBF2422", blue: "#38BDF8", blueDim: "#38BDF822",
  logoUrl,
};

const THEMES = {
  "Neon": { accent: "#A1E503", accentHover: "#8CCB02", accent2: "#39FF9E", accent2Hover: "#22D983" },
  "Slate": { accent: "#42CB91", accentHover: "#34A97A", accent2: "#34D399", accent2Hover: "#22B88A" },
};

// ── Color math for the Custom theme — derives a full palette from just the
// 4 colors the person actually picks (background, card, accent, text). ──
function hexToRgb(hex) {
  const h = hex.replace("#", "");
  const n = h.length === 3 ? h.split("").map(c => c + c).join("") : h;
  const v = parseInt(n, 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
}
function rgbToHex(r, g, b) {
  const c = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}
function mixHex(hexA, hexB, t) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  return rgbToHex(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
}
const lighten = (hex, t) => mixHex(hex, "#ffffff", t);
const darken = (hex, t) => mixHex(hex, "#000000", t);
function hexLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}
const DEFAULT_CUSTOM_THEME = { bg: "#000000", surface: "#0A0A0A", accent: "#A1E503", text: "#FEFEFE" };
// Builds a full base palette (border/muted-text/semantic colors/etc.) from
// the 4 colors a person picks for the Custom theme, so they get a coherent
// full theme without having to individually tune a dozen supporting colors.
function buildCustomBase(custom) {
  const c = { ...DEFAULT_CUSTOM_THEME, ...custom };
  const dark = hexLuminance(c.bg) < 0.5;
  const tint = dark ? lighten : darken; // direction to nudge bg for surfaceHigh/border
  const mutedMix = dark ? darken : lighten; // direction to nudge text for muted/dim text
  return {
    bg: c.bg, surface: c.surface, surfaceHigh: tint(c.surface, 0.18),
    border: tint(c.bg, 0.16), borderLight: tint(c.bg, 0.26),
    text: c.text, textMuted: mutedMix(c.text, 0.35), textDim: mutedMix(c.text, 0.58),
    sidebar: c.bg,
    // Semantic colors aren't user-picked — loss/warning/info stay recognizable
    // conventions, just tuned bright-for-dark or deep-for-light like the
    // built-in themes do, so they keep contrast against a custom background.
    purple: dark ? "#B026FF" : "#7A1FCC", purpleDim: (dark ? "#B026FF" : "#7A1FCC") + "1f",
    red: dark ? "#FF2965" : "#D6003C", redDim: (dark ? "#FF2965" : "#D6003C") + "22",
    yellow: dark ? "#FFD400" : "#9C7300", yellowDim: (dark ? "#FFD400" : "#9C7300") + "22",
    blue: dark ? "#00E5FF" : "#0088B3", blueDim: (dark ? "#00E5FF" : "#0088B3") + "22",
    logoUrl: dark ? logoUrl : logoUrlDay,
  };
}
function buildCustomTheme(custom) {
  const c = { ...DEFAULT_CUSTOM_THEME, ...custom };
  const dark = hexLuminance(c.bg) < 0.5;
  const hoverMix = dark ? darken : lighten;
  return { accent: c.accent, accentHover: hoverMix(c.accent, 0.14), accent2: lighten(c.accent, 0.25), accent2Hover: hoverMix(lighten(c.accent, 0.25), 0.14) };
}

// Gradient wordmark style (neon green → spring green), matching the Dr. Journal logo.
// A function (not a static object) because C's colors are mutated by applyTheme() —
// this must be re-evaluated at render time to pick up the active theme's colors.
const gradientTextStyle = () => ({
  backgroundImage: `linear-gradient(90deg, ${C.accent}, ${C.accent2}, ${C.text})`,
  WebkitBackgroundClip: "text",
  WebkitTextFillColor: "transparent",
  backgroundClip: "text",
});

function applyTheme(themeName = "Neon", mode = "night", transparency = 0, popupTransparency = 0, customTheme = null) {
  const theme = themeName === "Custom" ? buildCustomTheme(customTheme) : (THEMES[themeName] || THEMES["Neon"]);
  const base = themeName === "Custom" ? buildCustomBase(customTheme) : themeName === "Slate" ? SLATE_BASE : (mode === "day" ? DAY_BASE : NIGHT_BASE);
  Object.assign(C, base, theme, { accentDim: theme.accent + "22", accent2Dim: theme.accent2 + "22" });
  // Interface Transparency (Settings → adjustable 0–90): 0 = fully solid
  // panels, 90 = nearly invisible. Cards and their sub-panels (surfaceHigh)
  // use this. Popups/modals and the sidebar use their own separate
  // "Popups & Sidebar Transparency" value below, so they can be tuned
  // independently from regular cards.
  const t = Math.max(0, Math.min(90, transparency));
  const pt = Math.max(0, Math.min(90, popupTransparency));
  const toAlpha = pct => Math.round((1 - Math.max(0, Math.min(95, pct)) / 100) * 255).toString(16).padStart(2, "0");
  C.surface = base.surface.slice(0, 7) + toAlpha(t);
  C.surfaceHigh = base.surfaceHigh.slice(0, 7) + toAlpha(t - 10);
  C.modalBg = base.surface.slice(0, 7) + toAlpha(pt);
  C.sidebar = base.sidebar.slice(0, 7) + toAlpha(pt - 15);
}

function buildGlobalCSS() {
  return `
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap');
  *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
  html{-webkit-text-size-adjust:100%}
  body{
    background:
      radial-gradient(circle at 15% 10%, ${C.accent}12, transparent 42%),
      radial-gradient(circle at 85% 0%, ${C.blue}0e, transparent 46%),
      radial-gradient(circle at 50% 100%, ${C.accent2}0e, transparent 55%),
      ${C.bg};
    color:${C.text};font-family:'Inter',sans-serif;min-height:100vh;overflow:hidden;
  }
  /* Cards, modals, and the sidebar use semi-transparent surface colors so the
     background glow / watermark stays clearly visible underneath — no blur,
     just true transparency. */
  ::-webkit-scrollbar{width:4px;height:4px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{background:${C.border};border-radius:2px}
  input,textarea,select{font-family:inherit}
  input[type="date"],input[type="time"]{min-width:0;max-width:100%}
  input[type="date"]::-webkit-calendar-picker-indicator,input[type="time"]::-webkit-calendar-picker-indicator{transform:scale(0.8);margin-left:2px;padding:0}
  input[type="date"]::-webkit-datetime-edit,input[type="time"]::-webkit-datetime-edit{padding:0}
  input[type="date"]::-webkit-datetime-edit-fields-wrapper,input[type="time"]::-webkit-datetime-edit-fields-wrapper{padding:0}
  button{cursor:pointer;font-family:inherit}
  /* "+ Add Trade" style — pill with an accent outline that brightens and
     glows on hover, matching whichever theme accent is currently active. */
  .btn-teal-outline{
    background:${C.bg};
    border:1.5px solid ${C.accent}66;
    color:${C.text};
  }
  .btn-teal-outline:hover{
    background:${C.accent}14;
    border-color:${C.accent};
    box-shadow:0 0 0 3px ${C.accent}22, 0 0 18px ${C.accent}4d;
  }
  .btn-teal-outline:active{
    transform:scale(0.98);
  }
  .btn-teal-outline:disabled{
    cursor:not-allowed;
  }
  .mono{font-family:'Inter',sans-serif}
  @keyframes fadeIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes spin{to{transform:rotate(360deg)}}
  @keyframes spadeBounce{0%,80%,100%{transform:translateY(0) scale(1);opacity:0.45}40%{transform:translateY(-12px) scale(1.15);opacity:1}}
  @keyframes livePulse{0%{box-shadow:0 0 0 0 currentColor}70%{box-shadow:0 0 0 6px transparent}100%{box-shadow:0 0 0 0 transparent}}
  .fade-in{animation:fadeIn 0.2s ease forwards}

  /* Page-to-page transition — plays whenever the sidebar/nav swaps which
     page is mounted (see the key={page} wrapper around PageErrorBoundary
     in App). Kept as its own class/keyframes (separate from .fade-in, which
     is used all over for small in-page reveals like dropdowns/tooltips) so
     it can be tuned independently — page changes get a touch more motion
     (slide + fade) since they're a bigger visual context switch. */
  @keyframes pageTransitionIn{from{opacity:0;transform:translateY(14px) scale(0.995)}to{opacity:1;transform:none}}
  .page-transition{height:100%;animation:pageTransitionIn 0.28s cubic-bezier(0.22,1,0.36,1)}
  @media (prefers-reduced-motion: reduce){
    .page-transition{animation:none}
    .fade-in{animation:none}
  }

  /* ── Global overflow safety net ───────────────────────────────────────
     By default, a flex or grid ITEM's minimum width is "auto" — i.e. it
     refuses to shrink below the width of its own content (a long $ value,
     an unbroken string, a wide label). That's the #1 cause of "cards
     overflow on mobile": one long number inside a card forces the whole
     grid track — and often the whole page — wider than the viewport. This
     rule resets every direct child of any inline flex/grid container back
     to min-width:0 so it can actually shrink to fit; elements that must
     stay full-size already set flexShrink:0 / an explicit width, which
     this does not affect. */
  [style*="display: flex"] > *, [style*="display: grid"] > *{min-width:0}
  html{overflow-x:hidden;max-width:100vw}
  img,svg{max-width:100%}

  /* ── Responsive: mobile topbar + sidebar drawer ───────────────────────── */
  .mobile-topbar{display:none}
  .desktop-header{display:flex}
  .sidebar-scrim{display:none}
  .calendar-scroll{overflow-x:visible}

  /* ── Responsive: desktop header ────────────────────────────────────────
     Between the mobile-topbar breakpoint (760px) and full desktop width the
     header has too many items to fit on one line, so it sheds the least
     essential groups first (contact links, then the nav-label+clock group)
     and shrinks the account/user name labels before anything gets clipped. */
  @media (max-width: 1300px){
    .hdr-contacts{display:none !important}
  }
  @media (max-width: 1040px){
    .hdr-left{display:none !important}
  }
  @media (max-width: 860px){
    .hdr-sync{display:none !important}
    .hdr-acct-label{max-width:70px !important}
    .hdr-user-label{display:none !important}
  }
  @media (max-width: 761px){
    .desktop-header{padding:10px 12px !important;gap:6px !important}
  }

  @media (max-width: 880px){
    [style*="grid-template-columns: repeat(4, 1fr)"]{grid-template-columns:repeat(2,1fr) !important}
    [style*="grid-template-columns: repeat(8, 1fr)"]{grid-template-columns:repeat(4,1fr) !important}
    [style*="grid-template-columns: repeat(3, 1fr)"]{grid-template-columns:repeat(2,1fr) !important}
    [style*="grid-template-columns: 1fr 1fr 1fr"]{grid-template-columns:repeat(2,1fr) !important}
    [style*="grid-template-columns: 1.6fr 1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1.4fr 1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1fr 1.2fr 1.2fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1.3fr 1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1fr 1fr 1.1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 2fr 1fr 1fr auto"]{grid-template-columns:1fr !important}
    [style*="repeat(auto-fill, minmax(360px, 1fr))"]{grid-template-columns:1fr !important}
  }

  @media (max-width: 760px){
    .app-sidebar{position:fixed !important;top:0;left:0;z-index:500;transform:translateX(-100%);transition:transform 0.25s ease;box-shadow:0 0 40px #000a}
    .app-sidebar.open{transform:translateX(0)}
    .sidebar-close-btn{display:block !important}
    .mobile-topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid ${C.border};background:${C.sidebar};flex-shrink:0}
    .desktop-header{display:none}
    .sidebar-scrim{display:block;position:fixed;inset:0;background:#000a;z-index:490}
    .calendar-scroll{overflow-x:auto !important}
    [style*="padding: 28px"]{padding:16px !important}
    [style*="padding: 24px"]{padding:16px !important}
    h1{font-size:19px !important}
  }

  @media (max-width: 600px){
    [style*="grid-template-columns: repeat(2, 1fr)"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: repeat(4, 1fr)"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: repeat(3, 1fr)"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1fr 1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: 1fr 1fr 1fr"]{grid-template-columns:1fr !important}
    [style*="grid-template-columns: repeat(7, 1fr)"]{grid-template-columns:repeat(3,1fr) !important}
    .calendar-scroll [style*="grid-template-columns: repeat(7, 1fr)"]{grid-template-columns:repeat(7,1fr) !important}
  }

  /* ── Responsive: stat-card rows ───────────────────────────────────────
     The generic grid-collapse rules above force every card onto its own
     full-width row, which stretches a small stat card (one label + one
     number) into a wide, mostly-empty rectangle — not overflowing, just
     ugly. Rows made only of small stat cards (StatCard/GlowStatCard and
     equivalent mini boxes) get their own rule instead: two even columns
     down to a small phone, one only below that, so each card keeps a
     sensible, roughly-square proportion instead of being stretched thin. */
  @media (max-width: 700px){
    .stat-grid{grid-template-columns:repeat(2,1fr) !important}
  }
  @media (max-width: 420px){
    .stat-grid{grid-template-columns:1fr !important}
  }

  /* ── Responsive: hero stat rows ───────────────────────────────────────
     A featured wide card (big number, badges) sharing a row with 2-3 plain
     stat cards — e.g. "Net P&L" next to "Win Rate"/"Day Win %". Collapsing
     this to one column (like the generic rule does) stretches the small
     stat cards just as badly as above. Instead: the featured card keeps a
     full-width row to itself, and the remaining stat cards drop into their
     own even 2-up grid underneath it. */
  @media (max-width: 880px){
    .hero-stat-grid{grid-template-columns:1fr 1fr !important}
    .hero-stat-grid > *:first-child{grid-column:1 / -1}
  }
  @media (max-width: 420px){
    .hero-stat-grid{grid-template-columns:1fr !important}
    .hero-stat-grid > *:first-child{grid-column:auto}
  }

  /* ── Privacy Mode: block printing (Print → Save as PDF is a common
     screenshot workaround). Only applied when the .privacy-print-lock
     class is present, i.e. the user has Privacy Mode + Block Printing on. ── */
  @media print{
    .privacy-print-lock{display:none !important}
  }
`;
}

// ─── OUTCOME COLORS ──────────────────────────────────────────────────────────
const outcomeColor = (outcome, pnl) => {
  if (outcome === "BE") return C.yellow;
  if (outcome === "Win" || pnl > 0) return C.accent;
  if (outcome === "Loss" || pnl < 0) return C.red;
  return C.textMuted;
};

// ─── UTILS ───────────────────────────────────────────────────────────────────
const fmt$ = (n) => { const a = Math.abs(n).toFixed(2); return n >= 0 ? `+$${a}` : `-$${a}`; };
// ─── MONEY / PERCENT DISPLAY (global $↔% toggle) ─────────────────────────────
// "%" mode shows a trade's P&L as a return on its notional (entry price ×
// size) instead of a dollar figure — useful when you want to think in terms
// of process/risk rather than account balance. Falls back to $ when a trade
// doesn't have enough data (no entry price or size) to compute a % return.
// Formats a trade's P&L in dollars. `value` lets callers pass a derived
// number (e.g. fee-adjusted Net P&L) instead of the trade's raw stored pnl.
const fmtPnlMode = (t, value) => fmt$(value ?? t.pnl);
const fmtDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
const ACCOUNT_COLORS = [C.accent, C.yellow, C.blue, "#ff8844", "#cc44ff", "#44ccff", "#ff44cc"];

// ─── PLAN / FEATURE GATING ────────────────────────────────────────────────────
// Journal Basic (free) vs Journal Plus. NOTE: this is client-side UI gating
// only — there's no backend/payment processor wired up yet, so it's easy to
// bypass via devtools. Fine for a prototype / trust-based rollout; swap the
// SET_PLAN dispatch for a real server-verified subscription check before
// charging real money.
const PLAN_NAME = { free: "Journal Basic", plus: "Journal Plus" };
// Journal Plus prices (display only — there is no payment system; the admin
// turns Plus on per user). Change the numbers here and everything updates.
const PRICE_MONTHLY = 25;
const PRICE_YEARLY = 199;
const PRICE_LIFETIME = 499;
const PRICE_YEARLY_SAVE = PRICE_MONTHLY * 12 - PRICE_YEARLY;                // 101
const PRICE_YEARLY_SAVE_PCT = Math.round(PRICE_YEARLY_SAVE / (PRICE_MONTHLY * 12) * 100); // 34
const PRICE_YEARLY_PER_MONTH = (PRICE_YEARLY / 12).toFixed(2);              // 16.58
const FREE_LIMITS = { maxTrades: 40, maxAccounts: 1, maxSetups: 4, maxScreenshots: 1 };
// Handle / Public Profile / Find Traders is temporarily disabled (reported
// not working) — flip this back on once it's fixed. Hides the "Handle"
// field in Account settings plus the Public Profile and Find Traders cards;
// doesn't touch anyone's already-stored handle/profilePublic data.
const FEATURE_USERNAME_ENABLED = false;
const PLUS_ONLY_PAGES = { mynotes: "My Notes", analytics: "Analytics", emotions: "Edge Score", finances: "Prop Firms", livecapital: "Live Capital", myrecord: "My Record" };
// ── PROMO MODE ──────────────────────────────────────────────────────────────
// All Journal Plus-gated features are temporarily unlocked for every user while we
// run a free promo. To restore normal paywalling later, just flip this flag
// back to false (or swap the isPlus body back to `state.plan === "plus"`).
const PROMO_ALL_FEATURES_FREE = false;
// New sign-ups are on Journal Basic. A user's plan comes from their Supabase
// login record (app_metadata.plan), which only the project owner can change
// (see the SQL in the setup notes). It is deliberately NOT read from the
// journal data the user saves, because users can edit that themselves.
// plan_until (optional) is the date Plus ends. No date = lifetime. After the date
// passes, the app treats the user as Journal Basic again, automatically.
const plusIsActive = (u) => u?.plan === "plus" && (!u.planUntil || Date.now() < new Date(u.planUntil).getTime());
const isPlus = (state) => PROMO_ALL_FEATURES_FREE || state.isDemo === true || plusIsActive(state.currentUser);
const canAddTrade = (state) => isPlus(state) || state.trades.length < FREE_LIMITS.maxTrades;
const canAddAccount = (state) => isPlus(state) || state.accounts.length < FREE_LIMITS.maxAccounts;
const canAddSetup = (state) => isPlus(state) || state.strategies.length < FREE_LIMITS.maxSetups;
// Opens the Add Trade modal, or the upgrade paywall if the free trade cap is hit.
const openAddTrade = (state, dispatch, trade) => {
  if (trade || canAddTrade(state)) dispatch({ type: "OPEN_MODAL", modal: trade ? { type: "add_trade", trade } : "add_trade" });
  else dispatch({ type: "OPEN_MODAL", modal: "upgrade" });
};

const PlusBadge = ({ small }) => (
  <span style={{ background: `linear-gradient(90deg, ${C.blue}, ${C.purple})`, color: "#fff", fontSize: small ? 8 : 9, fontWeight: 800, letterSpacing: 0.5, padding: small ? "1px 6px" : "2px 8px", borderRadius: 20, whiteSpace: "nowrap" }}>✨ PLUS</span>
);

// Shows the uploaded profile picture if one's set, otherwise the colored
// initial-letter circle — used in the header dropdown, its panel, and the
// sidebar account card, so all three stay in sync automatically.
const UserAvatar = ({ state, size = 24, fontSize = 12 }) => {
  const initial = (state.currentUser?.name || state.currentUser?.email || "?").charAt(0).toUpperCase();
  return state.profileAvatar ? (
    <img src={state.profileAvatar} alt="" style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
  ) : (
    <span style={{ width: size, height: size, borderRadius: "50%", background: C.accentDim, color: C.accent, display: "flex", alignItems: "center", justifyContent: "center", fontSize, fontWeight: 800, flexShrink: 0 }}>
      {initial}
    </span>
  );
};

// ── BRAND CONTACT/SOCIAL ICONS (inline SVG, not emoji) ────────────────────
const MailIcon = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="16" rx="2.5" />
    <path d="m2.5 5.5 9 6.5 9-6.5" />
  </svg>
);
const InstagramIcon = ({ size = 14, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
    <circle cx="12" cy="12" r="4.3" />
    <circle cx="17.4" cy="6.6" r="1.1" fill={color} stroke="none" />
  </svg>
);

// ── SIDEBAR NAV ICONS (inline SVG, one per page — not the same glyph reused) ──
const NAV_ICON_PATHS = {
  dashboard: <><rect x="3" y="3" width="7.5" height="7.5" rx="1.5" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" /></>,
  journal: <><path d="M6 2h9l3 3v17H6z" /><path d="M15 2v3h3" /><path d="M9 12h6M9 16h6M9 8h2" /></>,
  preparation: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>,
  checklist: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="m8.5 9 1.8 1.8L13.5 7.5" /><path d="M8 15.5h8" /></>,
  strategies: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5v13Z" /><path d="M4 19.5V6.5" /></>,
  analytics: <><path d="M4 20V10M11 20V4M18 20v-7" /><path d="M2 20h20" /></>,
  myrecord: <><path d="M8 21h8M12 17v4" /><path d="M7 4h10v5a5 5 0 0 1-10 0Z" /><path d="M7 5H4a1 1 0 0 0-1 1v1a4 4 0 0 0 4 4M17 5h3a1 1 0 0 1 1 1v1a4 4 0 0 1-4 4" /></>,
  mynotes: <><path d="M4 4h13l3 3v13H4z" /><path d="M8 9h8M8 13h8M8 17h5" /></>,
  emotions: <><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></>,
  finances: <><path d="M4 21V9l8-6 8 6v12" /><path d="M9 21v-7h6v7" /></>,
  livecapital: <><rect x="2" y="6" width="20" height="14" rx="2.5" /><path d="M2 10h20" /><circle cx="17" cy="15" r="1.4" fill="currentColor" stroke="none" /></>,
  import: <><path d="M12 3v13" /><path d="m7 11 5 5 5-5" /><path d="M4 21h16" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 0 1-4 0v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.64 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 0 1 0-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.64a1.7 1.7 0 0 0 1-1.55V3a2 2 0 0 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.36 9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 0 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" /></>,
  sun: <><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.4M12 19.1v2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M2.5 12h2.4M19.1 12h2.4M4.9 19.1l1.7-1.7M17.4 6.6l1.7-1.7" /></>,
  moon: <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" />,
  calendar: <><rect x="3" y="4.5" width="18" height="16" rx="2.5" /><path d="M3 9.5h18" /><path d="M8 2.5v4M16 2.5v4" /></>,
  news: <><rect x="3" y="5" width="14" height="15" rx="1.5" /><path d="M17 8h3a1 1 0 0 1 1 1v9.5a1.5 1.5 0 0 1-3 0V8Z" /><path d="M6.5 8.5h7M6.5 11.5h7M6.5 14.5h4" /></>,
  friends: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><circle cx="17" cy="9" r="2.6" /><path d="M17.5 14.2c2.4.2 4 2 4 5.3" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18Z" /></>,
};
const NavIcon = ({ name, size = 16, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    {NAV_ICON_PATHS[name]}
  </svg>
);
// Shared pill CTA for the "Contact Us" / "Follow on Instagram" links used in
// the header, auth screen, and Settings — real <a> tags styled as buttons.
const ContactCTA = ({ kind, style = {} }) => {
  const isMail = kind === "mail";
  const props = isMail
    ? { href: `mailto:${"itsdrticks@gmail.com"}`, label: "Contact Us" }
    : { href: `https://www.instagram.com/${PLUS_CONTACT_INSTAGRAM}/`, target: "_blank", rel: "noopener noreferrer", label: "Follow on Instagram" };
  return (
    <a {...props} style={{
      display: "inline-flex", alignItems: "center", gap: 7,
      background: isMail ? C.surfaceHigh : C.accent,
      color: isMail ? C.text : "#000",
      border: isMail ? `1px solid ${C.border}` : "none",
      borderRadius: 8, padding: "8px 14px", fontSize: 13, fontWeight: 700,
      textDecoration: "none", whiteSpace: "nowrap", cursor: "pointer",
      ...style,
    }}>
      {isMail ? <MailIcon /> : <InstagramIcon />}
      {props.label}
    </a>
  );
};

// ── PROMO ANNOUNCEMENT BANNER ─────────────────────────────────────────────
// Sits pinned at the very top of the app (above the header/sidebar) for as
// long as PROMO_ALL_FEATURES_FREE is true, so nobody misses that today's free
// access is temporary. Intentionally has no dismiss button — it's meant to
// stay put and keep reminding people, not disappear after one click.
function PlanAnnouncementBanner() {
  if (!PROMO_ALL_FEATURES_FREE) return null;
  return (
    <div style={{
      flexShrink: 0, width: "100%", position: "relative", zIndex: 600,
      background: C.accent,
      color: "#000", padding: "10px 16px",
      display: "flex", alignItems: "center", justifyContent: "center", gap: 10,
      flexWrap: "wrap", textAlign: "center", boxShadow: "0 2px 14px #0007",
    }}>
      <span style={{ fontSize: 15, flexShrink: 0 }}>✨</span>
      <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: 0.2 }}>
        Allah says: 
      </span>
      <span style={{ fontSize: 12.5, fontWeight: 500, opacity: 0.95 }}>
        "I am as My servant thinks of Me." (Hadith Qudsi).
      </span>
    </div>
  );
}

// Shown across every page while browsing the sample data loaded from the
// landing page's "Explore Demo Data" button — never shown to a real signed-in
// user, since it's gated on state.isDemo, which only ENTER_DEMO ever sets.
function DemoModeBanner({ dispatch }) {
  return (
    <div style={{
      flexShrink: 0, width: "100%", position: "relative", zIndex: 600,
      background: C.accent, color: "#000", padding: "10px 16px",
      display: "flex", alignItems: "center", justifyContent: "center", gap: 10,
      flexWrap: "wrap", textAlign: "center", boxShadow: "0 2px 14px #0007",
    }}>
      <span style={{ fontSize: 15, flexShrink: 0 }}>👀</span>
      <span style={{ fontSize: 13, fontWeight: 800 }}>You're exploring sample data.</span>
      <span
        onClick={() => dispatch({ type: "LOGOUT" })}
        style={{ fontSize: 13, fontWeight: 800, textDecoration: "underline", cursor: "pointer" }}
      >
        Sign in to track your own trades →
      </span>
    </div>
  );
}

// Full-page paywall shown in place of a locked page's content.
function UpgradeGate({ title, desc, dispatch }) {
  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", display: "flex", alignItems: "center", justifyContent: "center", padding: 28 }}>
      <div style={{ width: "100%", maxWidth: 460, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 18, padding: 36, textAlign: "center" }}>
        <div style={{ width: 56, height: 56, borderRadius: 16, background: C.purpleDim, color: C.purple, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, margin: "0 auto 18px" }}>🔒</div>
        <div style={{ marginBottom: 10 }}><PlusBadge /></div>
        <div style={{ fontWeight: 800, fontSize: 19, marginBottom: 8 }}>{title}</div>
        <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 24, lineHeight: 1.6 }}>{desc}</div>
        <Btn variant="gradient" onClick={() => dispatch({ type: "OPEN_MODAL", modal: "upgrade" })} style={{ width: "100%", justifyContent: "center" }}>✨ Upgrade to Journal Plus — from ${PRICE_YEARLY_PER_MONTH}/mo</Btn>
      </div>
    </div>
  );
}

// Small inline lock strip used for things like Settings sub-sections (Sessions,
// Emotions, Export/Import) rather than a whole-page gate.
function InlineUpgradeLock({ text, dispatch }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, background: C.purpleDim, border: `1px solid ${C.purple}44`, borderRadius: 10, padding: "12px 14px" }}>
      <span style={{ fontSize: 16 }}>🔒</span>
      <div style={{ flex: 1, fontSize: 12.5, color: C.textMuted, lineHeight: 1.5 }}>{text}</div>
      <Btn small variant="gradient" onClick={() => dispatch({ type: "OPEN_MODAL", modal: "upgrade" })} style={{ flexShrink: 0 }}>Upgrade</Btn>
    </div>
  );
}

// Pricing / upgrade modal — swap the "Activate" button for a real Stripe
// Checkout redirect + webhook-driven SET_PLAN once billing is wired up.
function WelcomeModal({ state, dispatch }) {
  const name = state.currentUser?.name || state.currentUser?.email || "Trader";
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && dispatch({ type: "CLOSE_MODAL" })}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, borderRadius: 18, padding: 32, width: "100%", maxWidth: 420, textAlign: "center" }}>
        <div style={{ fontSize: 40, marginBottom: 14, color: C.accent }}>✓</div>
        <h2 style={{ fontSize: 20, fontWeight: 800, lineHeight: 1.4, marginBottom: 10 }}>
          Welcome {name}, 8 Figures Trader.
        </h2>
        <div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.6, marginBottom: 24 }}>
          Another Day To Follow The Plan, Be Patient and Disciplined
        </div>
        <Btn variant="primary" style={{ width: "100%", justifyContent: "center" }} onClick={() => dispatch({ type: "CLOSE_MODAL" })}>Let's Get It</Btn>
      </div>
    </div>
  );
}

// Where people go to buy Journal Plus. Change the handle here.
const PLUS_CONTACT_INSTAGRAM = "dr.ticks";
function PlusContactBox({ email }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    try { navigator.clipboard.writeText(email).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {}); } catch {}
  };
  return (
    <div style={{ background: C.surfaceHigh, border: `1px solid ${C.purple}55`, borderRadius: 12, padding: 16 }}>
      <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 8 }}>How to get Journal Plus</div>
      <ol style={{ margin: "0 0 14px", paddingLeft: 18, fontSize: 12.5, color: C.textMuted, lineHeight: 1.7 }}>
        <li>Message <b style={{ color: C.text }}>@{PLUS_CONTACT_INSTAGRAM}</b> on Instagram and tell them which plan you want (monthly, yearly or lifetime).</li>
        <li>Pay as agreed in the chat.</li>
        <li>Send the <b style={{ color: C.text }}>email you signed up with</b>. It must match exactly, or Plus can't be turned on.</li>
        <li>Once it's on, log out and log back in to see Plus.</li>
      </ol>
      {email && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 9, padding: "8px 10px", marginBottom: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase" }}>Your account email</div>
            <div style={{ fontSize: 13, color: C.text, overflow: "hidden", textOverflow: "ellipsis" }}>{email}</div>
          </div>
          <Btn small variant="ghost" onClick={copy}>{copied ? "Copied ✓" : "Copy"}</Btn>
        </div>
      )}
      <a href={`https://www.instagram.com/${PLUS_CONTACT_INSTAGRAM}/`} target="_blank" rel="noopener noreferrer"
        style={{ display: "block", textAlign: "center", textDecoration: "none", background: C.accent, color: "#000", fontWeight: 800, fontSize: 14, padding: "12px 0", borderRadius: 10 }}>
        Message @{PLUS_CONTACT_INSTAGRAM} on Instagram
      </a>
    </div>
  );
}

function UpgradeModal({ state, dispatch }) {
  const plus = isPlus(state);
  const [billing, setBilling] = useState("yearly");
  const [showContact, setShowContact] = useState(false);

  const Check = ({ ok = true, color }) => (
    <span style={{ width: 22, height: 22, borderRadius: "50%", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", background: ok ? (color || C.accent) + "22" : C.surfaceHigh, color: ok ? (color || C.accent) : C.textDim, fontSize: 12, fontWeight: 800 }}>{ok ? "✓" : "–"}</span>
  );
  const Row = ({ text, ok = true, color }) => (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", fontSize: 13.5, color: ok ? C.text : C.textDim, textDecoration: ok ? "none" : "none" }}>
      <Check ok={ok} color={color} /><span>{text}</span>
    </div>
  );
  const Group = ({ title, children }) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 2, color: C.accent, textTransform: "uppercase", margin: "0 0 8px" }}>{title}</div>
      {children}
    </div>
  );

  const price = billing === "monthly"
    ? { big: `$${PRICE_MONTHLY}`, per: "/ month", sub: "Billed monthly — cancel anytime" }
    : billing === "yearly"
      ? { big: `$${PRICE_YEARLY_PER_MONTH}`, per: "/ month", sub: `Billed $${PRICE_YEARLY} / year` }
      : { big: `$${PRICE_LIFETIME}`, per: "one time", sub: "Pay once — yours forever" };
  const badge = billing === "yearly" ? `SAVE $${PRICE_YEARLY_SAVE}` : billing === "lifetime" ? "LIFETIME OFFER" : null;
  const ctaLabel = billing === "monthly" ? `Get Plus — $${PRICE_MONTHLY}/mo` : billing === "yearly" ? `Get Plus — $${PRICE_YEARLY}/yr` : `Get Lifetime — $${PRICE_LIFETIME}`;

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 300, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 16, overflowY: "auto" }} onClick={e => e.target === e.currentTarget && dispatch({ type: "CLOSE_MODAL" })}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, borderRadius: 20, padding: "24px 20px", width: "100%", maxWidth: 860, margin: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
          <div style={{ flex: 1 }}>
            <h2 style={{ fontSize: 21, fontWeight: 800 }}>Choose your plan</h2>
            <div style={{ fontSize: 12.5, color: C.textDim, marginTop: 2 }}>Compare Free and Plus side by side.</div>
          </div>
          <button onClick={() => dispatch({ type: "CLOSE_MODAL" })} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, width: 34, height: 34, color: C.textMuted, fontSize: 20, cursor: "pointer" }}>×</button>
        </div>

        {/* Billing switch */}
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 26 }}>
          <div style={{ display: "inline-flex", gap: 4, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, maxWidth: "100%" }}>
            {[["monthly", "Pay monthly"], ["yearly", "Pay yearly"], ["lifetime", "Lifetime"]].map(([k, l]) => (
              <button key={k} onClick={() => setBilling(k)} style={{ border: "none", cursor: "pointer", borderRadius: 999, padding: "9px 16px", fontSize: 13.5, fontWeight: 700, background: billing === k ? C.surfaceHigh : "transparent", color: billing === k ? C.text : C.textMuted, boxShadow: billing === k ? `0 0 0 1px ${C.borderLight}` : "none", whiteSpace: "nowrap" }}>{l}</button>
            ))}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18, alignItems: "stretch" }}>
          {/* FREE */}
          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 18, padding: 22, display: "flex", flexDirection: "column" }}>
            <div style={{ fontSize: 24, fontWeight: 900, color: C.textMuted, letterSpacing: 0.5 }}>FREE</div>
            <div style={{ fontSize: 12.5, color: C.textDim, margin: "6px 0 14px", lineHeight: 1.5 }}>Everything you need to start journaling your trades.</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span className="mono" style={{ fontSize: 40, fontWeight: 800 }}>$0</span>
              <span style={{ fontSize: 14, color: C.textDim }}>for now</span>
            </div>
            <div style={{ fontSize: 12, color: C.textDim, minHeight: 18, marginBottom: 14 }}>No card needed</div>
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", flex: 1 }}>
              <Group title="What's included">
                <Row text={`Up to ${FREE_LIMITS.maxTrades} trades`} />
                <Row text={`${FREE_LIMITS.maxAccounts} trading account`} />
                <Row text={`${FREE_LIMITS.maxSetups} Playbook setups`} />
                <Row text={`${FREE_LIMITS.maxScreenshots} screenshot per trade`} />
                <Row text="Dashboard & trade journal" />
                <Row text="Preparation & checklist" />
                <Row text="News & market hours" />
              </Group>
              <div style={{ height: 8 }} />
              <Group title="Not included">
                <Row ok={false} text="Advanced analytics" />
                <Row ok={false} text="Behavioral Edge Score" />
                <Row ok={false} text="Prop firm & live capital tracking" />
                <Row ok={false} text="Bulk import of trades" />
                <Row ok={false} text="My Notes & My Record" />
              </Group>
            </div>
            <div style={{ marginTop: 16, textAlign: "center", fontSize: 13, fontWeight: 700, padding: "13px 0", borderRadius: 12, border: `1px solid ${C.border}`, color: C.textMuted }}>
              {plus ? "Free plan" : "✓ Your current plan"}
            </div>
          </div>

          {/* PLUS */}
          <div style={{ background: `linear-gradient(160deg, ${C.blue}14, ${C.purple}1c)`, border: `1.5px solid ${C.purple}88`, borderRadius: 18, padding: 22, position: "relative", display: "flex", flexDirection: "column" }}>
            <div style={{ position: "absolute", top: -12, left: 22, background: `linear-gradient(90deg, ${C.blue}, ${C.purple})`, color: "#000", fontSize: 11, fontWeight: 800, padding: "4px 12px", borderRadius: 999 }}>Most Popular</div>
            {badge && <div style={{ position: "absolute", top: -14, right: 18, background: "#fff", color: C.purple, fontSize: 13, fontWeight: 900, padding: "6px 14px", borderRadius: 999, boxShadow: "0 4px 14px #0006" }}>{badge}</div>}
            <div style={{ fontSize: 24, fontWeight: 900, color: C.blue, letterSpacing: 0.5 }}>PLUS</div>
            <div style={{ fontSize: 12.5, color: C.textMuted, margin: "6px 0 14px", lineHeight: 1.5 }}>For serious traders who want to trade with a calm, disciplined edge.</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span className="mono" style={{ fontSize: 40, fontWeight: 800 }}>{price.big}</span>
              <span style={{ fontSize: 14, color: C.textMuted }}>{price.per}</span>
            </div>
            <div style={{ fontSize: 12, color: C.textDim, minHeight: 18, marginBottom: 14 }}>{price.sub}</div>
            <div style={{ background: "#00000055", border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", flex: 1 }}>
              <Group title="Trading tools">
                <Row text="Unlimited trades" />
                <Row text="Unlimited trading accounts" />
                <Row text="Unlimited Playbook setups" />
                <Row text="Prop firm management" />
                <Row text="Live capital tracker" />
                <Row text="Advanced analytics" />
                <Row text="Up to 6 screenshots + TradingView links" />
                <Row text="Bulk import of trades" />
              </Group>
              <div style={{ height: 8 }} />
              <Group title="Psychological edge">
                <Row color={C.purple} text="Behavioral Edge Score" />
                <Row color={C.purple} text="My Notes" />
                <Row color={C.purple} text="My Record" />
                <Row color={C.purple} text="Custom sessions & emotions" />
                <Row color={C.purple} text="All themes + custom watermark" />
              </Group>
            </div>
            {plus ? (
              <div style={{ marginTop: 16, textAlign: "center", fontSize: 14, fontWeight: 800, padding: "14px 0", borderRadius: 12, background: C.accentDim, border: `1px solid ${C.accent}55`, color: C.accent }}>
                ✓ You're on Plus{state.currentUser?.planUntil ? ` until ${new Date(state.currentUser.planUntil).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : state.currentUser?.plan === "plus" ? " — lifetime" : ""}
              </div>
            ) : (
              <button onClick={() => setShowContact(v => !v)} style={{ marginTop: 16, width: "100%", border: "none", cursor: "pointer", fontSize: 15, fontWeight: 800, color: "#000", padding: "15px 0", borderRadius: 12, background: `linear-gradient(90deg, ${C.blue}, ${C.purple}, ${C.yellow})`, boxShadow: `0 8px 24px ${C.purple}44` }}>
                {ctaLabel} →
              </button>
            )}
            {!plus && <div style={{ fontSize: 11.5, color: C.textDim, textAlign: "center", marginTop: 10 }}>Your journal and trade history always stay yours.</div>}
          </div>
        </div>

        {!plus && showContact && <div style={{ marginTop: 18 }}><PlusContactBox email={state.currentUser?.email} /></div>}
      </div>
    </div>
  );
}

function calcStats(trades) {
  if (!trades.length) return { netPnl: 0, winRate: 0, profitFactor: 0, avgWin: 0, avgLoss: 0, wins: 0, losses: 0, be: 0, totalWins: 0, totalLosses: 0, expectancy: 0, totalPips: 0 };
  // Net = gross P&L minus fees/commissions/charges logged on the trade — this is
  // what "Net P&L" should mean everywhere (dashboard, trades list, analytics).
  // Previously this summed raw trade.pnl (gross), which double-counted as both
  // "Gross" and "Net" and overstated results by the fee amount.
  const netOf = (t) => t.pnl - (parseFloat(t.fees) || 0);
  const wins = trades.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && netOf(t) > 0));
  const losses = trades.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && netOf(t) < 0));
  const be = trades.filter(t => t.outcome === "BE");
  const netPnl = trades.reduce((s, t) => s + netOf(t), 0);
  const totalWins = wins.reduce((s, t) => s + netOf(t), 0);
  const totalLosses = Math.abs(losses.reduce((s, t) => s + netOf(t), 0));
  const avgWin = wins.length ? totalWins / wins.length : 0;
  const avgLoss = losses.length ? totalLosses / losses.length : 0;
  const profitFactor = totalLosses > 0 ? totalWins / totalLosses : wins.length > 0 ? 99 : 0;
  const decidedTrades = wins.length + losses.length;
  const winRate = decidedTrades ? (wins.length / decidedTrades) * 100 : 0;
  const expectancy = avgWin * (winRate / 100) - avgLoss * (1 - winRate / 100);
  const totalPips = trades.reduce((s, t) => s + (t.pips || 0), 0);
  return { netPnl, winRate, profitFactor, avgWin, avgLoss, wins: wins.length, losses: losses.length, be: be.length, totalWins, totalLosses: -totalLosses, expectancy, totalPips };
}

// ─── LIVE CAPITAL HELPERS ─────────────────────────────────────────────────────
function calcLiveCapitalStats(state) {
  const lc = state.liveCapital || {};
  const txs = state.capitalTransactions || [];
  const linkedAccount = lc.linkedAccount || "all";
  const trades = (state.trades || []).filter(t => linkedAccount === "all" || t.account === linkedAccount);
  const completed = txs.filter(t => t.status !== "pending" && !t.isStartingBalance);
  const deposits = completed.filter(t => t.type === "Deposit").reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
  const withdrawals = completed.filter(t => t.type === "Withdrawal").reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
  const fees = completed.filter(t => t.type === "Fee").reduce((s, t) => s + (parseFloat(t.amount) || 0), 0);
  const netContributions = deposits - withdrawals - fees;
  const realizedTradingProfit = trades.reduce((s, t) => s + (t.pnl - (parseFloat(t.fees) || 0)), 0);
  const startingCapital = lc.startingCapital || 0;
  const currentLiveCapital = startingCapital + netContributions + realizedTradingProfit;
  const netAccountChange = currentLiveCapital - startingCapital;
  const netAccountChangePct = startingCapital ? (netAccountChange / startingCapital) * 100 : 0;
  const realizedPct = startingCapital ? (realizedTradingProfit / startingCapital) * 100 : 0;

  // Chronological equity curve for drawdown tracking
  const events = [
    { date: lc.startingDate || "2026-01-01", delta: startingCapital, organicDelta: 0, type: "Starting Balance", note: "Starting live capital balance", account: "Live Account", amount: startingCapital },
    ...completed.map(t => ({ date: t.date, delta: t.type === "Withdrawal" || t.type === "Fee" ? -(parseFloat(t.amount) || 0) : (parseFloat(t.amount) || 0), organicDelta: 0, type: t.type, note: t.note, account: t.account || "Live Account", amount: parseFloat(t.amount) || 0 })),
    ...trades.map(t => { const net = t.pnl - (parseFloat(t.fees) || 0); return { date: t.date.slice(0, 10), delta: net, organicDelta: net, type: "Trade", note: `${t.symbol} ${t.direction}`, account: "Trading", amount: net }; }),
  ].sort((a, b) => new Date(a.date) - new Date(b.date));
  let running = 0, organicRunning = startingCapital, peak = 0, maxDD = 0;
  const curvePoints = [];
  events.forEach(e => {
    running += e.delta; organicRunning += e.organicDelta; if (running > peak) peak = running;
    const dd = peak - running; if (dd > maxDD) maxDD = dd;
    curvePoints.push({ date: e.date, value: running, organicValue: organicRunning, type: e.type, note: e.note, account: e.account, amount: e.amount });
  });
  const currentDrawdownDollar = Math.max(0, peak - running);
  const currentDrawdownPct = peak ? (currentDrawdownDollar / peak) * 100 : 0;
  const maxDrawdownLimit = lc.maxDrawdownLimit || 0;
  const availableRiskBuffer = Math.max(0, maxDrawdownLimit - currentDrawdownDollar);

  const now = new Date();
  const todayKey = now.toISOString().slice(0, 10);
  const todayPnl = trades.filter(t => t.date.slice(0, 10) === todayKey).reduce((s, t) => s + (t.pnl - (parseFloat(t.fees) || 0)), 0);
  const dailyLossUsedPct = lc.dailyLossLimit ? Math.min(100, Math.max(0, (-todayPnl / lc.dailyLossLimit) * 100)) : 0;
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - now.getDay());
  const weekPnl = trades.filter(t => new Date(t.date) >= weekStart).reduce((s, t) => s + (t.pnl - (parseFloat(t.fees) || 0)), 0);
  const weeklyLossUsedPct = lc.weeklyLossLimit ? Math.min(100, Math.max(0, (-weekPnl / lc.weeklyLossLimit) * 100)) : 0;
  const recoveryRequiredPct = running > 0 && currentDrawdownDollar > 0 ? (currentDrawdownDollar / running) * 100 : 0;
  const ddRatio = maxDrawdownLimit ? maxDD / maxDrawdownLimit : 0;
  const capitalVolatility = ddRatio < 0.25 ? "Low" : ddRatio < 0.6 ? "Medium" : "High";

  const profitGoal = lc.profitGoal || 0;
  const profitTargetPct = profitGoal ? Math.min(100, Math.max(0, (currentLiveCapital / profitGoal) * 100)) : 0;
  const profitTargetRemaining = Math.max(0, profitGoal - currentLiveCapital);

  const organicTradingGrowth = realizedTradingProfit;
  const contributionAssistedGrowth = organicTradingGrowth + netContributions;

  const stats = calcStats(trades);
  const bestTrade = trades.length ? [...trades].sort((a, b) => b.pnl - a.pnl)[0] : null;
  const linkedTrades = [...trades].sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    startingCapital, currentLiveCapital, netAccountChange, netAccountChangePct, realizedTradingProfit, realizedPct,
    currentDrawdownDollar, currentDrawdownPct, maxDD, availableRiskBuffer, dailyLossUsedPct, weeklyLossUsedPct,
    recoveryRequiredPct, capitalVolatility, profitGoal, profitTargetPct, profitTargetRemaining, netContributions,
    organicTradingGrowth, contributionAssistedGrowth, deposits, withdrawals, fees, curvePoints, tradeStats: stats, bestTrade,
    linkedAccount, linkedTrades,
  };
}

function buildLiveCapitalMonthly(state) {
  const lc = state.liveCapital || {};
  const txs = (state.capitalTransactions || []).filter(t => t.status !== "pending" && !t.isStartingBalance);
  const linkedAccount = lc.linkedAccount || "all";
  const trades = (state.trades || []).filter(t => linkedAccount === "all" || t.account === linkedAccount);
  const monthMap = {};
  const ensure = k => (monthMap[k] = monthMap[k] || { tradingPnl: 0, contributions: 0, withdrawals: 0 });
  trades.forEach(t => { ensure(monthKey(t.date)).tradingPnl += (t.pnl - (parseFloat(t.fees) || 0)); });
  txs.forEach(t => {
    const bucket = ensure(monthKey(t.date));
    if (t.type === "Deposit") bucket.contributions += parseFloat(t.amount) || 0;
    else bucket.withdrawals += parseFloat(t.amount) || 0;
  });
  const startKey = monthKey(lc.startingDate || "2026-01-01");
  if (!monthMap[startKey]) monthMap[startKey] = { tradingPnl: 0, contributions: 0, withdrawals: 0 };
  const keys = Object.keys(monthMap).sort();
  let running = lc.startingCapital || 0;
  return keys.map(k => {
    const m = monthMap[k];
    const netGrowth = m.tradingPnl + m.contributions - m.withdrawals;
    running += netGrowth;
    return { key: k, label: monthLabel(k), tradingPnl: m.tradingPnl, contributions: m.contributions, withdrawals: m.withdrawals, netGrowth, endingBalance: running };
  });
}

// ─── STORAGE ─────────────────────────────────────────────────────────────────
const STORAGE_KEY = "dr_journal_v3";
function loadData() { try { const r = localStorage.getItem(STORAGE_KEY); return r ? JSON.parse(r) : null; } catch { return null; } }
function saveData(d) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(d)); } catch {} }

// ─── SHARE LINKS (stored server-side so the URL stays short) ────────────────
function shortId(len = 8) {
  const chars = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

async function createShareLink(trade) {
  const shareData = {
    id: trade.id, symbol: trade.symbol, direction: trade.direction, date: trade.date,
    entry: trade.entry, exit: trade.exit, size: trade.size, pnl: trade.pnl, pips: trade.pips,
    outcome: trade.outcome, setup: trade.setup, session: trade.session, mood: trade.mood, postEmotion: trade.postEmotion,
    notes: trade.notes, noteIdea: trade.noteIdea, noteEmotion: trade.noteEmotion, noteResult: trade.noteResult, screenshots: trade.screenshots,
  };
  const id = shortId();
  const { error } = await supabase.from("shared_trades").insert({ id, data: shareData });
  if (error) throw error;
  return `${window.location.origin}${window.location.pathname}#share=${id}`;
}

async function fetchSharedTrade(id) {
  const { data, error } = await supabase.from("shared_trades").select("data").eq("id", id).single();
  if (error) return null;
  return data.data;
}

// Month calendar share — stores per-day aggregates only (P&L, trade count,
// win %), not full trade records (no notes/screenshots), since the calendar
// view never needed that detail and it keeps the shared payload small and
// private-by-default.
async function createMonthShareLink(monthPayload) {
  const id = shortId();
  const { error } = await supabase.from("shared_months").insert({ id, data: monthPayload });
  if (error) throw error;
  return `${window.location.origin}${window.location.pathname}#sharemonth=${id}`;
}
async function fetchSharedMonth(id) {
  const { data, error } = await supabase.from("shared_months").select("data").eq("id", id).single();
  if (error) return null;
  return data.data;
}

// Public profiles — keyed by lowercase handle. Only kept in sync with
// Supabase while the person has both a handle set AND Public Profile turned
// on (see the effect in App() and buildPublicProfilePayload below); the row
// is deleted the moment either condition stops being true, so nothing
// lingers publicly after someone goes private.
async function upsertPublicProfile(handle, data) {
  const { error } = await supabase.from("public_profiles").upsert({ handle: handle.toLowerCase(), data, updated_at: new Date().toISOString() });
  if (error) throw error;
}
async function deletePublicProfile(handle) {
  if (!handle) return;
  await supabase.from("public_profiles").delete().eq("handle", handle.toLowerCase());
}
async function fetchPublicProfile(handle) {
  const { data, error } = await supabase.from("public_profiles").select("data").eq("handle", handle.toLowerCase()).single();
  if (error) return null;
  return data.data;
}
// Prefix search on handle, e.g. "sao" -> "saood123". Also matches display
// name as a secondary signal so a search for "Alex" can still surface
// someone whose handle doesn't contain "alex".
async function searchPublicProfiles(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const { data, error } = await supabase.from("public_profiles").select("handle, data").or(`handle.ilike.${q}%,data->>name.ilike.%${q}%`).limit(20);
  if (error) return [];
  return data.map(r => ({ handle: r.handle, ...r.data }));
}

function genDemoData() {
  const symbols = ["MGC", "ES", "GC", "CL", "MMGC", "MES"];
  const setups = ["Celery", "Breakout", "Onion", "Fade", "Inverted Celery"];
  const sessions = ["Asian", "London", "New York"];
  const moods = ["Focus", "Fear", "Greed", "Anger"];
  const outcomes = ["Win", "Win", "Win", "Loss", "Loss", "BE"];
  const timeframes = ["15 min", "30 min", "1 hr"];
  const trendBiases = ["With Trend", "Counter"];
  const risks = ["Low Risk", "Normal Risk", "High Risk"];
  const exitBehaviors = ["Planned", "Early", "Late"];
  const postTradeStates = ["Detached", "Neutral", "Attached"];
  const now = new Date();
  return Array.from({ length: 40 }, (_, i) => {
    const d = new Date(now); d.setDate(d.getDate() - Math.floor(Math.random() * 50));
    const outcome = outcomes[Math.floor(Math.random() * outcomes.length)];
    const pnl = outcome === "Win" ? +(Math.random() * 280 + 15).toFixed(2) : outcome === "Loss" ? -(Math.random() * 180 + 10).toFixed(2) : 0;
    const pips = outcome === "Win" ? +(Math.random() * 30 + 2).toFixed(1) : outcome === "Loss" ? -(Math.random() * 20 + 1).toFixed(1) : 0;
    const openH = 9 + Math.floor(Math.random() * 6), openM = Math.floor(Math.random() * 60);
    const durMin = 5 + Math.floor(Math.random() * 55);
    const openDate = new Date(2000, 0, 1, openH, openM), closeDate = new Date(openDate.getTime() + durMin * 60000);
    const pad = n => String(n).padStart(2, "0");
    return {
      id: `t${i}`, date: d.toISOString(),
      symbol: symbols[Math.floor(Math.random() * symbols.length)],
      direction: Math.random() > 0.5 ? "Long" : "Short",
      entry: +(Math.random() * 100 + 4000).toFixed(2), exit: +(Math.random() * 100 + 4000).toFixed(2),
      size: Math.floor(Math.random() * 3) + 1, pnl, pips, outcome,
      setup: setups[Math.floor(Math.random() * setups.length)],
      session: sessions[Math.floor(Math.random() * sessions.length)],
      mood: moods[Math.floor(Math.random() * moods.length)],
      timeframe: timeframes[Math.floor(Math.random() * timeframes.length)],
      trendBias: trendBiases[Math.floor(Math.random() * trendBiases.length)],
      risk: risks[Math.floor(Math.random() * risks.length)],
      openTime: `${pad(openDate.getHours())}:${pad(openDate.getMinutes())}`,
      closeTime: `${pad(closeDate.getHours())}:${pad(closeDate.getMinutes())}`,
      fees: +(Math.random() * 6).toFixed(2),
      exitBehavior: exitBehaviors[Math.floor(Math.random() * exitBehaviors.length)],
      postTradeState: postTradeStates[Math.floor(Math.random() * postTradeStates.length)],
      notes: outcome === "Win" ? "Followed the plan, patience paid off." : outcome === "Loss" ? "Jumped in early, need confirmation." : "Got stopped at entry, no loss no gain.",
      screenshots: [], account: "acc1", tags: [],
    };
  }).sort((a, b) => new Date(b.date) - new Date(a.date));
}

function defaultState() {
  return {
    users: [{ id: "u1", email: "demo@dr_journal.io", password: "demo123", name: "Ace Trader" }],
    currentUser: null, modal: null, activeAccount: "all",
    trades: [],
    accounts: [
      { id: "acc1", name: "DR. JOURNAL", type: "Funded", color: C.accent },
    ],
    strategies: [
      { id: "s1", name: "Celery", color: C.accent, description: "Breakout with an additional confirmation candlestick", rules: ["Confirm bias on higher TF", "Wait for confirmation candle", "Enter on retest"] },
      { id: "s2", name: "Breakout", color: C.blue, description: "Price moves past a support or resistance level. This typically happens after the price breaks the established structure of a range market, signaling the start of a new trend", rules: ["Identify the range", "Wait for a clean break", "Enter on retest or momentum"] },
      { id: "s3", name: "Onion", color: C.yellow, description: "Buy or sell at pullback level", rules: ["Identify the trend", "Wait for pullback to key level", "Enter with confirmation"] },
      { id: "s4", name: "Fade", color: C.red, description: "Buy or sell at pullback level", rules: ["Identify overextension", "Wait for reversal signal", "Enter against the move"] },
      { id: "s5", name: "Inverted Celery", color: "#9b6bff", description: "Buy or sell at pullback level", rules: ["Confirm bias on higher TF", "Wait for confirmation candle", "Enter on retest"] },
    ],
    sessions: ["Asian", "London", "New York"],
    emotions: ["Focus", "Fear", "Greed", "Anger"],
    referenceListsSchemaVersion: REFERENCE_LISTS_SCHEMA_VERSION,
    accountsSchemaVersion: ACCOUNTS_SCHEMA_VERSION,
    timeframes: ["1 min", "5 min", "15 min", "30 min", "1 hr", "4 hr"],
    riskLevels: ["Low Risk", "Normal Risk", "High Risk"],
    trendBiases: ["With Trend", "Counter"],
    weeklyNotes: {}, expenses: [], journalNotes: {}, checklistEntries: {},
    propFirms: [
      { id: "pf1", name: "Top One Futures", accountSize: 50000, status: "Live", evaluation: 99, fundedFee: 499, subscription: 19, platform: 9, other: 15, dateJoined: "2025-09-01" },
      { id: "pf2", name: "Top Step Futures", accountSize: 100000, status: "Breached", evaluation: 129, fundedFee: 699, subscription: 29, platform: 19, other: 35, dateJoined: "2025-12-15" },
      { id: "pf3", name: "Apex Futures", accountSize: 50000, status: "Live", evaluation: 109, fundedFee: 449, subscription: 14, platform: 15, other: 0, dateJoined: "2025-10-05" },
      { id: "pf4", name: "Prop Firm Capital", accountSize: 150000, status: "Live", evaluation: 119, fundedFee: 599, subscription: 24, platform: 12, other: 50, dateJoined: "2025-11-01" },
      { id: "pf5", name: "Trading Elite", accountSize: 25000, status: "Breached", evaluation: 89, fundedFee: 399, subscription: 9, platform: 9, other: 20, dateJoined: "2025-09-01" },
    ],
    // Evaluation/funded-account rules the trader is tracking for a given
    // trading account: { id, accountId, label, firmPreset, phases,
    // currentPhase, profitTarget, drawdownType, maxDrawdown, consistencyPct,
    // dailyLossLimit, minTradingDays }. Buffer/consistency/trading-day
    // progress is derived live from that account's logged trades — see
    // computePropRuleMetrics().
    propRules: [],
    payouts: [
      { id: "fp1", firmId: "pf1", gross: 1350, splitPct: 80, date: "2025-10-27", certificateUrl: "", notes: "First funded payout!" },
      { id: "fp2", firmId: "pf1", gross: 2100, splitPct: 80, date: "2025-12-15", certificateUrl: "", notes: "Second month payout" },
      { id: "fp3", firmId: "pf3", gross: 875, splitPct: 75, date: "2025-11-20", certificateUrl: "", notes: "First payout from Apex" },
      { id: "fp4", firmId: "pf3", gross: 1500, splitPct: 75, date: "2026-01-10", certificateUrl: "", notes: "Strong January performance" },
      { id: "fp5", firmId: "pf4", gross: 950, splitPct: 65, date: "2025-12-01", certificateUrl: "", notes: "December payout" },
      { id: "fp6", firmId: "pf1", gross: 1800, splitPct: 80, date: "2026-01-28", certificateUrl: "", notes: "January payout - best month yet" },
    ],
    // Pre-session ritual: a short Arrive / Breathe / Your Lean / Commit flow
    // shown once per main session (Asian / London / New York) per day,
    // before the person can reach the rest of the journal.
    ritual: { enabled: true },
    ritualLog: {}, // { "2026-08-06_London": { intention, skipped, completedAt } }
    plan: "free", // "free" (Journal Basic) | "plus" (Journal Plus)
    theme: { name: "Neon", mode: "night" },
    customTheme: null, // { bg, surface, accent, text } — set once the person picks colors for the Custom theme
    userHandle: "", // e.g. "saood123", shown with an @ prefix
    profileAvatar: null, // data URL of an uploaded profile picture, or null for the initial-letter fallback
    profilePublic: false, // when true (and a handle is set), a safe snapshot syncs to the public_profiles table so others can find/view it
    themeSchemaVersion: THEME_SCHEMA_VERSION,
    uiTransparency: 40,
    popupTransparency: 10,
    watermark: { mode: "logo", dataUrl: null, opacity: 20 }, // mode: "spade" | "logo" | "custom"
    privacy: { enabled: false, blurOnBlur: true, disableRightClick: true, disableCopy: true, watermarkOverlay: true, blockPrint: true },
    liveCapital: {
      startingCapital: 25000,
      startingDate: "2026-01-01",
      profitGoal: 100000,
      linkedAccount: "all",
      contribution: { amount: 300, frequency: "Monthly", day: 14, startDate: "2026-02-14", autoAdd: true },
      withdrawal: { amount: 100, frequency: "Monthly", day: 15, startDate: "2026-04-15", autoAdd: true },
      dailyLossLimit: 750, weeklyLossLimit: 1800, maxDrawdownLimit: 2500, softWarningThreshold: 80,
      growthStyle: "Balanced", accountPurpose: "Growth Account",
    },
    capitalTransactions: [
      { id: "ct1", date: "2026-01-01", type: "Deposit", amount: 25000, account: "Live Account", note: "Starting live capital balance", status: "completed", isStartingBalance: true },
      { id: "ct2", date: "2026-02-14", type: "Deposit", amount: 300, account: "Live Account", note: "Scheduled contribution managed by Capital Rules & Targets", status: "completed" },
      { id: "ct3", date: "2026-03-14", type: "Deposit", amount: 300, account: "Live Account", note: "Scheduled contribution managed by Capital Rules & Targets", status: "completed" },
      { id: "ct4", date: "2026-04-15", type: "Withdrawal", amount: 100, account: "Live Account", note: "Scheduled withdrawal managed by Capital Rules & Targets", status: "completed" },
      { id: "ct5", date: "2026-05-01", type: "Fee", amount: 49, account: "Live Account", note: "Platform fee", status: "completed" },
      { id: "ct6", date: "2026-07-14", type: "Deposit", amount: 300, account: "Live Account", note: "Scheduled (Pending) Deposit: Managed by Capital Rules & Targets", status: "pending" },
      { id: "ct7", date: "2026-07-15", type: "Withdrawal", amount: 100, account: "Live Account", note: "Scheduled (Pending) Withdrawal: Managed by Capital Rules & Targets", status: "pending" },
    ],
  };
}
// True zero-state for brand-new signups — no demo trades, prop firms,
// payouts, capital transactions, or live capital plan. The user builds
// everything themselves from here.
// Full sample environment for a logged-out visitor exploring from the
// landing page — reuses defaultState()'s existing seed accounts/strategies/
// prop firms/live capital plus genDemoData()'s sample trades. currentUser
// deliberately has no id (see ENTER_DEMO in the reducer for why).
function buildDemoState() {
  return {
    ...defaultState(),
    trades: genDemoData(),
    currentUser: { name: "Alex Demo", email: "demo@dr_journal.io" },
    isDemo: true,
    plan: "plus", // demo always shows the full feature set, independent of PROMO_ALL_FEATURES_FREE
  };
}

function blankState() {
  const base = defaultState();
  const today = new Date().toISOString().slice(0, 10);
  return {
    ...base,
    accounts: [],
    trades: [],
    propFirms: [],
    propRules: [],
    payouts: [],
    strategies: [],
    capitalTransactions: [],
    weeklyNotes: {},
    expenses: [],
    journalNotes: {},
    checklistEntries: {},
    liveCapital: {
      startingCapital: 0,
      startingDate: today,
      profitGoal: 0,
      linkedAccount: "all",
      contribution: { amount: 0, frequency: "Monthly", day: 1, startDate: today, autoAdd: false },
      withdrawal: { amount: 0, frequency: "Monthly", day: 1, startDate: today, autoAdd: false },
      dailyLossLimit: 0, weeklyLossLimit: 0, maxDrawdownLimit: 0, softWarningThreshold: 80,
      growthStyle: "Balanced", accountPurpose: "Growth Account",
    },
  };
}
// Bump this whenever the *default* visual theme changes, so returning users
// (who have a saved theme/transparency in localStorage) get migrated onto
// the new look automatically instead of staying stuck on an older default.
// Their trades, accounts, notes, etc. are untouched — only appearance resets.
const THEME_SCHEMA_VERSION = 4;

// Bump this whenever the *default* sessions/emotions lists (or the seeded
// demo trades) change, so returning users on an older reference-list
// version get migrated onto the new curated lists automatically. A user's
// actually-logged trades are never touched — only a pristine, untouched
// demo dataset (recognized by its short sequential ids, e.g. "t0", "t1" —
// real trades get a timestamp id like "t1751462400123") gets refreshed.
// v4: expanded the default sessions list from 3 (Asian/London/New York) to
// the full 9-band breakdown already used by the header's live session clock.
const REFERENCE_LISTS_SCHEMA_VERSION = 5;

// Bump this whenever the *default* accounts list changes, so returning users
// still sitting on the old two-account "Pipstone 100K Funded / Pipstone BOGO"
// demo default get migrated onto the single "DR. JOURNAL" account automatically.
// Any trades logged against the old second account ("acc2") are remapped
// onto "acc1" so nothing gets silently hidden or deleted.
const ACCOUNTS_SCHEMA_VERSION = 2;

function initState() {
  const s = loadData();
  const defaults = defaultState();
  if (s) {
    const needsThemeMigration = s.themeSchemaVersion !== THEME_SCHEMA_VERSION;
    const needsListMigration = s.referenceListsSchemaVersion !== REFERENCE_LISTS_SCHEMA_VERSION;
    const needsAccountMigration = s.accountsSchemaVersion !== ACCOUNTS_SCHEMA_VERSION;
    const tradesArePristineDemo = (s.trades || []).length > 0 && s.trades.every(t => /^t\d{1,3}$/.test(t.id));
    let migratedTrades = needsListMigration && tradesArePristineDemo ? defaults.trades : s.trades;
    if (needsAccountMigration) {
      // Old default had a second account ("acc2" — "Pipstone BOGO"); fold any
      // trades logged against it into the single remaining default account.
      migratedTrades = (migratedTrades || []).map(t => t.account === "acc2" ? { ...t, account: "acc1" } : t);
    }
    return {
      ...defaults, ...s,
      theme: needsThemeMigration ? defaults.theme : { ...defaults.theme, ...s.theme },
      uiTransparency: needsThemeMigration ? defaults.uiTransparency : (s.uiTransparency ?? defaults.uiTransparency),
      popupTransparency: needsThemeMigration ? defaults.popupTransparency : (s.popupTransparency ?? defaults.popupTransparency),
      themeSchemaVersion: THEME_SCHEMA_VERSION,
      sessions: needsListMigration ? defaults.sessions : (s.sessions && s.sessions.length ? s.sessions : defaults.sessions),
      emotions: needsListMigration ? defaults.emotions : (s.emotions && s.emotions.length ? s.emotions : defaults.emotions),
      trades: migratedTrades,
      referenceListsSchemaVersion: REFERENCE_LISTS_SCHEMA_VERSION,
      accounts: needsAccountMigration ? defaults.accounts : (s.accounts && s.accounts.length ? s.accounts : defaults.accounts),
      accountsSchemaVersion: ACCOUNTS_SCHEMA_VERSION,
      watermark: { ...defaults.watermark, ...s.watermark, mode: s.watermark?.mode || (s.watermark?.dataUrl ? "custom" : "spade") },
      privacy: { ...defaults.privacy, ...s.privacy },
      propFirms: s.propFirms && s.propFirms.length ? s.propFirms : defaults.propFirms,
      liveCapital: { ...defaults.liveCapital, ...s.liveCapital, contribution: { ...defaults.liveCapital.contribution, ...s.liveCapital?.contribution }, withdrawal: { ...defaults.liveCapital.withdrawal, ...s.liveCapital?.withdrawal } },
      capitalTransactions: s.capitalTransactions && s.capitalTransactions.length ? s.capitalTransactions : defaults.capitalTransactions,
    };
  }
  return defaults;
}

function reducer(state, action) {
  let next = state;
  switch (action.type) {
    case "LOGIN": next = { ...state, currentUser: action.user, modal: "welcome" }; break;
    case "LOGOUT": next = { ...state, currentUser: null }; break;
    case "SET_USER_NAME": next = { ...state, currentUser: { ...state.currentUser, name: action.name } }; break;
    case "SET_USER_HANDLE": next = { ...state, userHandle: action.handle }; break;
    case "SET_PROFILE_AVATAR": next = { ...state, profileAvatar: action.dataUrl }; break;
    case "SET_PROFILE_PUBLIC": next = { ...state, profilePublic: action.value }; break;
    // Wipes every trade, account, note, strategy, prop firm, payout, and
    // capital transaction — resets to the same zero-state a brand-new
    // signup gets (see blankState()) — but keeps the person logged in on
    // their same user record rather than sending them back to auth.
    case "CLEAR_ALL_DATA": next = { ...blankState(), currentUser: state.currentUser, modal: null }; break;
    case "REGISTER": next = { ...blankState(), users: [...state.users, action.user], currentUser: action.user, modal: "welcome" }; break;
    // Loads a fully seeded demo environment (sample trades, accounts, prop
    // firms, playbook, live capital) for a logged-out visitor exploring from
    // the landing page. Deliberately sets currentUser to a user with NO id —
    // every cloud-sync effect in App() is gated on state.currentUser?.id, so
    // an id-less demo user makes them all no-op automatically: nothing here
    // is ever fetched from or written to Supabase.
    case "ENTER_DEMO": next = { ...action.data }; break;
    case "SET_ACTIVE_ACCOUNT": next = { ...state, activeAccount: action.id }; break;
    case "ADD_TRADE": next = { ...state, trades: [action.trade, ...state.trades] }; break;
    case "DELETE_TRADE": next = { ...state, trades: state.trades.filter(t => t.id !== action.id) }; break;
    case "UPDATE_TRADE": next = { ...state, trades: state.trades.map(t => t.id === action.id ? { ...t, ...action.data } : t) }; break;
    case "COPY_TRADE": next = { ...state, trades: [{ ...action.trade, id: `t${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, account: action.accountId }, ...state.trades] }; break;
    case "ADD_ACCOUNT": next = { ...state, accounts: [...state.accounts, action.account] }; break;
    case "UPDATE_ACCOUNT": next = { ...state, accounts: state.accounts.map(a => a.id === action.id ? { ...a, ...action.data } : a) }; break;
    case "DELETE_ACCOUNT": next = { ...state, accounts: state.accounts.filter(a => a.id !== action.id), trades: state.trades.filter(t => t.account !== action.id), propRules: (state.propRules || []).filter(r => r.accountId !== action.id) }; break;
    case "ADD_STRATEGY": next = { ...state, strategies: [...state.strategies, action.strategy] }; break;
    case "DELETE_STRATEGY": next = { ...state, strategies: state.strategies.filter(s => s.id !== action.id) }; break;
    case "UPDATE_STRATEGY": {
      const oldStrategy = state.strategies.find(x => x.id === action.id);
      const renamed = oldStrategy && action.data.name && action.data.name !== oldStrategy.name;
      next = {
        ...state,
        strategies: state.strategies.map(x => x.id === action.id ? { ...x, ...action.data } : x),
        trades: renamed ? state.trades.map(t => t.setup === oldStrategy.name ? { ...t, setup: action.data.name } : t) : state.trades,
      };
      break;
    }
    case "ADD_SESSION": next = { ...state, sessions: [...state.sessions, action.name] }; break;
    case "DELETE_SESSION": next = { ...state, sessions: state.sessions.filter(s => s !== action.name) }; break;
    case "ADD_EMOTION": next = { ...state, emotions: [...state.emotions, action.name] }; break;
    case "DELETE_EMOTION": next = { ...state, emotions: state.emotions.filter(e => e !== action.name) }; break;
    case "SET_WEEKLY_NOTE": next = { ...state, weeklyNotes: { ...state.weeklyNotes, [action.key]: action.note } }; break;
    case "SET_JOURNAL_FIELD": next = { ...state, journalNotes: { ...state.journalNotes, [action.date]: { ...(state.journalNotes?.[action.date] || {}), [action.field]: action.value } } }; break;
    case "DELETE_JOURNAL_FIELD": { const day = { ...(state.journalNotes?.[action.date] || {}) }; delete day[action.field]; next = { ...state, journalNotes: { ...state.journalNotes, [action.date]: day } }; break; }
    case "DELETE_JOURNAL_DAY": { const jn = { ...state.journalNotes }; delete jn[action.date]; next = { ...state, journalNotes: jn }; break; }
    case "ADD_CHECKLIST_ENTRY": next = { ...state, checklistEntries: { ...state.checklistEntries, [action.date]: [...(Array.isArray(state.checklistEntries?.[action.date]) ? state.checklistEntries[action.date] : []), action.entry] } }; break;
    case "UPDATE_CHECKLIST_ENTRY": { const dayArr = Array.isArray(state.checklistEntries?.[action.date]) ? state.checklistEntries[action.date] : []; next = { ...state, checklistEntries: { ...state.checklistEntries, [action.date]: dayArr.map(e => e.id === action.id ? { ...e, ...action.data } : e) } }; break; }
    case "DELETE_CHECKLIST_ENTRY": { const dayArr = Array.isArray(state.checklistEntries?.[action.date]) ? state.checklistEntries[action.date] : []; next = { ...state, checklistEntries: { ...state.checklistEntries, [action.date]: dayArr.filter(e => e.id !== action.id) } }; break; }
    case "DELETE_CHECKLIST_DAY": { const ce = { ...state.checklistEntries }; delete ce[action.date]; next = { ...state, checklistEntries: ce }; break; }
    case "ADD_PAYOUT": next = { ...state, payouts: [...state.payouts, action.payout] }; break;
    case "UPDATE_PAYOUT": next = { ...state, payouts: state.payouts.map(p => p.id === action.id ? { ...p, ...action.data } : p) }; break;
    case "ADD_EXPENSE": next = { ...state, expenses: [...state.expenses, action.expense] }; break;
    case "DELETE_PAYOUT": next = { ...state, payouts: state.payouts.filter(p => p.id !== action.id) }; break;
    case "DELETE_EXPENSE": next = { ...state, expenses: state.expenses.filter(e => e.id !== action.id) }; break;
    case "ADD_PROP_FIRM": next = { ...state, propFirms: [...(state.propFirms || []), action.firm] }; break;
    case "UPDATE_PROP_FIRM": next = { ...state, propFirms: (state.propFirms || []).map(f => f.id === action.id ? { ...f, ...action.data } : f) }; break;
    case "DELETE_PROP_FIRM": next = { ...state, propFirms: (state.propFirms || []).filter(f => f.id !== action.id), payouts: state.payouts.filter(p => p.firmId !== action.id) }; break;
    case "ADD_PROP_RULE": next = { ...state, propRules: [...(state.propRules || []), action.rule] }; break;
    case "UPDATE_PROP_RULE": next = { ...state, propRules: (state.propRules || []).map(r => r.id === action.id ? { ...r, ...action.data } : r) }; break;
    case "DELETE_PROP_RULE": next = { ...state, propRules: (state.propRules || []).filter(r => r.id !== action.id) }; break;
    case "OPEN_MODAL": next = { ...state, modal: action.modal }; break;
    case "CLOSE_MODAL": next = { ...state, modal: null }; break;
    case "IMPORT_DATA": next = { ...action.data, currentUser: state.currentUser, modal: null }; break;
    case "SET_THEME": next = { ...state, theme: { ...state.theme, ...action.theme } }; break;
    case "SET_CUSTOM_THEME": next = { ...state, customTheme: { ...DEFAULT_CUSTOM_THEME, ...state.customTheme, ...action.colors } }; break;
    case "SET_TRANSPARENCY": next = { ...state, uiTransparency: action.value }; break;
    case "SET_POPUP_TRANSPARENCY": next = { ...state, popupTransparency: action.value }; break;
    case "SET_RITUAL_ENABLED": next = { ...state, ritual: { ...state.ritual, enabled: action.enabled } }; break;
    case "COMPLETE_RITUAL": next = { ...state, ritualLog: { ...state.ritualLog, [action.key]: { intention: action.intention || "", skipped: !!action.skipped, completedAt: new Date().toISOString() } } }; break;
    case "SET_PLAN": next = { ...state, plan: action.plan, modal: null }; break;
    case "SET_WATERMARK": next = { ...state, watermark: { ...state.watermark, ...action.watermark } }; break;
    case "SET_PRIVACY": next = { ...state, privacy: { ...state.privacy, ...action.data } }; break;
    case "SET_LIVE_CAPITAL": next = { ...state, liveCapital: { ...state.liveCapital, ...action.data } }; break;
    case "ADD_CAPITAL_TX": next = { ...state, capitalTransactions: [action.tx, ...(state.capitalTransactions || [])] }; break;
    case "UPDATE_CAPITAL_TX": next = { ...state, capitalTransactions: (state.capitalTransactions || []).map(t => t.id === action.id ? { ...t, ...action.data } : t) }; break;
    case "DELETE_CAPITAL_TX": next = { ...state, capitalTransactions: (state.capitalTransactions || []).filter(t => t.id !== action.id) }; break;
    default: return state;
  }
  return next;
}

// ─── PRIMITIVE UI ─────────────────────────────────────────────────────────────
const Btn = ({ children, onClick, variant = "primary", small, style = {}, disabled }) => {
  const base = { display: "inline-flex", alignItems: "center", gap: 6, padding: small ? "7px 16px" : "11px 24px", borderRadius: 999, fontSize: small ? 12 : 14, fontWeight: 700, letterSpacing: 0.1, border: "none", transition: "all 0.15s", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.5 : 1 };
  if (variant === "tealOutline") {
    // Real :hover (glow + border brighten) needs an actual CSS class — inline
    // style always wins over a stylesheet's :hover, so border/background/color
    // for this variant live entirely in .btn-teal-outline (see buildGlobalCSS).
    return <button onClick={disabled ? null : onClick} disabled={disabled} className="btn-teal-outline" style={{ display: base.display, alignItems: base.alignItems, gap: base.gap, padding: base.padding, borderRadius: base.borderRadius, fontSize: base.fontSize, fontWeight: base.fontWeight, letterSpacing: base.letterSpacing, cursor: base.cursor, opacity: base.opacity, transition: base.transition, fontFamily: "inherit", ...style }}>{children}</button>;
  }
  const variants = {
    primary: { background: C.accent, color: "#000", boxShadow: `0 2px 14px ${C.accent}33` },
    gradient: { background: `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)`, color: "#000", boxShadow: `0 2px 14px ${C.accent}33` },
    gradient2: { background: `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)`, color: "#000", boxShadow: `0 2px 14px ${C.accent}33` },
    ghost: { background: "transparent", color: C.textMuted, border: `1px solid ${C.border}` },
    danger: { background: C.redDim, color: C.red, border: `1px solid ${C.red}40` },
    success: { background: C.accentDim, color: C.accent, border: `1px solid ${C.accent}40` },
    warn: { background: C.yellowDim, color: C.yellow, border: `1px solid ${C.yellow}40` },
    accent2: { background: C.accent2, color: "#000" },
  };
  return <button onClick={disabled ? null : onClick} style={{ ...base, ...variants[variant], ...style }}>{children}</button>;
};

const Inp = ({ label, value, onChange, type = "text", placeholder, style = {}, full }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 6, ...(full ? { gridColumn: "1/-1" } : {}) }}>
    {label && <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>{label}</label>}
    <input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
      style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none", ...style }}
      onFocus={e => e.target.style.borderColor = C.accent} onBlur={e => e.target.style.borderColor = C.border} />
  </div>
);

const Sel = ({ label, value, onChange, options, style = {} }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
    {label && <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>{label}</label>}
    <select value={value} onChange={e => onChange(e.target.value)} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none", cursor: "pointer", ...style }}>
      {options.map(o => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
    </select>
  </div>
);

const Card = ({ children, style = {}, onClick }) => (
  <div onClick={onClick} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 20, padding: 22, transition: "border-color 0.15s, box-shadow 0.15s", cursor: onClick ? "pointer" : "default", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", ...style }}
    onMouseEnter={onClick ? e => { e.currentTarget.style.borderColor = C.accent + "66"; e.currentTarget.style.boxShadow = `0 0 0 1px ${C.accent}22`; } : null}
    onMouseLeave={onClick ? e => { e.currentTarget.style.borderColor = C.border; e.currentTarget.style.boxShadow = "none"; } : null}>
    {children}
  </div>
);

const Badge = ({ children, color = C.accent }) => (
  <span style={{ background: color + "22", color, border: `1px solid ${color}44`, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", display: "inline-block", verticalAlign: "middle", boxSizing: "border-box" }}>{children}</span>
);

// Full-screen loading state — three bouncing spades (the app's own suit
// symbol) instead of a plain spinner, used for auth/cloud-sync/shared-link
// loading gates.
function SpadeLoader({ label = "Loading…" }) {
  return (
    <div style={{ minHeight: "100vh", background: C.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, color: C.textMuted, fontSize: 14 }}>
      <div style={{ display: "flex", gap: 10 }}>
        {[0, 1, 2].map(i => (
          <span key={i} style={{ fontSize: 30, color: C.accent, display: "inline-block", animation: "spadeBounce 1.2s ease-in-out infinite", animationDelay: `${i * 0.15}s` }}>✓</span>
        ))}
      </div>
      <div>{label}</div>
    </div>
  );
}

const StatCard = ({ label, value, sub, color, style, icon, iconColor, tone = "neutral", info }) => {
  const toneColor = tone === "positive" ? C.accent : tone === "negative" ? C.red : null;
  return (
    <div style={{
      background: toneColor ? toneColor + "0c" : C.surface,
      border: `1px solid ${toneColor ? toneColor + "40" : C.border}`,
      borderRadius: 20, padding: "18px 20px", transition: "border-color 0.15s", minWidth: 0,
      ...style,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, minWidth: 0 }}>
        {icon && <span style={{ fontSize: 14, color: iconColor || toneColor || C.textMuted, display: "flex", alignItems: "center", flexShrink: 0 }}>{icon}</span>}
        <span style={{ fontSize: 13.5, color: C.textMuted, fontWeight: 500, flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
      </div>
      <div className="mono" style={{ fontSize: 26, fontWeight: 800, color: color || C.text, letterSpacing: -0.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: C.textMuted, marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sub}</div>}
    </div>
  );
};

// ─── BEHAVIORAL GLOW CARD (Behavioral Edge / Stability / Exit Discipline / Dominant Emotion) ──
const GLOW_ICONS = {
  badge: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  ),
  pulse: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
    </svg>
  ),
  target: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5.5" /><circle cx="12" cy="12" r="2" />
    </svg>
  ),
  brain: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.5 3a3 3 0 0 0-3 3v.3A3 3 0 0 0 4 9v1a3 3 0 0 0 1 2.24V15a3 3 0 0 0 3 3h.3A3 3 0 0 0 11 20h1a3 3 0 0 0 3-3v-2.76A3 3 0 0 0 16 12v-1a3 3 0 0 0-2.5-2.96V6a3 3 0 0 0-3-3z" />
      <path d="M12 3v17" />
    </svg>
  ),
};
function GlowStatCard({ icon, title, value, valueColor, subtitle, glow }) {
  return (
    <div style={{
      background: C.surface, border: `1px solid ${glow}55`, borderRadius: 20, padding: 22,
      boxShadow: `0 0 0 1px ${glow}18, 0 10px 34px ${glow}12`, minWidth: 0,
    }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 10, minWidth: 0 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: C.textMuted, textTransform: "uppercase", letterSpacing: 1.2, lineHeight: 1.4, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{title}</div>
        <div style={{ width: 28, height: 28, borderRadius: 8, background: glow + "1c", border: `1px solid ${glow}40`, color: glow, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{GLOW_ICONS[icon]}</div>
      </div>
      <div className="mono" style={{ fontSize: 28, fontWeight: 700, color: valueColor || glow, letterSpacing: -1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{value}</div>
      <div style={{ fontSize: 12, color: C.textMuted, marginTop: 5, lineHeight: 1.5, overflowWrap: "break-word" }}>{subtitle}</div>
    </div>
  );
}

const SectionLabel = ({ children }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 10, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 12 }}>
    <span style={{ width: 10, height: 2, borderRadius: 2, background: C.accent, flexShrink: 0 }} />
    {children}
  </div>
);

// Shared page title band — title + subtitle on the left, action slot on the
// right. Used at the top of every page for a consistent template.
const PageHeader = ({ title, subtitle, actions }) => (
  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 14, marginBottom: 22 }}>
    <div>
      <h1 style={{ fontSize: 28, fontWeight: 800, letterSpacing: -1, color: C.accent, margin: 0 }}>{title}</h1>
      {subtitle && <div style={{ fontSize: 13, color: C.textMuted, marginTop: 4 }}>{subtitle}</div>}
    </div>
    {actions && <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{actions}</div>}
  </div>
);

// ─── BAR & LINE CHARTS ───────────────────────────────────────────────────────
const BarChart = ({ data, height = 120 }) => {
  if (!data.length) return null;
  const max = Math.max(...data.map(d => Math.abs(d.value)), 1);
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height, paddingTop: 8 }}>
      {data.map((d, i) => {
        const h = Math.max(2, (Math.abs(d.value) / max) * (height - 20));
        return (
          <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
            <div style={{ width: "100%", height: h, background: d.value >= 0 ? C.accent : C.red, borderRadius: "3px 3px 0 0", opacity: 0.85 }} title={`${d.label}: ${fmt$(d.value)}`} />
            <div style={{ fontSize: 9, color: C.textDim, textAlign: "center", lineHeight: 1.2 }}>{d.label}</div>
          </div>
        );
      })}
    </div>
  );
};

const LineChart = ({ trades, height = 140 }) => {
  const sorted = [...trades].sort((a, b) => new Date(a.date) - new Date(b.date));
  let cum = 0;
  const pts = sorted.map(t => { cum += t.pnl; return cum; });
  if (pts.length < 2) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>Log more trades to see your curve</div>;
  const min = Math.min(...pts, 0), max = Math.max(...pts, 0), range = max - min || 1;
  const W = 600, H = height - 20;
  const x = i => (i / (pts.length - 1)) * W, y = v => H - ((v - min) / range) * H;
  const path = pts.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} style={{ width: "100%", height }} preserveAspectRatio="none">
      <defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={last >= 0 ? C.accent : C.red} stopOpacity="0.3" /><stop offset="100%" stopColor={last >= 0 ? C.accent : C.red} stopOpacity="0" /></linearGradient></defs>
      <path d={`${path} L${W},${y(0).toFixed(1)} L0,${y(0).toFixed(1)} Z`} fill="url(#lg)" />
      <path d={path} fill="none" stroke={last >= 0 ? C.accent : C.red} strokeWidth="2" />
      <line x1="0" y1={y(0).toFixed(1)} x2={W} y2={y(0).toFixed(1)} stroke={C.border} strokeWidth="1" strokeDasharray="4,4" />
    </svg>
  );
};

// ─── EQUITY CURVE (interactive, dashboard) ───────────────────────────────────
// Rounds a rough step size up to a "nice" 1/2/5 × 10^n number so Y-axis
// gridlines read as clean values ($3,000 / $6,000…) instead of jagged ones.
function niceStep(rough) {
  if (!rough || rough <= 0) return 1;
  const exp = Math.floor(Math.log10(rough));
  const base = Math.pow(10, exp);
  const frac = rough / base;
  const niceFrac = frac < 1.5 ? 1 : frac < 3 ? 2 : frac < 7 ? 5 : 10;
  return niceFrac * base;
}
const axisMoney = (v) => `${v < 0 ? "-" : ""}$${Math.abs(Math.round(v)).toLocaleString()}`;

function EquityCurveChart({ trades, height = 300 }) {
  const [range, setRange] = useState("All");
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);
  const now = new Date();
  const rangeFiltered = trades.filter(t => {
    if (range === "Month") return (now - new Date(t.date)) / 86400000 <= 30;
    if (range === "Year") return (now - new Date(t.date)) / 86400000 <= 365;
    return true;
  });
  const sorted = [...rangeFiltered].sort((a, b) => new Date(a.date) - new Date(b.date));
  let cum = 0;
  const pts = sorted.map(t => { cum += t.pnl - (parseFloat(t.fees) || 0); return { date: t.date, value: cum }; });

  const Header = () => (
    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 18, flexWrap: "wrap" }}>
      <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.15, letterSpacing: -0.5 }}>Equity<br />Curve</div>
      <div style={{ display: "flex", gap: 2, background: C.surfaceHigh, borderRadius: 10, padding: 4 }}>
        {["Month", "Year", "All"].map(r => (
          <button key={r} onClick={() => { setRange(r); setHover(null); }} style={{
            padding: "8px 14px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700,
            background: range === r ? "linear-gradient(135deg, #fdfaf4, #f3e9e0)" : "transparent",
            color: range === r ? "#161a22" : C.textMuted,
          }}>{r}</button>
        ))}
      </div>
    </div>
  );

  if (pts.length < 2) {
    return (
      <div>
        <Header />
        <div style={{ height: height - 60, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>Log more trades to see your curve</div>
      </div>
    );
  }

  const vals = pts.map(p => p.value);
  const dataMax = Math.max(...vals, 0), dataMin = Math.min(...vals, 0);
  const step = niceStep(Math.max(Math.abs(dataMax), Math.abs(dataMin)) / 4);
  const niceMax = Math.max(step, Math.ceil(dataMax / step) * step);
  const niceMin = dataMin < 0 ? -Math.ceil(Math.abs(dataMin) / step) * step : 0;
  const span = niceMax - niceMin || 1;

  const padTop = 20, padBottom = 34, padLeft = 68;
  const W = 900;
  const plotH = height - padTop - padBottom;
  const plotW = W - padLeft;
  const x = i => padLeft + (pts.length > 1 ? (i / (pts.length - 1)) * plotW : plotW / 2);
  const y = v => padTop + (1 - (v - niceMin) / span) * plotH;
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const zeroY = y(0);

  const ySteps = 4;
  const yLabels = Array.from({ length: ySteps + 1 }, (_, i) => niceMin + (span / ySteps) * i).reverse();
  const xTickEvery = Math.max(1, Math.ceil(pts.length / 6));
  const strip = Math.max(2, plotW / pts.length);

  const hoverInfo = hover != null ? pts[hover] : null;
  const leftPct = hover != null ? (x(hover) / W) * 100 : 0;
  const flip = leftPct > 60;

  // Tap/drag support for touch devices — maps a touch's screen position to
  // the nearest data point so tapping (not just hovering) reveals the tooltip.
  const pointFromClientX = (clientX) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const relX = ((clientX - rect.left) / rect.width) * W;
    let nearest = 0, minDist = Infinity;
    pts.forEach((p, i) => { const dist = Math.abs(x(i) - relX); if (dist < minDist) { minDist = dist; nearest = i; } });
    return nearest;
  };
  const handleTouch = (e) => {
    const t = e.touches[0] || e.changedTouches[0];
    if (!t) return;
    const idx = pointFromClientX(t.clientX);
    if (idx != null) setHover(idx);
  };

  return (
    <div>
      <Header />
      <div style={{ position: "relative" }}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${height}`} style={{ width: "100%", height, display: "block", touchAction: "pan-y" }} preserveAspectRatio="none" onMouseLeave={() => setHover(null)} onTouchStart={handleTouch} onTouchMove={handleTouch}>
          <defs><linearGradient id="eqcg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={C.accent} stopOpacity="0.35" /><stop offset="100%" stopColor={C.accent} stopOpacity="0" /></linearGradient></defs>
          {yLabels.map((v, i) => {
            const yy = padTop + (i / ySteps) * plotH;
            return (
              <g key={i}>
                <text x={padLeft - 10} y={yy + 4} fill={C.textMuted} fontSize="13" textAnchor="end">{axisMoney(v)}</text>
                <line x1={padLeft} x2={W} y1={yy} y2={yy} stroke={C.border} strokeDasharray="4,4" />
              </g>
            );
          })}
          <path d={`${path} L${x(pts.length - 1).toFixed(1)},${zeroY.toFixed(1)} L${padLeft},${zeroY.toFixed(1)} Z`} fill="url(#eqcg)" />
          <path d={path} fill="none" stroke={C.accent} strokeWidth="2.5" />
          {pts.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.value)} r={hover === i ? 0 : 2.6} fill={C.accent} opacity="0.85" />)}
          {hover != null && (
            <>
              <line x1={x(hover).toFixed(1)} x2={x(hover).toFixed(1)} y1={padTop} y2={zeroY.toFixed(1)} stroke={C.text} strokeWidth="1.5" opacity="0.55" />
              <circle cx={x(hover)} cy={y(pts[hover].value)} r="6.5" fill={C.blue} stroke={C.surface} strokeWidth="3" />
              <circle cx={x(hover)} cy={zeroY} r="6.5" fill={C.blue} stroke={C.surface} strokeWidth="3" />
            </>
          )}
          {pts.map((p, i) => <rect key={i} x={x(i) - strip / 2} y={padTop} width={strip} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        </svg>
        {pts.map((p, i) => (i % xTickEvery === 0 || i === pts.length - 1) && (
          <div key={i} style={{ position: "absolute", left: `${(x(i) / W) * 100}%`, bottom: 0, transform: i === 0 ? "translateX(0)" : i === pts.length - 1 ? "translateX(-100%)" : "translateX(-50%)", fontSize: 11, color: C.textDim, whiteSpace: "nowrap" }}>{fmtShortDate(p.date)}</div>
        ))}
        {hoverInfo && (
          <div style={{
            position: "absolute", top: 8, [flip ? "right" : "left"]: `${flip ? 100 - leftPct : leftPct}%`,
            transform: `translateX(${flip ? "-14px" : "14px"})`,
            background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 12, padding: "12px 16px",
            minWidth: 170, boxShadow: "0 10px 30px #000a", pointerEvents: "none", zIndex: 6,
          }}>
            <div style={{ fontSize: 13, color: C.textMuted, fontWeight: 600 }}>{fmtDate(hoverInfo.date)}</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Net P&amp;L</div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 800, color: C.accent, marginTop: 4 }}>{moneyFmt(hoverInfo.value)}</div>
          </div>
        )}
      </div>
    </div>
  );
}


const CompassIcon = ({ size = 16, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M15.5 8.5 13 13l-4.5 2.5L11 11l4.5-2.5Z" fill={color} stroke="none" />
  </svg>
);
function AuthScreen({ state, dispatch, onDemo }) {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState(""), [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const login = async () => {
    if (!email || !password) { setError("Email and password required."); return; }
    setError(""); setBusy(true);
    const { data, error: err } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (err) { setError(err.message); return; }
    dispatch({ type: "LOGIN", user: { id: data.user.id, email: data.user.email, name: data.user.user_metadata?.name || data.user.email, plan: data.user.app_metadata?.plan, planUntil: data.user.app_metadata?.plan_until } });
  };
  const register = async () => {
    if (!name || !email || !password) { setError("All fields required."); return; }
    if (password.length < 6) { setError("Password must be at least 6 characters."); return; }
    setError(""); setBusy(true);
    const { data, error: err } = await supabase.auth.signUp({ email: email.trim(), password, options: { data: { name } } });
    setBusy(false);
    const alreadyExists = /already (registered|been registered|exists)|user_already_exists/i.test((err?.message || "") + " " + (err?.code || ""))
      // With "Confirm email" on, Supabase hides duplicates: no error, but the returned user has no identities.
      || (!err && data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0);
    if (alreadyExists) {
      setMode("login");
      setError("This email already has an account. Sign in with it instead — if you forgot your password, ask the journal admin.");
      return;
    }
    if (err) { setError(err.message); return; }
    if (data.user && data.session) {
      dispatch({ type: "REGISTER", user: { id: data.user.id, email: data.user.email, name, plan: data.user.app_metadata?.plan, planUntil: data.user.app_metadata?.plan_until } });
    } else {
      setError("Account created — check your email to confirm it, then sign in with the same email and password.");
      setMode("login");
    }
  };
  return (
    <div style={{ minHeight: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ width: "100%", maxWidth: 440 }} className="fade-in">
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <div style={{ display: "inline-flex", padding: 6, borderRadius: 30, background: `linear-gradient(140deg, ${C.accent}55, transparent 60%)` }}>
            <img src={C.logoUrl} alt={"DR. JOURNAL"} style={{ width: 128, height: 128, borderRadius: 24, objectFit: "cover", display: "block" }} />
          </div>
        </div>
        <Card style={{ padding: 32 }}>
          <div style={{ display: "flex", gap: 4, marginBottom: 24, background: C.bg, borderRadius: 999, padding: 4, border: `1px solid ${C.border}` }}>
            {[["login", "Sign In"], ["register", "Create Account"]].map(([m, l]) => (
              <button key={m} onClick={() => { setMode(m); setError(""); }} style={{ flex: 1, padding: 8, borderRadius: 999, border: "none", fontSize: 13, fontWeight: 700, cursor: "pointer", transition: "all 0.15s", background: mode === m ? C.accent : "transparent", color: mode === m ? "#000" : C.textMuted }}>{l}</button>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {mode === "register" && <Inp label="Full Name" value={name} onChange={setName} placeholder="Ace Trader" />}
            <Inp label="Email" type="email" value={email} onChange={setEmail} placeholder="you@example.com" />
            <Inp label="Password" type="password" value={password} onChange={setPassword} placeholder="••••••••" />
            {error && <div style={{ color: C.red, fontSize: 13, padding: "8px 12px", background: C.redDim, borderRadius: 8 }}>{error}</div>}
            <Btn onClick={mode === "login" ? login : register} disabled={busy} style={{ justifyContent: "center", marginTop: 4 }}>{busy ? "Please wait…" : (mode === "login" ? "Sign In" : "Create Account")}</Btn>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "18px 0" }}>
            <div style={{ flex: 1, height: 1, background: C.border }} /><span style={{ fontSize: 12, color: C.textDim }}>or</span><div style={{ flex: 1, height: 1, background: C.border }} />
          </div>
          <Btn variant="ghost" onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }} style={{ width: "100%", justifyContent: "center" }}>{mode === "login" ? "Need an account? Sign up" : "Already have an account? Sign in"}</Btn>
        </Card>
        {onDemo && (
          <button onClick={onDemo} style={{
            width: "100%", marginTop: 14, display: "flex", alignItems: "center", justifyContent: "center", gap: 9,
            background: "transparent", border: `1.5px dashed ${C.border}`, borderRadius: 14, color: C.textMuted,
            fontSize: 14, fontWeight: 700, padding: "14px 0", cursor: "pointer", transition: "border-color 0.15s, color 0.15s",
          }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = C.accent + "88"; e.currentTarget.style.color = C.text; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = C.border; e.currentTarget.style.color = C.textMuted; }}>
            <CompassIcon size={17} color={C.accent} /> Explore Website with Demo Data
          </button>
        )}
        <div style={{ textAlign: "center", marginTop: 8 }}>
          <ContactCTA kind="instagram" style={{ fontSize: 12, padding: "7px 14px" }} />
        </div>
      </div>
    </div>
  );
}

// ─── LANDING PAGE (shown before Sign In, for logged-out visitors) ──────────
const LANDING_FEATURES = [
  { icon: "journal", title: "Trade Journal", desc: "Log every trade with entry/exit, screenshots, setups, sessions, and how you felt going in." },
  { icon: "dashboard", title: "Performance Dashboard", desc: "Equity curve, win rate, profit factor, and a Trading Mastery score built from your real data." },
  { icon: "emotions", title: "Behavioral Edge Score", desc: "See how your emotions, exit discipline, and consistency actually affect your P&L." },
  { icon: "preparation", title: "Pre-Session Preparation", desc: "Mindset affirmations, guided box breathing, and a 14-minute meditation before you trade." },
  { icon: "strategies", title: "Playbook", desc: "Document your setups with rules and checklists, and track how each one actually performs." },
  { icon: "finances", title: "Prop Firm Tracking", desc: "Track evaluation costs, funded fees, and payouts across every prop firm you trade." },
  { icon: "livecapital", title: "Live Capital", desc: "Track real account growth, drawdown, and risk buffer with automatic alerts." },
  { icon: "news", title: "Economic Calendar", desc: "High and medium-impact news — CPI, FOMC, NFP, PPI — filtered to what matters." },
  { icon: "globe", title: "Market Hours", desc: "See Sydney, Tokyo, London, and New York sessions overlap, in your own timezone." },
];

function LandingPage({ state, onSignIn, onDemo }) {
  return (
    <div style={{ minHeight: "100%" }}>
      {/* Nav */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "18px 28px", borderBottom: `1px solid ${C.border}`, position: "sticky", top: 0, zIndex: 20, background: C.bg + "e6", backdropFilter: "blur(8px)" }}>
        <img src={C.logoUrl} alt="" style={{ width: 36, height: 36, borderRadius: 9, objectFit: "cover" }} />
        <div style={{ fontSize: 16, fontWeight: 800, ...gradientTextStyle() }}>{"DR. JOURNAL"}</div>
        <div style={{ flex: 1 }} />
        <Btn small variant="ghost" onClick={onSignIn}>Sign In</Btn>
        <Btn small onClick={onDemo}>Explore Demo Data</Btn>
      </div>

      {/* Hero */}
      <div style={{ textAlign: "center", padding: "80px 24px 60px", maxWidth: 780, margin: "0 auto" }}>
        <Badge color={C.accent}>Journal · Learn · Discipline · Grow</Badge>
        <h1 style={{ fontSize: 44, fontWeight: 800, letterSpacing: -1.5, margin: "20px 0 16px", lineHeight: 1.15 }}>
          Trade with a plan. <span style={{ ...gradientTextStyle() }}>Journal with purpose.</span>
        </h1>
        <p style={{ fontSize: 16, color: C.textMuted, lineHeight: 1.6, maxWidth: 560, margin: "0 auto 32px" }}>
          Not just a trade log — a full pre-session ritual, behavioral analytics, prop firm tracking, and live market context, all in one place built for discipline over dopamine.
        </p>
        <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          <Btn onClick={onDemo} style={{ fontSize: 15, padding: "13px 28px" }}>Explore Demo Data</Btn>
          <Btn variant="ghost" onClick={onSignIn} style={{ fontSize: 15, padding: "13px 28px" }}>Sign In</Btn>
        </div>
      </div>

      {/* Feature grid */}
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "0 24px 70px" }}>
        <div style={{ textAlign: "center", marginBottom: 30 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 10, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 12 }}><span style={{ width: 10, height: 2, borderRadius: 2, background: C.accent }} />Everything In The Journal<span style={{ width: 10, height: 2, borderRadius: 2, background: C.accent }} /></div>
          <h2 style={{ fontSize: 26, fontWeight: 800, margin: 0 }}>Built for how you actually trade</h2>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
          {LANDING_FEATURES.map(f => (
            <Card key={f.title}>
              <div style={{ width: 42, height: 42, borderRadius: 12, background: C.accentDim, border: `1px solid ${C.accent}40`, display: "flex", alignItems: "center", justifyContent: "center", color: C.accent, marginBottom: 14 }}>
                <NavIcon name={f.icon} size={19} />
              </div>
              <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 6 }}>{f.title}</div>
              <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>{f.desc}</div>
            </Card>
          ))}
        </div>
      </div>

      {/* Pricing teaser */}
      <div style={{ maxWidth: 800, margin: "0 auto", padding: "0 24px 70px" }}>
        <div style={{ textAlign: "center", marginBottom: 30 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 10, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 12 }}><span style={{ width: 10, height: 2, borderRadius: 2, background: C.accent }} />Pricing<span style={{ width: 10, height: 2, borderRadius: 2, background: C.accent }} /></div>
          <h2 style={{ fontSize: 26, fontWeight: 800, margin: 0 }}>Start free. Upgrade when you're ready.</h2>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <Card>
            <div style={{ fontSize: 13, fontWeight: 700, color: C.textMuted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>{PLAN_NAME.free}</div>
            <div style={{ fontSize: 30, fontWeight: 800, marginBottom: 16 }}>Free</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13, color: C.textMuted }}>
              <div>✓ Up to {FREE_LIMITS.maxTrades} trades</div>
              <div>✓ {FREE_LIMITS.maxAccounts} trading account</div>
              <div>✓ {FREE_LIMITS.maxSetups} playbook setups</div>
              <div>✓ Dashboard &amp; core journal</div>
            </div>
          </Card>
          <Card style={{ border: `1px solid ${C.accent}55`, background: C.accent + "0a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.accent, textTransform: "uppercase", letterSpacing: 1 }}>{PLAN_NAME.plus}</div>
              <PlusBadge small />
            </div>
            <div style={{ fontSize: 30, fontWeight: 800, marginBottom: 16 }}>Unlocked</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13, color: C.textMuted }}>
              <div>✓ Unlimited trades &amp; accounts</div>
              <div>✓ Analytics, Edge Score &amp; My Record</div>
              <div>✓ Prop Firms &amp; Live Capital tracking</div>
              <div>✓ My Notes &amp; unlimited screenshots</div>
            </div>
          </Card>
        </div>
      </div>

      {/* Footer */}
      <div style={{ borderTop: `1px solid ${C.border}`, padding: "32px 24px", textAlign: "center" }}>
        <div style={{ display: "flex", gap: 10, justifyContent: "center", marginBottom: 14, flexWrap: "wrap" }}>
          <ContactCTA kind="mail" />
          <ContactCTA kind="instagram" />
        </div>
        <div style={{ fontSize: 12, color: C.textDim }}>© {new Date().getFullYear()} {"DR. JOURNAL"} · drjournal.pages.dev</div>
      </div>
    </div>
  );
}


// Shown once per main session (Asian / London / New York) per calendar day,
// before the person reaches the rest of the journal. Independent of the
// finer 9-band TRADING_SESSIONS used for trade tagging below — this only
// needs the three sessions the person actually asked to gate.
function mainSessionFor(date) {
  const h = date.getUTCHours();
  if (h >= 0 && h < 7) return "Asian";
  if (h >= 7 && h < 13) return "London";
  return "New York"; // 13:00–23:59 UTC
}
function ritualKeyFor(date) {
  return `${date.toISOString().slice(0, 10)}_${mainSessionFor(date)}`;
}
// Small self-contained countdown. Calls onDone once, when it hits zero.
function useRitualCountdown(seconds, active, onDone) {
  const [remaining, setRemaining] = useState(seconds);
  const doneRef = useRef(false);
  useEffect(() => { setRemaining(seconds); doneRef.current = false; }, [seconds, active]);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      setRemaining(r => {
        if (r <= 1) {
          clearInterval(id);
          if (!doneRef.current) { doneRef.current = true; onDone && onDone(); }
          return 0;
        }
        return r - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [active]);
  const m = Math.floor(remaining / 60), s = remaining % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
// Box breathing: inhale, hold, exhale, hold — 4 seconds each. Cycles
// continuously while active and reports which phase/second we're on so the
// UI can show a live per-phase countdown, not just a single overall timer.
const BOX_PHASES = [
  { label: "Inhale", seconds: 4 },
  { label: "Hold", seconds: 4 },
  { label: "Exhale", seconds: 4 },
  { label: "Hold", seconds: 4 },
];
const BOX_BREATH_CYCLES = 5;
function useBoxBreathing(active, totalCycles, onDone) {
  const [box, setBox] = useState({ phaseIdx: 0, remaining: BOX_PHASES[0].seconds, cycle: 1 });
  const doneRef = useRef(false);
  useEffect(() => {
    setBox({ phaseIdx: 0, remaining: BOX_PHASES[0].seconds, cycle: 1 });
    doneRef.current = false;
  }, [active, totalCycles]);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      setBox(prev => {
        if (prev.remaining > 1) return { ...prev, remaining: prev.remaining - 1 };
        const nextPhaseIdx = (prev.phaseIdx + 1) % BOX_PHASES.length;
        const wrapped = nextPhaseIdx === 0;
        const nextCycle = wrapped ? prev.cycle + 1 : prev.cycle;
        if (wrapped && nextCycle > totalCycles && !doneRef.current) {
          doneRef.current = true;
          onDone && onDone();
        }
        return { phaseIdx: nextPhaseIdx, remaining: BOX_PHASES[nextPhaseIdx].seconds, cycle: nextCycle };
      });
    }, 1000);
    return () => clearInterval(id);
  }, [active, totalCycles]);
  return { phase: BOX_PHASES[box.phaseIdx], phaseIdx: box.phaseIdx, remaining: box.remaining, cycle: Math.min(box.cycle, totalCycles) };
}
const RITUAL_STEPS = ["ARRIVE", "BREATHE", "YOUR LEAN", "COMMIT"];
function RitualTabs({ step }) {
  return (
    <div style={{ display: "flex", gap: 22, justifyContent: "center", marginBottom: 46, flexWrap: "wrap" }}>
      {RITUAL_STEPS.map((s, i) => (
        <div key={s} style={{
          fontSize: 11, fontWeight: 700, letterSpacing: 2, padding: "6px 4px",
          color: i === step ? C.accent : i < step ? C.textMuted : C.textDim,
          borderBottom: i === step ? `2px solid ${C.accent}` : "2px solid transparent",
        }}>{s}</div>
      ))}
    </div>
  );
}
function RitualSkip({ onClick, children = "Skip this step" }) {
  return <div onClick={onClick} style={{ marginTop: 22, fontSize: 12, color: C.textDim, cursor: "pointer", textDecoration: "underline" }}>{children}</div>;
}
// Derives a one-line, data-grounded nudge from the person's own recent
// trades — mirrors the "this came from your own journal" framing.
function ritualInsight(state) {
  const trades = state.trades || [];
  if (!trades.length) return { headline: "Fewer, better trades", detail: "No history yet to lean on — so make today's log the first data point." };
  const byDay = {};
  trades.forEach(t => { const d = (t.date || "").slice(0, 10); if (!d) return; byDay[d] = (byDay[d] || 0) + 1; });
  const counts = Object.values(byDay);
  const avg = counts.reduce((a, b) => a + b, 0) / (counts.length || 1);
  const overtradeDays = counts.filter(c => c > avg * 2).length;
  const recent = trades.slice(0, 10);
  const losses = recent.filter(t => t.outcome === "Loss").length;
  if (overtradeDays > 0 && avg > 0) {
    return { headline: "Fewer, better trades", detail: `You had ${overtradeDays} day(s) with more than double your usual trade count.` };
  }
  if (recent.length >= 4 && losses / recent.length >= 0.6) {
    return { headline: "Protect the downside today", detail: "Your last few trades lean loss-heavy — size down until the edge shows up again." };
  }
  return { headline: "Trade what's in front of you", detail: "Not what you wish was there. Wait for your setup." };
}
function RitualFlow({ state, dispatch, onDone }) {
  const [step, setStep] = useState(0);
  const insight = useMemo(() => ritualInsight(state), []);
  const [intention, setIntention] = useState(insight.headline);
  const [agreed, setAgreed] = useState(false);
  const session = mainSessionFor(new Date());

  const finish = (skipped = false) => {
    dispatch({ type: "COMPLETE_RITUAL", key: ritualKeyFor(new Date()), intention, skipped });
    onDone && onDone();
  };

  const arriveTime = useRitualCountdown(60, step === 0, () => setStep(1));
  const breath = useBoxBreathing(step === 1, BOX_BREATH_CYCLES, () => setStep(2));
  const breathScale = [1, 1, 0.62, 0.62][breath.phaseIdx];

  return (
    <div className="fade-in" style={{ width: "100%", maxWidth: 520, margin: "0 auto", textAlign: "center" }} key={step}>
      <RitualTabs step={step} />

        {step === 0 && (
          <>
            <div style={{ width: 96, height: 96, borderRadius: "50%", background: C.surfaceHigh, margin: "0 auto 30px" }} />
            <div style={{ fontSize: 30, fontWeight: 800, marginBottom: 14 }}>Put the phone down.</div>
            <div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.7, maxWidth: 400, margin: "0 auto" }}>
              Both feet on the floor. Nothing to do for the next minute except be here.
              The {session} session opens whether you are ready or not — this is how you get ready.
            </div>
            <div style={{ fontSize: 13, color: C.textDim, marginTop: 26, fontVariantNumeric: "tabular-nums" }}>{arriveTime}</div>
            <RitualSkip onClick={() => setStep(1)} />
          </>
        )}

        {step === 1 && (
          <>
            <div style={{ fontSize: 11, color: C.accent, fontWeight: 700, letterSpacing: 2, marginBottom: 18 }}>
              BOX BREATHING · CYCLE {breath.cycle} OF {BOX_BREATH_CYCLES}
            </div>
            <div style={{ display: "flex", justifyContent: "center", gap: 8, marginBottom: 26, flexWrap: "wrap" }}>
              {BOX_PHASES.map((p, i) => (
                <div key={i} style={{
                  padding: "5px 12px", borderRadius: 8, fontSize: 10, fontWeight: 700, letterSpacing: 1,
                  background: i === breath.phaseIdx ? C.accentDim : "transparent",
                  color: i === breath.phaseIdx ? C.accent : C.textDim,
                  border: `1px solid ${i === breath.phaseIdx ? C.accent + "66" : C.border}`,
                }}>{p.label.toUpperCase()}</div>
              ))}
            </div>
            <div style={{ width: 160, height: 160, margin: "0 auto 26px", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <div style={{
                width: 130, height: 130, borderRadius: "50%",
                background: `radial-gradient(circle, ${C.accentDim}, ${C.accent}22)`,
                border: `2px solid ${C.accent}`,
                display: "flex", alignItems: "center", justifyContent: "center",
                transform: `scale(${breathScale})`,
                transition: `transform ${breath.phase.seconds}s linear`,
              }}>
                <div style={{ fontSize: 34, fontWeight: 800, color: C.accent, fontVariantNumeric: "tabular-nums" }}>{breath.remaining}</div>
              </div>
            </div>
            <div style={{ fontSize: 26, fontWeight: 800, marginBottom: 14 }}>{breath.phase.label}</div>
            <div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.7, maxWidth: 380, margin: "0 auto" }}>
              Four seconds each way — inhale, hold, exhale, hold. If your mind wanders to a chart, that's fine — come back to the count.
            </div>
            <RitualSkip onClick={() => setStep(2)} />
          </>
        )}

        {step === 2 && (
          <>
            <div style={{ fontSize: 11, color: C.accent, fontWeight: 700, letterSpacing: 2, marginBottom: 10 }}>TODAY'S INTENTION</div>
            <div style={{ fontSize: 26, fontWeight: 800, marginBottom: 10 }}>{insight.headline}</div>
            <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 6, lineHeight: 1.6 }}>{insight.detail}</div>
            <div style={{ fontSize: 11, color: C.textDim, marginBottom: 22 }}>This came from your own journal — not us.</div>
            <textarea
              value={intention}
              onChange={e => setIntention(e.target.value)}
              rows={2}
              style={{ width: "100%", resize: "none", background: C.surface, border: `1px solid ${C.accent}66`, borderRadius: 10, color: C.text, padding: "14px 16px", fontSize: 15, fontWeight: 600, textAlign: "center", outline: "none" }}
            />
            <Btn onClick={() => setStep(3)} style={{ marginTop: 22, width: "100%", justifyContent: "center" }}>I've got it</Btn>
          </>
        )}

        {step === 3 && (
          <>
            <div style={{ fontSize: 11, color: C.accent, fontWeight: 700, letterSpacing: 2, marginBottom: 10 }}>BEFORE YOU OPEN THE PLATFORM</div>
            <div style={{ fontSize: 26, fontWeight: 800, marginBottom: 20 }}>Say it back.</div>
            <div style={{ background: C.surface, border: `1px solid ${C.accent}66`, borderRadius: 12, padding: "16px 18px", fontSize: 15, fontWeight: 700, color: C.accent }}>
              {intention || "I will trade my plan today."}
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "center", marginTop: 20, fontSize: 13, color: C.textMuted, cursor: "pointer" }}>
              <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} style={{ width: 16, height: 16, accentColor: C.accent, cursor: "pointer" }} />
              I'm trading my plan today
            </label>
            <Btn onClick={() => finish(false)} disabled={!agreed} style={{ marginTop: 22, width: "100%", justifyContent: "center" }}>Start the session</Btn>
          </>
        )}
    </div>
  );
}

// Shared collapsible shell used by all three preparation cards — icon, title,
// subtitle, a chevron/done indicator, click header to expand/collapse.
function PrepCard({ icon, title, subtitle, open, onToggle, onSkip, done, doneLabel, children }) {
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "18px 22px" }}>
        <div onClick={onToggle} style={{ display: "flex", alignItems: "center", gap: 14, flex: 1, minWidth: 0, cursor: "pointer" }}>
          <div style={{ width: 42, height: 42, borderRadius: 12, background: done ? C.accentDim : C.surfaceHigh, border: `1px solid ${done ? C.accent + "55" : C.border}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: done ? C.accent : C.text }}>
            {done ? <span style={{ fontSize: 18 }}>✓</span> : icon}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 800 }}>{title}</div>
            <div style={{ fontSize: 12.5, color: C.textMuted, marginTop: 2 }}>{done ? doneLabel : subtitle}</div>
          </div>
        </div>
        {open ? (
          <button onClick={onSkip || onToggle} title="Skip" style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.textMuted, width: 30, height: 30, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 16, lineHeight: 1 }}>×</button>
        ) : (
          <span onClick={onToggle} style={{ color: C.textDim, fontSize: 13, flexShrink: 0, cursor: "pointer", padding: 6 }}>▾</span>
        )}
      </div>
      {open && <div style={{ padding: "0 22px 24px" }}>{children}</div>}
    </Card>
  );
}

// ── Card 1: Preparation (mindset affirmations) ──────────────────────────────
function AffirmationsCard({ state, dispatch, open, onToggle, onSkip, done, onDone }) {
  const name = state.currentUser?.name || state.currentUser?.email || "Trader";
  const lines = [
    <>I am here for this trading session.</>,
    <>I am {name}. <b style={{ color: C.accent }}>Only good things happen to me.</b></>,
    <>I am an <b style={{ color: C.accent }}>eight-figure trader</b> — I will act like one.</>,
    <>I will follow <b style={{ color: C.accent }}>my plan</b> — only my plan.</>,
    <><b style={{ color: C.accent }}>My trade, or no trade.</b></>,
    <>I will plan the trade and trade the plan.</>,
    <>I will remain <b style={{ color: C.accent }}>patient and disciplined.</b></>,
  ];
  return (
    <PrepCard icon={<NavIcon name="preparation" size={19} />} title="Preparation" subtitle="Tell your mind what it's here to do — before you look at a single chart."
      open={open} onToggle={onToggle} onSkip={onSkip} done={done} doneLabel="You're set for this session · tap to read it again">
      <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 24 }}>
        {lines.map((ln, i) => (
          <div key={i} style={{ fontSize: 16, lineHeight: 1.6, color: C.text, paddingLeft: 16, borderLeft: `2px solid ${C.border}` }}>{ln}</div>
        ))}
      </div>
      <Btn onClick={onDone} style={{ width: "100%", justifyContent: "center" }}>Let's Get It</Btn>
    </PrepCard>
  );
}

// ── Card 2: Box Breathing (5 cycles) ─────────────────────────────────────────
function BoxBreathingCard({ open, onToggle }) {
  const [started, setStarted] = useState(false);
  const [finished, setFinished] = useState(false);
  const breath = useBoxBreathing(open && started && !finished, BOX_BREATH_CYCLES, () => setFinished(true));
  const breathScale = [1, 1, 0.62, 0.62][breath.phaseIdx];
  const restart = () => { setFinished(false); setStarted(true); };

  return (
    <PrepCard icon={<NavIcon name="preparation" size={19} />} title="Box Breathing" subtitle={`${BOX_BREATH_CYCLES} cycles · 4 seconds each way — settle your nervous system before the open.`}
      open={open} onToggle={() => { onToggle(); if (started) { setStarted(false); setFinished(false); } }} done={false} doneLabel="">
      {!started && !finished && (
        <div style={{ textAlign: "center", padding: "10px 0 4px" }}>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 18, lineHeight: 1.6 }}>Inhale for 4, hold for 4, exhale for 4, hold for 4. Repeat {BOX_BREATH_CYCLES} times.</div>
          <Btn onClick={() => setStarted(true)} style={{ width: "100%", justifyContent: "center" }}>Start Breathing</Btn>
        </div>
      )}
      {started && !finished && (
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 11, color: C.accent, fontWeight: 700, letterSpacing: 2, marginBottom: 18 }}>CYCLE {breath.cycle} OF {BOX_BREATH_CYCLES}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
            {BOX_PHASES.map((p, i) => (
              <div key={i} style={{
                padding: "5px 12px", borderRadius: 8, fontSize: 10, fontWeight: 700, letterSpacing: 1,
                background: i === breath.phaseIdx ? C.accentDim : "transparent",
                color: i === breath.phaseIdx ? C.accent : C.textDim,
                border: `1px solid ${i === breath.phaseIdx ? C.accent + "66" : C.border}`,
              }}>{p.label.toUpperCase()}</div>
            ))}
          </div>
          <div style={{ width: 160, height: 160, margin: "0 auto 22px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{
              width: 130, height: 130, borderRadius: "50%",
              background: `radial-gradient(circle, ${C.accentDim}, ${C.accent}22)`,
              border: `2px solid ${C.accent}`,
              display: "flex", alignItems: "center", justifyContent: "center",
              transform: `scale(${breathScale})`,
              transition: `transform ${breath.phase.seconds}s linear`,
            }}>
              <div style={{ fontSize: 34, fontWeight: 800, color: C.accent, fontVariantNumeric: "tabular-nums" }}>{breath.remaining}</div>
            </div>
          </div>
          <div style={{ fontSize: 24, fontWeight: 800 }}>{breath.phase.label}</div>
        </div>
      )}
      {finished && (
        <div style={{ textAlign: "center", padding: "10px 0 4px" }}>
          <div style={{ display: "inline-flex", width: 56, height: 56, borderRadius: "50%", background: C.accentDim, alignItems: "center", justifyContent: "center", marginBottom: 14 }}>
            <span style={{ fontSize: 26, color: C.accent }}>✓</span>
          </div>
          <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 16 }}>Nice and steady. You're ready.</div>
          <Btn variant="ghost" onClick={restart}>Do it again</Btn>
        </div>
      )}
    </PrepCard>
  );
}

// ── Card 3: Guided Meditation (14 min audio) ─────────────────────────────────
// Shared press-and-drag handling for the seek bar and volume bar — pointer
// capture means dragging keeps tracking even if the cursor slips outside the
// thin bar, and onChange fires continuously while held, not just on click.
function useDragBar(onChange) {
  const dragging = useRef(false);
  const computePct = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return clamp((e.clientX - rect.left) / rect.width, 0, 1);
  };
  return {
    onPointerDown: (e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); onChange(computePct(e)); },
    onPointerMove: (e) => { if (dragging.current) onChange(computePct(e)); },
    onPointerUp: () => { dragging.current = false; },
  };
}

function MeditationCard({ open, onToggle }) {
  const audioRef = useRef(null);
  const lastTimeRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => { setCurTime(a.currentTime); lastTimeRef.current = a.currentTime; };
    const onMeta = () => setDuration(a.duration || 0);
    const onEnd = () => setPlaying(false);
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("loadedmetadata", onMeta);
    a.addEventListener("durationchange", onMeta);
    a.addEventListener("ended", onEnd);
    return () => { a.removeEventListener("timeupdate", onTime); a.removeEventListener("loadedmetadata", onMeta); a.removeEventListener("durationchange", onMeta); a.removeEventListener("ended", onEnd); };
  }, [open]);

  useEffect(() => { const a = audioRef.current; if (a) { a.volume = volume; a.muted = muted; } }, [volume, muted, open]);

  // Live duration from the element itself (falls back to state) — avoids a
  // window where state hasn't caught up yet but the element already knows it.
  const liveDuration = () => { const a = audioRef.current; return a && isFinite(a.duration) && a.duration > 0 ? a.duration : duration; };

  // Some browsers (iOS Safari especially) defer actually loading audio data
  // until play() is called, and can silently drop a seek performed before
  // that — snapping back to 0 once real playback/buffering starts, even if
  // the seek looked like it worked. This re-checks a few times shortly after
  // any seek or play and re-applies the intended position if it drifted.
  const guardTime = (t) => {
    [120, 400, 900].forEach(delay => {
      setTimeout(() => {
        const a = audioRef.current;
        if (a && Math.abs(a.currentTime - t) > 1.5) { a.currentTime = t; setCurTime(t); lastTimeRef.current = t; }
      }, delay);
    });
  };
  const seekTo = (time) => {
    const a = audioRef.current; if (!a) return;
    const dur = liveDuration();
    const t = dur ? clamp(time, 0, dur) : Math.max(0, time);
    a.currentTime = t;
    setCurTime(t); // update immediately instead of waiting on the next timeupdate tick
    lastTimeRef.current = t;
    guardTime(t);
  };

  const toggle = () => {
    const a = audioRef.current; if (!a) return;
    if (playing) { a.pause(); setPlaying(false); return; }
    const target = lastTimeRef.current;
    a.play();
    setPlaying(true);
    guardTime(target); // re-assert position in case play() itself resets it
  };
  const restart = () => { seekTo(0); const a = audioRef.current; if (a && !playing) { a.play(); setPlaying(true); } };
  const seekDrag = useDragBar(pct => seekTo(pct * liveDuration()));
  const volumeDrag = useDragBar(pct => { setVolume(pct); if (pct > 0) setMuted(false); });

  const fmtT = (s) => { if (!isFinite(s)) return "0:00"; const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m}:${String(r).padStart(2, "0")}`; };
  const pct = duration ? (curTime / duration) * 100 : 0;
  const effVolume = muted ? 0 : volume;

  return (
    <PrepCard icon={<NavIcon name="preparation" size={19} />} title="Guided Meditation" subtitle="14 minutes · sit back, put in headphones, and let it run."
      open={open} onToggle={onToggle} done={false} doneLabel="">
      <audio ref={audioRef} src={meditationAudio} preload="auto" />
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", padding: "8px 0 4px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, marginBottom: 22 }}>
          <div style={{
            width: 108, height: 108, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
            background: `radial-gradient(circle, ${C.accentDim}, transparent 70%)`,
            border: `2px solid ${C.accent}55`, transition: "transform 3s ease-in-out",
            transform: playing ? "scale(1.06)" : "scale(1)", flexShrink: 0,
          }}>
            <button onClick={toggle} style={{ width: 64, height: 64, borderRadius: "50%", background: C.accent, border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "#000" }}>
              {playing ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: 3 }}><path d="M7 4.5v15l13-7.5z" /></svg>
              )}
            </button>
          </div>
        </div>

        <div style={{ width: "100%", maxWidth: 380 }}>
          <div {...seekDrag} style={{ height: 14, display: "flex", alignItems: "center", cursor: "pointer", position: "relative", touchAction: "none" }}>
            <div style={{ height: 6, borderRadius: 3, background: C.border, width: "100%", position: "relative" }}>
              <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${pct}%`, background: C.accent, borderRadius: 3 }} />
            </div>
            <div style={{ position: "absolute", left: `${pct}%`, top: "50%", transform: "translate(-50%, -50%)", width: 15, height: 15, borderRadius: "50%", background: C.accent, boxShadow: `0 0 0 3px ${C.bg}` }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, marginBottom: 18, fontSize: 11.5, color: C.textDim, fontVariantNumeric: "tabular-nums" }}>
            <span>{fmtT(curTime)}</span>
            <span>{duration ? fmtT(duration) : "14:00"}</span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <button onClick={restart} title="Restart" style={{ background: "none", border: "none", color: C.textMuted, cursor: "pointer", display: "flex", alignItems: "center", flexShrink: 0 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></svg>
            </button>
            <button onClick={() => setMuted(m => !m)} title={muted ? "Unmute" : "Mute"} style={{ background: "none", border: "none", color: C.textMuted, cursor: "pointer", display: "flex", alignItems: "center", flexShrink: 0 }}>
              {effVolume === 0 ? (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5Z" /><path d="m17 9 5 6M22 9l-5 6" /></svg>
              ) : (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5Z" /><path d="M16 8.5a5 5 0 0 1 0 7M19 5.5a9 9 0 0 1 0 13" /></svg>
              )}
            </button>
            <div {...volumeDrag} style={{ flex: 1, height: 14, display: "flex", alignItems: "center", cursor: "pointer", position: "relative", touchAction: "none" }}>
              <div style={{ height: 5, borderRadius: 3, background: C.border, width: "100%", position: "relative" }}>
                <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${effVolume * 100}%`, background: C.textMuted, borderRadius: 3 }} />
              </div>
              <div style={{ position: "absolute", left: `${effVolume * 100}%`, top: "50%", transform: "translate(-50%, -50%)", width: 13, height: 13, borderRadius: "50%", background: C.textMuted, boxShadow: `0 0 0 3px ${C.bg}` }} />
            </div>
          </div>
        </div>
      </div>
    </PrepCard>
  );
}

// Full page (Sidebar → "Preparation") — three independent cards instead of a
// single linear wizard: Preparation (mindset affirmations), Box Breathing,
// and Guided Meditation. Each opens/closes on its own; completing the
// Preparation card also marks today's ritual done (clears the sidebar dot).
function PreparationPage({ state, dispatch }) {
  const ritualKey = ritualKeyFor(new Date());
  const ritualDone = !!state.ritualLog?.[ritualKey];
  const [openCard, setOpenCard] = useState("prep");

  const toggle = (id) => setOpenCard(c => c === id ? null : id);
  const finishPrep = () => {
    dispatch({ type: "COMPLETE_RITUAL", key: ritualKey, intention: "My trade, or no trade. I will plan the trade and trade the plan." });
    setOpenCard(null);
  };
  const skipPrep = () => {
    dispatch({ type: "COMPLETE_RITUAL", key: ritualKey, intention: "", skipped: true });
    setOpenCard(null);
  };

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: "40px 20px" }}>
      <div style={{ maxWidth: 640, margin: "0 auto" }}>
        <div style={{ textAlign: "center", marginBottom: 28 }}>
          <div style={{ display: "inline-flex", width: 56, height: 56, borderRadius: 16, background: C.accentDim, border: `1px solid ${C.accent}40`, alignItems: "center", justifyContent: "center", marginBottom: 16 }}>
            <NavIcon name="preparation" size={26} color={C.accent} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 800 }}>Pre-Session Preparation</div>
          <div style={{ fontSize: 13, color: C.textMuted, marginTop: 8, lineHeight: 1.6, maxWidth: 460, marginLeft: "auto", marginRight: "auto" }}>
            Three short practices. Run any of them before any session, as many times as you want.
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <AffirmationsCard state={state} dispatch={dispatch} open={openCard === "prep"} onToggle={() => toggle("prep")} onSkip={skipPrep} done={ritualDone && openCard !== "prep"} onDone={finishPrep} />
          <BoxBreathingCard open={openCard === "breathe"} onToggle={() => toggle("breathe")} />
          <MeditationCard open={openCard === "meditate"} onToggle={() => toggle("meditate")} />
        </div>
      </div>
    </div>
  );
}

// ─── ECONOMIC CALENDAR / NEWS ────────────────────────────────────────────────
// Embeds TradingView's free Economic Calendar widget (no API key needed) —
// filtered to the impact levels traders care about (CPI, FOMC, NFP, PPI, rate
// decisions, etc). The widget renders in a cross-origin iframe, so its event
// rows always use TradingView's own dark/light palette — that part can't be
// recolored to the brand green. Everything around it (header, filter pills,
// legend, frame, loading state) is fully themed to match the rest of the app.
const NEWS_IMPACT_OPTIONS = [
  { id: "high", label: "High Only", value: "1" },
  { id: "highmed", label: "High + Medium", value: "0,1" },
  { id: "all", label: "All", value: "-1,0,1" },
];
const NEWS_REGION_OPTIONS = [
  { id: "major", label: "Major Economies", value: "us,eu,gb,jp,ca,au,cn,de,fr,ch,nz" },
  { id: "us", label: "US Only", value: "us" },
  { id: "all", label: "All Countries", value: "" },
];
function EconomicCalendarPage({ state }) {
  const containerRef = useRef(null);
  const [loaded, setLoaded] = useState(false);
  const [impact, setImpact] = useState("highmed");
  const [region, setRegion] = useState("major");
  const mode = state.theme?.mode === "day" ? "light" : "dark";

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setLoaded(false);
    el.innerHTML = "";
    const widgetDiv = document.createElement("div");
    widgetDiv.className = "tradingview-widget-container__widget";
    el.appendChild(widgetDiv);
    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/external-embedding/embed-widget-events.js";
    script.type = "text/javascript";
    script.async = true;
    script.onload = () => setLoaded(true);
    script.innerHTML = JSON.stringify({
      colorTheme: mode,
      isTransparent: true,
      width: "100%",
      height: "680",
      locale: "en",
      importanceFilter: NEWS_IMPACT_OPTIONS.find(o => o.id === impact)?.value || "0,1",
      countryFilter: NEWS_REGION_OPTIONS.find(o => o.id === region)?.value || "",
    });
    el.appendChild(script);
    // The script itself loads fast; the iframe it injects takes a beat longer,
    // so also clear the skeleton on a short timer as a fallback.
    const t = setTimeout(() => setLoaded(true), 1800);
    return () => clearTimeout(t);
  }, [mode, impact, region]);

  const PillGroup = ({ options, active, onChange }) => (
    <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 4 }}>
      {options.map(o => (
        <button key={o.id} onClick={() => onChange(o.id)} style={{
          padding: "7px 14px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 700, whiteSpace: "nowrap",
          background: active === o.id ? C.accent : "transparent", color: active === o.id ? "#000" : C.textMuted,
        }}>{o.label}</button>
      ))}
    </div>
  );

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Economic Calendar" subtitle="High and medium-impact news — CPI, FOMC, NFP, PPI, rate decisions, and more." actions={
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <PillGroup options={NEWS_IMPACT_OPTIONS} active={impact} onChange={setImpact} />
          <PillGroup options={NEWS_REGION_OPTIONS} active={region} onChange={setRegion} />
        </div>
      } />

      <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMuted }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: C.red, boxShadow: `0 0 6px ${C.red}` }} /> High Impact</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMuted }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: C.yellow, boxShadow: `0 0 6px ${C.yellow}` }} /> Medium Impact</div>
        <div style={{ flex: 1 }} />
        <div style={{ fontSize: 11.5, color: C.textDim }}>Live data via TradingView · times shown in your local timezone</div>
      </div>

      <div style={{ position: "relative", borderRadius: 20, border: `1px solid ${C.accent}40`, boxShadow: `0 0 0 1px ${C.border}, 0 0 30px ${C.accent}14`, padding: 14, background: C.surface, minHeight: 700 }}>
        {!loaded && (
          <div style={{ position: "absolute", inset: 14, display: "flex", alignItems: "center", justifyContent: "center", background: C.surface, borderRadius: 12, zIndex: 2 }}>
            <SpadeLoader label="Loading economic calendar…" />
          </div>
        )}
        <div ref={containerRef} className="tradingview-widget-container" style={{ minHeight: 680 }} />
      </div>
    </div>
  );
}

// ─── MARKET HOURS (forex session time zone converter) ───────────────────────
// Fixed nominal UTC offsets — not DST-adjusted. Exact DST timing varies by
// region/season and this is an illustrative session guide (matching how most
// "session clock" tools work), not a precision timing system.
const TZ_OPTIONS = [
  { id: "local", label: "Local Time", offset: null },
  { id: "utc", label: "UTC", offset: 0 },
  { id: "la", label: "Los Angeles (GMT-8)", offset: -8 },
  { id: "chicago", label: "Chicago (GMT-6)", offset: -6 },
  { id: "ny", label: "New York (GMT-5)", offset: -5 },
  { id: "toronto", label: "Toronto (GMT-5)", offset: -5 },
  { id: "london", label: "London (GMT+0)", offset: 0 },
  { id: "frankfurt", label: "Frankfurt (GMT+1)", offset: 1 },
  { id: "johannesburg", label: "Johannesburg (GMT+2)", offset: 2 },
  { id: "moscow", label: "Moscow (GMT+3)", offset: 3 },
  { id: "dubai", label: "Dubai (GMT+4)", offset: 4 },
  { id: "karachi", label: "Karachi (GMT+5)", offset: 5 },
  { id: "mumbai", label: "Mumbai (GMT+5:30)", offset: 5.5 },
  { id: "dhaka", label: "Dhaka (GMT+6)", offset: 6 },
  { id: "bangkok", label: "Bangkok (GMT+7)", offset: 7 },
  { id: "singapore", label: "Singapore (GMT+8)", offset: 8 },
  { id: "hongkong", label: "Hong Kong (GMT+8)", offset: 8 },
  { id: "tokyo", label: "Tokyo (GMT+9)", offset: 9 },
  { id: "sydney", label: "Sydney (GMT+10)", offset: 10 },
  { id: "auckland", label: "Auckland (GMT+12)", offset: 12 },
];
// The 4 major forex sessions. Hours below are set from the user's own
// stated local session times (UTC+5): Sydney 2am-11am, Tokyo 5am-2pm,
// London 12pm-9pm, New York 5pm-2am — converted to UTC by subtracting 5h.
const FX_SESSIONS = [
  { id: "sydney", label: "Sydney", ownOffset: 10, startUTC: 21, endUTC: 6, color: "#00E5FF" },
  { id: "tokyo", label: "Tokyo", ownOffset: 9, startUTC: 0, endUTC: 9, color: "#B026FF" },
  { id: "london", label: "London", ownOffset: 0, startUTC: 7, endUTC: 16, color: "#38bdf8" },
  { id: "newyork", label: "New York", ownOffset: -5, startUTC: 12, endUTC: 21, color: "#A1E503" },
];
function fxSessionOpenAt(session, utcHour) {
  const { startUTC: s, endUTC: e } = session;
  return s < e ? (utcHour >= s && utcHour < e) : (utcHour >= s || utcHour < e);
}
// Splits a session's UTC range into 1-2 [startPct,widthPct] bars on a 24h
// timeline in the display timezone, handling the wrap when shifting the
// range by an offset pushes it across the display day's midnight.
function fxSessionBars(session, displayOffset) {
  const shift = (h) => ((h + displayOffset) % 24 + 24) % 24;
  const start = shift(session.startUTC), end = shift(session.endUTC);
  if (end <= start) return [
    { startPct: (start / 24) * 100, widthPct: ((24 - start) / 24) * 100 },
    { startPct: 0, widthPct: (end / 24) * 100 },
  ];
  return [{ startPct: (start / 24) * 100, widthPct: ((end - start) / 24) * 100 }];
}
// A big 24-hour analog "session clock" for the Market Hours page: a ring
// divided into colored wedges — one per TRADING_SESSIONS band (Sydney,
// Asia, Pre-London, London, Pre-New York, NY Open, NYSE, New York) — with a
// hand pointing at the current time. The ring's hour positions follow
// whichever timezone the page's selector is set to; which session is
// "live" is a real moment in time and doesn't depend on that choice.
function polarPoint(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}
function ringWedgePath(cx, cy, rOuter, rInner, startAngle, endAngle) {
  const large = endAngle - startAngle > 180 ? 1 : 0;
  const [x1, y1] = polarPoint(cx, cy, rOuter, startAngle);
  const [x2, y2] = polarPoint(cx, cy, rOuter, endAngle);
  const [x3, y3] = polarPoint(cx, cy, rInner, endAngle);
  const [x4, y4] = polarPoint(cx, cy, rInner, startAngle);
  return `M ${x1} ${y1} A ${rOuter} ${rOuter} 0 ${large} 1 ${x2} ${y2} L ${x3} ${y3} A ${rInner} ${rInner} 0 ${large} 0 ${x4} ${y4} Z`;
}
// Splits a UTC start-to-end band into 1-2 [startHour,endHour] pieces once
// shifted into display-local hours, for the case where the shift pushes the
// band across the display's own midnight.
function bandLocalSegments(start, end, offset) {
  const s = ((start + offset) % 24 + 24) % 24;
  const e = ((end + offset) % 24 + 24) % 24;
  if (e > s) return [[s, e]];
  return [[s, 24], [0, e]];
}
function fmtClockTick(h) {
  const period = h < 12 ? "am" : "pm";
  const label = h % 12 === 0 ? 12 : h % 12;
  return `${label}${period}`;
}
function SessionClockFace({ now, displayOffset, tzLabel }) {
  const size = 300, cx = size / 2, cy = size / 2, rOuter = 130, rInner = 96, rHand = 78;
  const hourToAngle = (h) => (h / 24) * 360 - 90; // 0 (midnight, local) at top, clockwise

  const localHourNow = (((now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600) + displayOffset) % 24 + 24) % 24;
  const handAngle = hourToAngle(localHourNow);
  const [hx, hy] = polarPoint(cx, cy, rHand, handAngle);

  const activeSession = getTradingSession(now);
  const timeLabel = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 28, alignItems: "center", justifyContent: "center" }}>
      <div style={{ position: "relative", flexShrink: 0 }}>
        <svg viewBox={`0 0 ${size} ${size}`} width={280} height={280}>
          <circle cx={cx} cy={cy} r={rOuter + 6} fill="none" stroke={C.border} strokeWidth="1" />
          {TRADING_SESSIONS.flatMap((s, si) =>
            bandLocalSegments(s.start, s.end, displayOffset).map(([segStart, segEnd], i) => (
              <path key={`${si}-${i}`} d={ringWedgePath(cx, cy, rOuter, rInner, hourToAngle(segStart), hourToAngle(segEnd))}
                fill={s.color} opacity={activeSession.label === s.label ? 0.95 : 0.4} stroke={C.bg} strokeWidth="1.5" />
            ))
          )}
          {Array.from({ length: 8 }, (_, i) => i * 3).map(h => {
            const [tx, ty] = polarPoint(cx, cy, rOuter + 18, hourToAngle(h));
            return <text key={h} x={tx} y={ty} textAnchor="middle" dominantBaseline="middle" fontSize="10.5" fontWeight="700" fill={C.textDim}>{fmtClockTick(h)}</text>;
          })}
          <circle cx={cx} cy={cy} r={rInner - 10} fill={C.surface} stroke={C.border} strokeWidth="1" />
          <line x1={cx} y1={cy} x2={hx} y2={hy} stroke={C.accent} strokeWidth="3" strokeLinecap="round" style={{ filter: `drop-shadow(0 0 4px ${C.accent}aa)` }} />
          <circle cx={cx} cy={cy} r="5" fill={C.accent} />
          <text x={cx} y={cy - 14} textAnchor="middle" fontSize="20" fontWeight="800" fill={C.text} className="mono">{timeLabel}</text>
          <text x={cx} y={cy + 8} textAnchor="middle" fontSize="12" fontWeight="800" fill={activeSession.color}>{activeSession.label}</text>
          <text x={cx} y={cy + 24} textAnchor="middle" fontSize="9" fontWeight="600" fill={C.textDim}>{tzLabel}</text>
        </svg>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 200 }}>
        {TRADING_SESSIONS.map(s => {
          const isNow = activeSession.label === s.label;
          const localStart = ((s.start + displayOffset) % 24 + 24) % 24;
          const localEnd = ((s.end + displayOffset) % 24 + 24) % 24;
          const fmtT = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); const d = new Date(); d.setHours(hh, mm, 0, 0); return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }); };
          return (
            <div key={s.label} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 10px", borderRadius: 8, background: isNow ? s.color + "1c" : "transparent", border: `1px solid ${isNow ? s.color + "55" : "transparent"}` }}>
              <span style={{ width: 10, height: 10, borderRadius: "50%", background: s.color, flexShrink: 0, boxShadow: isNow ? `0 0 8px ${s.color}` : "none" }} />
              <span style={{ fontSize: 12.5, fontWeight: isNow ? 800 : 600, color: isNow ? C.text : C.textMuted, flex: 1 }}>{s.label}</span>
              <span className="mono" style={{ fontSize: 11, color: C.textDim, whiteSpace: "nowrap" }}>{fmtT(localStart)}–{fmtT(localEnd)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
function MarketHoursPage({ state }) {
  const [now, setNow] = useState(new Date());
  const [tz, setTz] = useState("local");
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(id); }, []);

  const browserOffset = -now.getTimezoneOffset() / 60;
  const opt = TZ_OPTIONS.find(o => o.id === tz) || TZ_OPTIONS[0];
  const displayOffset = opt.offset === null ? browserOffset : opt.offset;

  const utcHourNow = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
  const nowPct = (((utcHourNow + displayOffset) % 24 + 24) % 24) / 24 * 100;
  const displayDate = new Date(now.getTime() + displayOffset * 3600000 + now.getTimezoneOffset() * 60000);
  const nowLabel = displayDate.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  const nowWeekday = displayDate.toLocaleDateString("en-US", { weekday: "short" });

  const openCount = FX_SESSIONS.filter(s => fxSessionOpenAt(s, utcHourNow)).length;
  const activity = openCount >= 2 ? "High" : openCount === 1 ? "Medium" : "Low";
  const activityColor = openCount >= 2 ? C.accent : openCount === 1 ? C.yellow : C.textDim;

  // Session-overlap count across the 24h display timeline, used for the
  // activity chart — a real computed signal (how many sessions are open at
  // each hour), not fabricated volume data.
  const activityPoints = Array.from({ length: 25 }, (_, i) => {
    const displayH = i;
    const utcH = ((displayH - displayOffset) % 24 + 24) % 24;
    return FX_SESSIONS.filter(s => fxSessionOpenAt(s, utcH)).length;
  });
  const maxA = Math.max(1, ...activityPoints);
  const chartW = 960, chartH = 60;
  const pathPts = activityPoints.map((v, i) => [((i / 24) * chartW), chartH - (v / maxA) * (chartH - 8) - 4]);
  const linePath = pathPts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${chartW},${chartH} L0,${chartH} Z`;

  const hourMarks = Array.from({ length: 12 }, (_, i) => i * 2);

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Market Hours" subtitle="See when the major forex sessions are open, overlapping, and when activity tends to be highest." actions={
        <select value={tz} onChange={e => setTz(e.target.value)} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, color: C.text, padding: "10px 14px", fontSize: 13, fontWeight: 700, outline: "none", cursor: "pointer" }}>
          {TZ_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      } />

      <Card style={{ marginBottom: 18 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: C.text, marginBottom: 4 }}>Live Session Clock</div>
        <div style={{ fontSize: 11.5, color: C.textMuted, marginBottom: 18 }}>Where the day stands right now across Sydney, Asia, London, and New York's trading windows.</div>
        <SessionClockFace now={now} displayOffset={displayOffset} tzLabel={opt.label} />
      </Card>

      <Card style={{ overflow: "visible" }}>
        {/* Hour ruler + now marker */}
        <div style={{ display: "flex", marginBottom: 4 }}>
          <div style={{ width: 180, flexShrink: 0 }} />
          <div style={{ flex: 1, position: "relative", height: 34 }}>
            <div style={{ position: "absolute", left: nowPct + "%", top: 0, transform: "translateX(-50%)", zIndex: 3, whiteSpace: "nowrap", textAlign: "center" }}>
              <div style={{ background: C.accent, color: "#000", fontSize: 11, fontWeight: 800, padding: "4px 9px", borderRadius: 8, boxShadow: `0 0 12px ${C.accent}88` }}>{nowLabel}</div>
              <div style={{ fontSize: 9, color: C.textDim, marginTop: 2 }}>{nowWeekday}</div>
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
          <div style={{ width: 180, flexShrink: 0, display: "flex", justifyContent: "center", color: C.yellow }}><NavIcon name="sun" size={13} /></div>
          <div style={{ flex: 1, position: "relative", height: 14 }}>
            {hourMarks.map(h => (
              <div key={h} style={{ position: "absolute", left: `${(h / 24) * 100}%`, transform: "translateX(-50%)", fontSize: 9.5, color: C.textDim, whiteSpace: "nowrap" }}>{h}</div>
            ))}
            <div style={{ position: "absolute", right: -18, top: -1, color: C.blue }}><NavIcon name="moon" size={12} /></div>
          </div>
        </div>

        {/* Now vertical line + session rows */}
        <div style={{ position: "relative" }}>
          <div style={{ position: "absolute", left: `calc(180px + (100% - 180px) * ${nowPct / 100})`, top: 0, bottom: 0, width: 2, background: C.accent, opacity: 0.5, zIndex: 1 }} />
          {FX_SESSIONS.map(s => {
            const localNow = new Date(now.getTime() + s.ownOffset * 3600000 + now.getTimezoneOffset() * 60000);
            const open = fxSessionOpenAt(s, utcHourNow);
            return (
              <div key={s.id} style={{ display: "flex", alignItems: "center", padding: "12px 0", borderTop: `1px solid ${C.border}` }}>
                <div style={{ width: 180, flexShrink: 0, paddingRight: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}>
                    <span style={{ width: 9, height: 9, borderRadius: "50%", background: s.color, flexShrink: 0 }} />
                    <span style={{ fontWeight: 800, fontSize: 14 }}>{s.label}</span>
                  </div>
                  <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{localNow.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}</div>
                  <div style={{ fontSize: 10.5, color: C.textDim }}>{localNow.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" })} · UTC{s.ownOffset >= 0 ? "+" : ""}{s.ownOffset}</div>
                </div>
                <div style={{ flex: 1, position: "relative" }}>
                  <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.5, color: open ? s.color : C.textDim, marginBottom: 6 }}>{s.label.toUpperCase()} SESSION {open ? "OPEN" : "CLOSED"}</div>
                  <div style={{ position: "relative", height: 26, background: C.bg, borderRadius: 6, overflow: "hidden" }}>
                    {fxSessionBars(s, displayOffset).map((b, i) => (
                      <div key={i} style={{ position: "absolute", left: `${b.startPct}%`, width: `${b.widthPct}%`, top: 0, bottom: 0, background: s.color, opacity: open ? 0.9 : 0.35, borderRadius: 4 }} />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card style={{ marginTop: 18 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>Session activity right now: <span style={{ color: activityColor }}>{activity}</span></div>
            <div style={{ fontSize: 11.5, color: C.textDim, marginTop: 2 }}>Estimated from how many major sessions overlap at each hour — not live tick-volume data.</div>
          </div>
          <Badge color={activityColor}>{openCount} of 4 sessions open</Badge>
        </div>
        <svg viewBox={`0 0 ${chartW} ${chartH}`} width="100%" height={chartH} preserveAspectRatio="none" style={{ display: "block" }}>
          <path d={areaPath} fill={C.accent} opacity="0.12" />
          <path d={linePath} fill="none" stroke={C.accent} strokeWidth="2" />
          <line x1={(nowPct / 100) * chartW} y1="0" x2={(nowPct / 100) * chartW} y2={chartH} stroke={C.accent} strokeWidth="1.5" opacity="0.6" />
          <circle cx={(nowPct / 100) * chartW} cy={chartH - (openCount / maxA) * (chartH - 8) - 4} r="4.5" fill={C.accent} stroke={C.bg} strokeWidth="2" />
        </svg>
      </Card>
    </div>
  );
}

// ─── LIVE SESSION CLOCK (header) ─────────────────────────────────────────────
// User-defined session bands, given in local UTC+5 and converted to UTC
// here (UTC = local - 5) so they work regardless of the viewer's own
// timezone. Order matters — first match wins. Contiguous, no gaps/overlap:
//   Sydney        2:00–4:59am  local -> 21:00–24:00 UTC
//   Asia          5:00–10:59am local -> 00:00–06:00 UTC
//   Pre-London   11:00–11:59am local -> 06:00–07:00 UTC
//   London       12:00–3:59pm  local -> 07:00–11:00 UTC
//   Pre-New York  4:00–4:59pm  local -> 11:00–12:00 UTC
//   NY Open       5:00–6:29pm  local -> 12:00–13:30 UTC
//   NYSE          6:30–7:59pm  local -> 13:30–15:00 UTC
//   New York      8:00pm–2am   local -> 15:00–21:00 UTC
const TRADING_SESSIONS =  [
  { label: "Asia",          start: 0,    end: 6,    color: "#38bdf8" },
  { label: "Pre-London",    start: 6,    end: 7,    color: C.yellow },
  { label: "London",        start: 7,    end: 11,   color: C.purple },
  { label: "Pre-New York",  start: 11,   end: 12,   color: "#ff8844" },
  { label: "NY Open",       start: 12,   end: 13.5, color: C.accent },
  { label: "NYSE",          start: 13.5, end: 15,   color: C.accent2 },
  { label: "New York",      start: 15,   end: 21,   color: C.red },
  { label: "Sydney",        start: 21,   end: 24,   color: C.blue },
];
function getTradingSession(date) {
  const h = date.getUTCHours();
  return TRADING_SESSIONS.find(s => h >= s.start && h < s.end) || TRADING_SESSIONS[0];
}

function LiveSessionClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const session = getTradingSession(now);
  const idx = TRADING_SESSIONS.indexOf(session);
  const next = TRADING_SESSIONS[(idx + 1) % TRADING_SESSIONS.length];
  const utcH = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
  const span = (session.end - session.start + 24) % 24 || 24;
  const into = (utcH - session.start + 24) % 24;
  const progress = clamp(into / span, 0, 1);
  const hoursLeft = Math.max(0, span - into);
  const hL = Math.floor(hoursLeft), mL = Math.round((hoursLeft - hL) * 60);
  const countdown = hL > 0 ? `${hL}h ${mL}m` : `${mL}m`;

  const timeStr = now.toLocaleTimeString("en-US", { hour12: false });
  const dateStr = now.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" }).toUpperCase();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 12, padding: "8px 14px", flexShrink: 0, minWidth: 200 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <span style={{ position: "relative", width: 7, height: 7, borderRadius: "50%", background: session.color, color: session.color, flexShrink: 0, animation: "livePulse 2s ease-out infinite" }} />
        <span className="mono" style={{ fontSize: 16, fontWeight: 800, color: C.text, fontVariantNumeric: "tabular-nums", letterSpacing: 0.3 }}>{timeStr}</span>
        <span style={{ fontSize: 9.5, color: C.textDim, fontWeight: 700, letterSpacing: 0.5, marginLeft: "auto" }}>{dateStr}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 800, color: session.color, whiteSpace: "nowrap" }}>{session.label}</span>
        <div style={{ flex: 1, height: 4, borderRadius: 2, background: C.border, overflow: "hidden" }}>
          <div style={{ width: `${progress * 100}%`, height: "100%", background: session.color, borderRadius: 2, transition: "width 1s linear" }} />
        </div>
        <span title={`Next: ${next.label}`} style={{ fontSize: 9.5, color: C.textDim, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{countdown} left</span>
      </div>
    </div>
  );
}



// ─── TOP HEADER (account switcher · add trade · settings · session) ────────
// ─── SYNC STATUS BADGE (Supabase save state) ─────────────────────────────────
function SyncBadge({ status }) {
  const map = {
    saved:   { text: "✓ Saved",               color: C.accent },
    pending: { text: "⋯ Saving…",              color: C.blue },
    saving:  { text: "⋯ Saving…",              color: C.blue },
    error:   { text: "⚠ Offline — will retry", color: C.red },
    blocked: { text: "⛔ Save blocked (safe)",  color: C.red },
  };
  const s = map[status] || map.saved;
  return <span title="Cloud sync status" style={{ fontSize: 11, fontWeight: 700, color: s.color, whiteSpace: "nowrap", flexShrink: 0 }}>{s.text}</span>;
}

// Compact header toggle — shows the icon for the mode you're currently in
// (moon = Night, sun = Day); one click flips it. Lives where the $/% P&L
// toggle used to sit; that control moved into Settings → Appearance.
function ThemeModeToggle({ state, dispatch }) {
  const mode = state.theme?.mode || "night";
  const toggle = () => dispatch({ type: "SET_THEME", theme: { mode: mode === "day" ? "night" : "day" } });
  return (
    <button title={mode === "day" ? "Switch to Night mode" : "Switch to Day mode"} onClick={toggle}
      style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: C.accent, width: 34, height: 34, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <NavIcon name={mode === "day" ? "sun" : "moon"} size={16} />
    </button>
  );
}

function TopHeader({ state, dispatch, setPage, page, syncStatus }) {
  const { currentUser, accounts, activeAccount } = state;
  const [userOpen, setUserOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [newAccName, setNewAccName] = useState("");
  const [newAccType, setNewAccType] = useState("Funded");
  const [newAccColor, setNewAccColor] = useState(ACCOUNT_COLORS[0]);
  const activeAccountObj = accounts.find(a => a.id === activeAccount);
  const activeAccountLabel = activeAccount === "all" ? "All Accounts" : (activeAccountObj?.name || "Account");
  const activeAccountColor = activeAccount === "all" ? C.textMuted : (activeAccountObj?.color || C.accent);

  const closeAccountMenu = () => { setAccountOpen(false); setAddingAccount(false); };
  const startAddAccount = () => {
    if (!canAddAccount(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); closeAccountMenu(); return; }
    setNewAccName(""); setNewAccType("Funded"); setNewAccColor(ACCOUNT_COLORS[accounts.length % ACCOUNT_COLORS.length]);
    setAddingAccount(true);
  };
  const saveNewAccount = () => {
    const name = newAccName.trim();
    if (!name) return;
    if (!canAddAccount(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); closeAccountMenu(); return; }
    const account = { id: `acc${Date.now()}`, name, type: newAccType, color: newAccColor };
    dispatch({ type: "ADD_ACCOUNT", account });
    dispatch({ type: "SET_ACTIVE_ACCOUNT", id: account.id });
    closeAccountMenu();
  };

  const currentNavLabel = (NAV.find(n => n.id === page)?.label) || (page === "import" ? "Import Trades" : page === "settings" ? "Settings" : "");
  const HeaderDivider = ({ className }) => <div className={className} style={{ width: 1, alignSelf: "stretch", background: C.border, margin: "0 2px", flexShrink: 0 }} />;

  return (
    <div className="desktop-header" style={{
      display: "flex", alignItems: "center", gap: 10, padding: "12px 20px",
      borderBottom: `1px solid ${C.border}`, background: C.sidebar, flexShrink: 0, position: "relative", zIndex: 30,
      boxShadow: `0 1px 0 ${C.accent}22`, minWidth: 0,
    }}>
      {/* Nav label + live session clock — least essential on tablet/laptop
          widths (the page body usually repeats the section name), so this
          whole group collapses first as space tightens. */}
      <div className="hdr-left" style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
        {currentNavLabel && (
          <div style={{ fontSize: 14, fontWeight: 800, color: C.text, whiteSpace: "nowrap", paddingRight: 4 }}>{currentNavLabel}</div>
        )}
        <HeaderDivider />
        <LiveSessionClock />
      </div>

      <div style={{ flex: 1, minWidth: 8 }} />

      <Btn small variant="tealOutline" onClick={() => openAddTrade(state, dispatch)}>+ Add Trade</Btn>

      {/* Account selector — switch between all accounts or a single account */}
      <div style={{ position: "relative" }}>
        <button onClick={() => setAccountOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 8, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: C.text, fontSize: 13, fontWeight: 600, padding: "8px 14px", cursor: "pointer", whiteSpace: "nowrap" }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: activeAccountColor, flexShrink: 0 }} />
          <span className="hdr-acct-label" style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activeAccountLabel}</span>
          <span style={{ fontSize: 9, color: C.textDim }}>▾</span>
        </button>
        {accountOpen && (
          <>
            <div onClick={closeAccountMenu} style={{ position: "fixed", inset: 0, zIndex: 39 }} />
            <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, minWidth: 240, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: 6, boxShadow: "0 12px 30px #000a", zIndex: 40, maxHeight: 420, overflowY: "auto" }}>
              <div onClick={() => { dispatch({ type: "SET_ACTIVE_ACCOUNT", id: "all" }); closeAccountMenu(); }} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, background: activeAccount === "all" ? C.accentDim : "transparent", color: activeAccount === "all" ? C.accent : C.text, fontWeight: activeAccount === "all" ? 700 : 400 }}>
                <span style={{ width: 7, height: 7, borderRadius: "50%", background: activeAccount === "all" ? C.accent : C.textDim }} /> All Accounts
              </div>
              {accounts.map(a => (
                <div key={a.id} onClick={() => { dispatch({ type: "SET_ACTIVE_ACCOUNT", id: a.id }); closeAccountMenu(); }} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, background: activeAccount === a.id ? a.color + "22" : "transparent", color: activeAccount === a.id ? a.color : C.text, fontWeight: activeAccount === a.id ? 700 : 400 }}>
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: a.color, flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</span>
                </div>
              ))}

              <div style={{ borderTop: `1px solid ${C.border}`, margin: "6px 2px 0" }} />

              {addingAccount ? (
                <div style={{ padding: "10px 8px 6px", display: "flex", flexDirection: "column", gap: 8 }} onClick={e => e.stopPropagation()}>
                  <input autoFocus value={newAccName} onChange={e => setNewAccName(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") saveNewAccount(); if (e.key === "Escape") setAddingAccount(false); }}
                    placeholder="Account name (e.g. FTMO 100K)" style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 7, color: C.text, padding: "8px 10px", fontSize: 13, outline: "none", width: "100%", boxSizing: "border-box" }} />
                  <select value={newAccType} onChange={e => setNewAccType(e.target.value)} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 7, color: C.text, padding: "8px 10px", fontSize: 13, outline: "none", cursor: "pointer" }}>
                    {["Funded", "Combine", "Live", "Demo"].map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "2px 2px 0" }}>
                    {ACCOUNT_COLORS.map(col => (
                      <div key={col} onClick={() => setNewAccColor(col)} style={{ width: 20, height: 20, borderRadius: "50%", background: col, cursor: "pointer", border: newAccColor === col ? "2px solid #fff" : "2px solid transparent", boxShadow: newAccColor === col ? `0 0 0 1px ${col}` : "none" }} />
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
                    <Btn small onClick={saveNewAccount} disabled={!newAccName.trim()} style={{ flex: 1, justifyContent: "center" }}>Add Account</Btn>
                    <Btn small variant="ghost" onClick={() => setAddingAccount(false)}>Cancel</Btn>
                  </div>
                </div>
              ) : (
                <div onClick={startAddAccount} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, color: C.accent, fontWeight: 700, marginTop: 2 }}>
                  <span style={{ width: 18, textAlign: "center", fontSize: 15, lineHeight: 1 }}>+</span> Add Account
                  {!canAddAccount(state) && <PlusBadge small />}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <ThemeModeToggle state={state} dispatch={dispatch} />

      <div className="hdr-sync">
        <SyncBadge status={syncStatus} />
      </div>

      <HeaderDivider />

      <button title="Settings" onClick={() => setPage("settings")} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: C.textMuted, width: 34, height: 34, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><NavIcon name="settings" size={15} /></button>

      <div className="hdr-contacts" style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <ContactCTA kind="mail" style={{ background: "transparent", border: "none", color: C.textMuted, padding: "8px 6px", fontWeight: 600 }} />
        <ContactCTA kind="instagram" style={{ background: "transparent", border: "none", color: C.accent, padding: "8px 6px" }} />
      </div>

      <HeaderDivider />

      {/* Session control */}
      <div style={{ position: "relative" }}>
        <button onClick={() => setUserOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 8, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: C.text, fontSize: 13, fontWeight: 600, padding: "6px 12px 6px 8px", cursor: "pointer" }}>
          <UserAvatar state={state} size={24} fontSize={12} />
          <span className="hdr-user-label" style={{ maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentUser?.name || "Account"}</span>
          <span style={{ fontSize: 9, color: C.textDim }}>▾</span>
        </button>
        {userOpen && (
          <>
            <div onClick={() => setUserOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 39 }} />
            <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, minWidth: 210, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: 6, boxShadow: "0 12px 30px #000a", zIndex: 40 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px 10px", borderBottom: `1px solid ${C.border}`, marginBottom: 6 }}>
                <UserAvatar state={state} size={36} fontSize={15} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentUser?.name}</div>
                  {state.userHandle && <div style={{ fontSize: 11.5, color: C.accent, fontWeight: 600 }}>@{state.userHandle}</div>}
                  <div style={{ fontSize: 11, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentUser?.email}</div>
                </div>
              </div>
              <div onClick={() => { setPage("settings"); setUserOpen(false); }} style={{ padding: "8px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, color: C.text, fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}><NavIcon name="settings" size={14} /> Settings</div>
              {currentUser && (
                <div onClick={async () => { await supabase.auth.signOut(); dispatch({ type: "LOGOUT" }); setUserOpen(false); }} style={{ padding: "8px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, color: C.red, fontWeight: 600 }}>⏻ Sign Out</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ─── FRIENDS (usernames, requests, red dot) ───────────────────────────────────
// Needs the tables from supabase/stage1_friends.sql. Everything here talks to
// Supabase with the signed-in user's own login, so the database rules decide
// who can see what.
function useIsNarrow(px = 760) {
  const [n, setN] = useState(() => typeof window !== "undefined" && window.innerWidth <= px);
  useEffect(() => {
    const f = () => setN(window.innerWidth <= px);
    window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, [px]);
  return n;
}

const MISSING_RE = /PGRST205|42P01|schema cache|relation "?[\w.]+"? does not exist/i;
const isMissingErr = (e) => MISSING_RE.test(`${e?.code || ""} ${e?.message || ""}`);
const IDLE_AWAY_MS = 5 * 60 * 1000;

function useFriends(userId, enabled) {
  const [d, setD] = useState({ loading: true, setupMissing: false, error: "", profile: null, rows: [], people: {} });
  const [msgs, setMsgs] = useState([]);
  const [chatReady, setChatReady] = useState(true);
  const [showStatus, setShowStatusState] = useState(true);
  const [statusMap, setStatusMap] = useState({});
  const [presence, setPresence] = useState({});
  const timer = useRef(null);
  const msgsRef = useRef([]);
  const showRef = useRef(true);
  msgsRef.current = msgs;
  showRef.current = showStatus;

  // Forget everything when the signed-in person changes (so one account never sees another's chat).
  useEffect(() => {
    setD({ loading: true, setupMissing: false, error: "", profile: null, rows: [], people: {} });
    setMsgs([]); setChatReady(true); setShowStatusState(true); setStatusMap({}); setPresence({});
  }, [userId, enabled]);

  const load = useCallback(async () => {
    if (!userId) return;
    const fail = (e) => {
      const missing = isMissingErr(e);
      setD(p => ({ ...p, loading: false, setupMissing: missing, error: missing ? "" : (e.message || "Could not load friends") }));
    };
    const pr = await supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle();
    if (pr.error) return fail(pr.error);
    const rq = await supabase.from("friend_requests").select("*").order("created_at", { ascending: false });
    if (rq.error) return fail(rq.error);
    const rows = rq.data || [];
    const ids = [...new Set(rows.map(r => (r.from_user === userId ? r.to_user : r.from_user)))];
    const people = {};
    if (ids.length) {
      const pp = await supabase.from("profiles").select("user_id, username, display_name, avatar_url").in("user_id", ids);
      (pp.data || []).forEach(p => { people[p.user_id] = p; });
    }
    setD({ loading: false, setupMissing: false, error: "", profile: pr.data || null, rows, people });
  }, [userId]);
  const loadSoon = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(load, 250); }, [load]);

  const loadMsgs = useCallback(async () => {
    if (!userId) return;
    const r = await supabase.from("messages").select("*").order("created_at", { ascending: false }).limit(1000);
    if (r.error) { if (isMissingErr(r.error)) setChatReady(false); return; }
    setChatReady(true);
    const now = Date.now();
    setMsgs((r.data || []).filter(m => new Date(m.expires_at).getTime() > now).reverse());
  }, [userId]);

  // Friends list + friend-request changes
  useEffect(() => {
    if (!enabled || !userId) return;
    load();
    const ch = supabase.channel(`friends-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "friend_requests" }, loadSoon)
      .subscribe();
    const onVis = () => { if (document.visibilityState === "visible") loadSoon(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearTimeout(timer.current); document.removeEventListener("visibilitychange", onVis); supabase.removeChannel(ch); };
  }, [enabled, userId, load, loadSoon]);

  // Messages: live updates, and the 12-hour clean-up
  useEffect(() => {
    if (!enabled || !userId) return;
    loadMsgs();
    const ch = supabase.channel(`chat-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, (p) => {
        if (p.eventType === "DELETE") { const id = p.old?.id; if (id) setMsgs(m => m.filter(x => x.id !== id)); return; }
        const row = p.new; if (!row?.id) return;
        setMsgs(m => {
          const i = m.findIndex(x => x.id === row.id);
          if (i >= 0) { const c = m.slice(); c[i] = row; return c; }
          return [...m, row].sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
        });
      })
      .subscribe((st) => { if (st === "SUBSCRIBED") loadMsgs(); });
    const onVis = () => { if (document.visibilityState === "visible") loadMsgs(); };
    document.addEventListener("visibilitychange", onVis);
    const drop = setInterval(() => {
      const now = Date.now();
      setMsgs(m => { const f = m.filter(x => new Date(x.expires_at).getTime() > now); return f.length === m.length ? m : f; });
    }, 15000);
    const purge = async () => {
      try {
        await supabase.rpc("purge_expired_messages");
        supabase.rpc("purge_call_signals").then(() => {}, () => {});
        const q = await supabase.rpc("voice_cleanup_list");
        const paths = Array.isArray(q.data) ? q.data.map(x => (typeof x === "string" ? x : Object.values(x || {})[0])).filter(Boolean) : [];
        if (paths.length) {
          await supabase.storage.from("voice-notes").remove(paths);
          await supabase.rpc("voice_cleanup_done", { p_paths: paths });
        }
      } catch (e) { /* best effort */ }
    };
    purge();
    const purgeTimer = setInterval(purge, 10 * 60 * 1000);
    return () => { document.removeEventListener("visibilitychange", onVis); clearInterval(drop); clearInterval(purgeTimer); supabase.removeChannel(ch); };
  }, [enabled, userId, loadMsgs]);

  const friendIds = useMemo(
    () => d.rows.filter(r => r.status === "accepted").map(r => (r.from_user === userId ? r.to_user : r.from_user)),
    [d.rows, userId]
  );
  const friendKey = friendIds.slice().sort().join(",");

  // Last seen (saved in the database) + my own on/off switch
  const loadStatus = useCallback(async () => {
    if (!userId) return;
    const me = await supabase.from("user_status").select("*").eq("user_id", userId).maybeSingle();
    if (me.error) return;
    if (me.data) setShowStatusState(me.data.show_status !== false);
    const ids = friendKey ? friendKey.split(",") : [];
    if (!ids.length) { setStatusMap({}); return; }
    const r = await supabase.from("user_status").select("*").in("user_id", ids);
    if (r.error) return;
    const m = {}; (r.data || []).forEach(x => { m[x.user_id] = x; });
    setStatusMap(m);
  }, [userId, friendKey]);

  useEffect(() => {
    if (!enabled || !userId) return;
    loadStatus();
    const t = setInterval(loadStatus, 2 * 60 * 1000);
    return () => clearInterval(t);
  }, [enabled, userId, loadStatus]);

  // Online / away: Realtime Presence. Only while "show my status" is on (it works both ways).
  useEffect(() => {
    if (!enabled || !userId || !showStatus) return;
    let alive = true;
    let lastActive = Date.now();
    const bump = () => { lastActive = Date.now(); };
    const evs = ["pointerdown", "keydown", "touchstart", "scroll"];
    evs.forEach(e => window.addEventListener(e, bump, { passive: true }));
    const stateNow = () => (document.visibilityState === "visible" && Date.now() - lastActive < IDLE_AWAY_MS ? "online" : "away");
    let last = "";
    let joined = false;
    const mine = supabase.channel(`presence-${userId}`, { config: { presence: { key: userId } } });
    const push = () => { if (!joined) return; const st = stateNow(); if (st !== last) { last = st; mine.track({ state: st }); } };
    mine.subscribe((st) => { if (st === "SUBSCRIBED") { joined = true; last = ""; push(); } });

    const beat = () => { supabase.from("user_status").upsert({ user_id: userId, last_seen_at: new Date().toISOString() }).then(() => {}, () => {}); };
    beat();
    const hb = setInterval(() => { push(); if (document.visibilityState === "visible") beat(); }, 30 * 1000);
    const onVis = () => { push(); beat(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", beat);

    const chans = [];
    const wasOn = {};
    friendKey.split(",").filter(Boolean).slice(0, 60).forEach(fid => {
      const ch = supabase.channel(`presence-${fid}`);
      ch.on("presence", { event: "sync" }, () => {
        if (!alive) return;
        const metas = Object.values(ch.presenceState()).flat();
        const st = !metas.length ? null : (metas.some(m => m.state === "online") ? "online" : "away");
        setPresence(p => (p[fid] === st ? p : { ...p, [fid]: st }));
        if (!st && wasOn[fid]) setTimeout(loadStatus, 1500);
        wasOn[fid] = !!st;
      }).subscribe();
      chans.push(ch);
    });
    return () => {
      alive = false;
      evs.forEach(e => window.removeEventListener(e, bump));
      clearInterval(hb);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", beat);
      supabase.removeChannel(mine);
      chans.forEach(c => supabase.removeChannel(c));
      setPresence({});
    };
  }, [enabled, userId, showStatus, friendKey, loadStatus]);

  const setShowStatus = useCallback(async (v) => {
    setShowStatusState(v);
    const { error } = await supabase.from("user_status").upsert({ user_id: userId, show_status: v, last_seen_at: v ? new Date().toISOString() : null });
    if (error) { setShowStatusState(!v); return { ok: false, error: error.message }; }
    return { ok: true };
  }, [userId]);

  const statusOf = useCallback((id) => {
    if (!showStatus) return null;
    if (presence[id]) return { state: presence[id] };
    const s = statusMap[id];
    if (s && s.show_status !== false && s.last_seen_at) return { state: "offline", lastSeen: s.last_seen_at };
    return null;
  }, [showStatus, presence, statusMap]);

  const sendMessage = useCallback(async (toId, body) => {
    const text = (body || "").trim();
    if (!text) return { ok: false, error: "Type a message first" };
    const { data, error } = await supabase.from("messages").insert({ receiver: toId, body: text }).select().single();
    if (error) return { ok: false, error: error.message };
    setMsgs(m => (m.some(x => x.id === data.id) ? m : [...m, data]));
    return { ok: true };
  }, []);

  const sendVoice = useCallback(async (toId, blob, secs) => {
    const mime = (blob.type || "audio/webm").split(";")[0];
    const ext = mime.includes("mp4") || mime.includes("aac") || mime.includes("m4a") ? "m4a" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : "webm";
    const id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const path = `${userId}/${id}.${ext}`;
    const up = await supabase.storage.from("voice-notes").upload(path, blob, { contentType: mime, cacheControl: "3600" });
    if (up.error) return { ok: false, error: /bucket not found/i.test(up.error.message) ? "Voice messages need a one-time setup (stage3_voice.sql)." : up.error.message };
    const { data, error } = await supabase.from("messages").insert({ receiver: toId, body: "🎤 Voice message", audio_path: path, audio_secs: Math.max(1, Math.min(61, Math.round(secs))) }).select().single();
    if (error) {
      await supabase.storage.from("voice-notes").remove([path]);
      return { ok: false, error: /audio_path|schema cache/i.test(error.message) ? "Voice messages need a one-time setup (stage3_voice.sql)." : error.message };
    }
    setMsgs(m => (m.some(x => x.id === data.id) ? m : [...m, data]));
    return { ok: true };
  }, [userId]);

  const markRead = useCallback(async (friendId) => {
    const has = msgsRef.current.some(m => m.sender === friendId && m.receiver === userId && !m.read_at);
    if (!has) return;
    const now = new Date().toISOString();
    setMsgs(m => m.map(x => (x.sender === friendId && x.receiver === userId && !x.read_at ? { ...x, read_at: now } : x)));
    await supabase.rpc("mark_chat_read", { p_friend: friendId });
  }, [userId]);

  const unreadBy = useMemo(() => {
    const o = {};
    msgs.forEach(m => { if (m.receiver === userId && !m.read_at) o[m.sender] = (o[m.sender] || 0) + 1; });
    return o;
  }, [msgs, userId]);
  const unreadTotal = Object.values(unreadBy).reduce((a, b) => a + b, 0);

  const incoming = d.rows.filter(r => r.to_user === userId && r.status === "pending");
  const unseenAccepts = d.rows.filter(r => r.from_user === userId && r.status === "accepted" && !r.seen_by_sender);
  return {
    ...d, reload: load, incoming, unseenAccepts,
    msgs, chatReady, sendMessage, sendVoice, markRead, unreadBy, unreadTotal,
    showStatus, setShowStatus, statusOf,
    badge: incoming.length + unseenAccepts.length + unreadTotal,
  };
}

// Avatar with a small status dot: green = online, yellow = away, none = offline/hidden.
function PresenceAvatar({ p, size = 40, state }) {
  const dot = state === "online" ? C.accent2 : state === "away" ? C.yellow : null;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <FriendAvatar p={p} size={size} />
      {dot && <span style={{ position: "absolute", right: -1, bottom: -1, width: Math.max(10, size * 0.28), height: Math.max(10, size * 0.28), borderRadius: "50%", background: dot, border: `2px solid ${C.surface}` }} />}
    </div>
  );
}

const fmtClock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dayLabel(t) {
  const d0 = new Date(t), n = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(n) - start(d0)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d0.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function statusLine(st) {
  if (!st) return "";
  if (st.state === "online") return "online";
  if (st.state === "away") return "away";
  const l = dayLabel(st.lastSeen);
  return `last seen ${l === "Today" ? "today" : l === "Yesterday" ? "yesterday" : "on " + l} at ${fmtClock(st.lastSeen)}`;
}

const fmtDur = (n) => `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, "0")}`;

// Plays one voice message. The audio link is created only when you tap play and stops working when the message expires.
function VoiceBubble({ m }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const play = async () => {
    setBusy(true); setErr("");
    const left = Math.floor((new Date(m.expires_at).getTime() - Date.now()) / 1000);
    if (left < 5) { setErr("This voice message has expired."); setBusy(false); return; }
    const { data, error } = await supabase.storage.from("voice-notes").createSignedUrl(m.audio_path, Math.min(left, 3600));
    if (error || !data?.signedUrl) setErr("Could not load the audio."); else setUrl(data.signedUrl);
    setBusy(false);
  };
  if (url) return <audio src={url} controls autoPlay preload="auto" style={{ height: 36, maxWidth: "100%", display: "block" }} />;
  return (
    <div>
      <button onClick={play} disabled={busy} style={{ display: "flex", alignItems: "center", gap: 10, background: "none", border: "none", color: C.text, cursor: "pointer", padding: 0, fontSize: 14 }}>
        <span style={{ width: 32, height: 32, borderRadius: "50%", background: C.accent, color: "#000", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13 }}>{busy ? "…" : "▶"}</span>
        <span>Voice message · {fmtDur(m.audio_secs || 0)}</span>
      </button>
      {err && <div style={{ color: C.red, fontSize: 11.5, marginTop: 4 }}>{err}</div>}
    </div>
  );
}

const VOICE_MAX_SECS = 60;
function pickRecorderMime() {
  if (typeof MediaRecorder === "undefined") return null;
  const list = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const t of list) { try { if (MediaRecorder.isTypeSupported(t)) return t; } catch (e) {} }
  return "";
}

function ChatPanel({ userId, friend, friends, calls, onCalendar, narrow, onBack, onRemove }) {
  const fid = friend.p.user_id;
  const list = useMemo(() => friends.msgs.filter(m => (m.sender === fid && m.receiver === userId) || (m.sender === userId && m.receiver === fid)), [friends.msgs, fid, userId]);
  const unread = friends.unreadBy[fid] || 0;
  const st = friends.statusOf(fid);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const endRef = useRef(null);
  const [rec, setRec] = useState(null); // null | { secs }
  const recRef = useRef({ mr: null, chunks: [], stream: null, t0: 0, tick: null, cancelled: false });

  const stopStream = () => {
    const r = recRef.current;
    clearInterval(r.tick); r.tick = null;
    if (r.stream) r.stream.getTracks().forEach(t => t.stop());
    r.stream = null;
  };
  const startRec = async () => {
    setErr("");
    const mime = pickRecorderMime();
    if (mime === null || !navigator.mediaDevices?.getUserMedia) { setErr("Your browser can't record audio here."); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { setErr("Microphone is blocked. Allow the microphone for this site in your browser settings."); return; }
    const r = recRef.current;
    r.chunks = []; r.cancelled = false; r.stream = stream;
    let mr;
    try { mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
    catch (e) { stopStream(); setErr("Could not start recording."); return; }
    r.mr = mr;
    mr.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
    mr.onstop = async () => {
      const secs = (Date.now() - r.t0) / 1000;
      const type = mr.mimeType || mime || "audio/webm";
      stopStream(); setRec(null);
      if (r.cancelled) return;
      if (secs < 1) { setErr("Too short. Hold on a little longer."); return; }
      const blob = new Blob(r.chunks, { type });
      if (blob.size > 3 * 1024 * 1024) { setErr("That recording is too big."); return; }
      setBusy(true);
      const res = await friends.sendVoice(fid, blob, Math.min(secs, VOICE_MAX_SECS));
      if (!res.ok) setErr(res.error || "Could not send the voice message");
      setBusy(false);
    };
    r.t0 = Date.now();
    mr.start();
    setRec({ secs: 0 });
    r.tick = setInterval(() => {
      const s0 = (Date.now() - r.t0) / 1000;
      if (s0 >= VOICE_MAX_SECS) { try { mr.state !== "inactive" && mr.stop(); } catch (e) {} return; }
      setRec({ secs: s0 });
    }, 250);
  };
  const finishRec = (send) => {
    const r = recRef.current;
    r.cancelled = !send;
    try { if (r.mr && r.mr.state !== "inactive") r.mr.stop(); else { stopStream(); setRec(null); } } catch (e) { stopStream(); setRec(null); }
  };
  // Leaving the chat (or the page) while recording throws the recording away
  useEffect(() => () => { const r = recRef.current; r.cancelled = true; try { if (r.mr && r.mr.state !== "inactive") r.mr.stop(); } catch (e) {} stopStream(); }, [fid]);

  useEffect(() => { setText(""); setErr(""); }, [fid]);
  useEffect(() => { endRef.current && endRef.current.scrollIntoView({ block: "end" }); }, [list.length, fid]);
  useEffect(() => {
    if (!unread) return;
    if (document.visibilityState === "visible") friends.markRead(fid);
    const onVis = () => { if (document.visibilityState === "visible") friends.markRead(fid); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [unread, fid]);

  const dial = async (video) => {
    setErr("");
    if (st && st.state === "offline") { setErr(`${friend.p.display_name || friend.p.username} is offline right now. Calls only ring when the journal is open on their side.`); return; }
    const r = await calls.start(fid, video);
    if (!r.ok) setErr(r.error || "Could not start the call");
  };
  const send = async () => {
    if (busy || !text.trim() || !friends.chatReady) return;
    setBusy(true); setErr("");
    const r = await friends.sendMessage(fid, text);
    if (r.ok) setText(""); else setErr(r.error || "Could not send");
    setBusy(false);
  };

  let lastDay = "";
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: `1px solid ${C.border}`, background: C.surface }}>
        {narrow && <button onClick={onBack} style={{ background: "none", border: "none", color: C.text, fontSize: 22, cursor: "pointer", padding: 0 }}>←</button>}
        <PresenceAvatar p={friend.p} size={40} state={st?.state} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{friend.p.display_name || friend.p.username}</div>
          <div style={{ fontSize: 12, color: st?.state === "online" ? C.accent2 : C.textDim }}>{statusLine(st) || `@${friend.p.username}`}</div>
        </div>
        {onCalendar && <button onClick={onCalendar} title="View their trading calendar" aria-label="Calendar" style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 10, width: 38, height: 34, fontSize: 16, cursor: "pointer", color: C.text }}>📅</button>}
        {calls && calls.supported && <>
          <button onClick={() => dial(false)} title="Audio call" aria-label="Audio call" style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 10, width: 38, height: 34, fontSize: 16, cursor: "pointer", color: C.text }}>📞</button>
          <button onClick={() => dial(true)} title="Video call" aria-label="Video call" style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 10, width: 38, height: 34, fontSize: 16, cursor: "pointer", color: C.text }}>🎥</button>
        </>}
        <Btn small variant="ghost" onClick={onRemove} style={{ padding: "6px 12px" }}>Remove</Btn>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px", minHeight: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ alignSelf: "center", fontSize: 11.5, color: C.textDim, background: C.surfaceHigh, borderRadius: 8, padding: "6px 12px", margin: "4px 0 10px", textAlign: "center" }}>
          🕒 Messages disappear 12 hours after they're sent.
        </div>
        {!friends.chatReady && (
          <div style={{ alignSelf: "center", fontSize: 12.5, color: C.yellow, textAlign: "center", padding: 10, lineHeight: 1.6 }}>
            Chat needs a one-time setup. The journal admin must run <b>supabase/stage2_chat.sql</b> in the Supabase SQL Editor, then reload.
          </div>
        )}
        {list.map(m => {
          const mine = m.sender === userId;
          const dl = dayLabel(m.created_at);
          const sep = dl !== lastDay; lastDay = dl;
          return (
            <React.Fragment key={m.id}>
              {sep && <div style={{ alignSelf: "center", fontSize: 11, color: C.textDim, margin: "10px 0 4px", fontWeight: 700 }}>{dl}</div>}
              <div style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "78%", background: mine ? C.accentDim : C.surfaceHigh, border: `1px solid ${mine ? C.accent + "55" : C.border}`, borderRadius: 12, padding: "7px 11px", fontSize: 14, lineHeight: 1.45, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                {m.audio_path ? <VoiceBubble m={m} /> : m.body}
                <div style={{ fontSize: 10.5, color: C.textDim, textAlign: "right", marginTop: 2 }}>
                  {fmtClock(m.created_at)}{mine && <span style={{ marginLeft: 5, color: m.read_at ? C.accent2 : C.textDim }}>{m.read_at ? "✓✓" : "✓"}</span>}
                </div>
              </div>
            </React.Fragment>
          );
        })}
        {list.length === 0 && friends.chatReady && <div style={{ margin: "auto", color: C.textDim, fontSize: 13.5, textAlign: "center" }}>No messages yet. Say hi 👋</div>}
        <div ref={endRef} />
      </div>
      {err && <div style={{ color: C.red, fontSize: 12.5, padding: "6px 16px 0" }}>{err}</div>}
      {rec ? (
        <div style={{ display: "flex", gap: 10, padding: "10px 12px", borderTop: `1px solid ${C.border}`, background: C.surface, alignItems: "center" }}>
          <Btn small variant="ghost" onClick={() => finishRec(false)} style={{ height: 40 }}>✕ Cancel</Btn>
          <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, justifyContent: "center", fontSize: 15, fontWeight: 700 }}>
            <span style={{ width: 10, height: 10, borderRadius: "50%", background: C.red }} />
            {fmtDur(rec.secs)} <span style={{ color: C.textDim, fontWeight: 500, fontSize: 12 }}>/ 1:00</span>
          </div>
          <Btn onClick={() => finishRec(true)} style={{ height: 40 }}>Send</Btn>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, padding: "10px 12px", borderTop: `1px solid ${C.border}`, background: C.surface, alignItems: "flex-end" }}>
          <textarea
            value={text} disabled={!friends.chatReady} rows={1} maxLength={2000} placeholder={friends.chatReady ? "Type a message" : "Chat is not set up yet"}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !narrow) { e.preventDefault(); send(); } }}
            style={{ flex: 1, resize: "none", maxHeight: 120, minHeight: 40, background: C.surfaceHigh, color: C.text, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 12px", fontSize: 14, fontFamily: "inherit", outline: "none", boxSizing: "border-box" }}
          />
          {text.trim()
            ? <Btn onClick={send} disabled={busy || !friends.chatReady} style={{ height: 40 }}>Send</Btn>
            : <Btn onClick={startRec} disabled={busy || !friends.chatReady} style={{ height: 40 }} title="Record a voice message">🎤</Btn>}
        </div>
      )}
    </>
  );
}

function FriendAvatar({ p, size = 40 }) {
  const name = (p?.display_name || p?.username || "?").trim() || "?";
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [p?.avatar_url]);
  if (p?.avatar_url && !bad) {
    return <img src={p.avatar_url} alt="" onError={() => setBad(true)} style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0, border: `1px solid ${C.border}` }} />;
  }
  return (
    <div style={{ width: size, height: size, borderRadius: "50%", flexShrink: 0, background: `linear-gradient(135deg, ${C.accent}55, ${C.purple}55)`, color: C.text, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: size * 0.42 }}>
      {name[0].toUpperCase()}
    </div>
  );
}

// Profile pictures are shrunk to 256×256 before upload (about 20 KB each).
async function makeAvatarBlob(file) {
  const img = await loadImageFromFile(file);
  const S = 256;
  const cv = document.createElement("canvas");
  cv.width = S; cv.height = S;
  drawImageCover(cv.getContext("2d"), img, 0, 0, S, S);
  return await new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error("Could not read that image"))), "image/jpeg", 0.85));
}
async function uploadAvatar(userId, file) {
  const blob = await makeAvatarBlob(file);
  const path = `${userId}/avatar.jpg`;
  const { error } = await supabase.storage.from("avatars").upload(path, blob, { upsert: true, contentType: "image/jpeg", cacheControl: "3600" });
  if (error) throw error;
  return supabase.storage.from("avatars").getPublicUrl(path).data.publicUrl + "?v=" + Date.now();
}

function FriendsModalShell({ title, onClose, children }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 300, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 16, overflowY: "auto" }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, borderRadius: 18, padding: 22, width: "100%", maxWidth: 420, margin: "auto" }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
          <h3 style={{ flex: 1, fontSize: 18, fontWeight: 800 }}>{title}</h3>
          <button onClick={onClose} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, width: 32, height: 32, color: C.textMuted, fontSize: 19, cursor: "pointer" }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function AvatarPicker({ preview, p, onPick }) {
  const ref = useRef(null);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      {preview
        ? <img src={preview} alt="" style={{ width: 64, height: 64, borderRadius: "50%", objectFit: "cover", border: `1px solid ${C.border}` }} />
        : <FriendAvatar p={p} size={64} />}
      <input ref={ref} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ""; }} />
      <Btn small variant="ghost" onClick={() => ref.current?.click()}>{preview || p?.avatar_url ? "Change picture" : "Add picture"}</Btn>
    </div>
  );
}

// First visit: pick a unique username.
function FriendsSetup({ state, userId, onDone }) {
  const [username, setUsername] = useState("");
  const [name, setName] = useState(state.currentUser?.name || "");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [avail, setAvail] = useState(null); // null | checking | ok | taken | invalid
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = /^[a-z0-9_.]{3,20}$/.test(username);

  useEffect(() => {
    if (!username) { setAvail(null); return; }
    if (!valid) { setAvail("invalid"); return; }
    setAvail("checking");
    let dead = false;
    const t = setTimeout(async () => {
      const { data, error } = await supabase.rpc("find_profile", { p_username: username });
      if (dead) return;
      setAvail(error ? null : (data && data.length ? "taken" : "ok"));
    }, 400);
    return () => { dead = true; clearTimeout(t); };
  }, [username, valid]);

  const pick = (f) => { setFile(f); setPreview(URL.createObjectURL(f)); };
  const save = async () => {
    if (!valid || avail === "taken" || busy) return;
    setBusy(true); setErr("");
    let avatar_url = null;
    try { if (file) avatar_url = await uploadAvatar(userId, file); }
    catch (e) { setErr("Picture upload failed: " + (e.message || "try another image")); setBusy(false); return; }
    const { error } = await supabase.from("profiles").insert({ user_id: userId, username, display_name: name.trim() || username, avatar_url });
    setBusy(false);
    if (error) {
      if (error.code === "23505") { setAvail("taken"); setErr("This username is not available."); }
      else if (error.code === "23514") setErr("Username must be 3–20 characters: letters, numbers, _ or .");
      else setErr(error.message);
      return;
    }
    onDone();
  };
  const hint = { checking: ["Checking…", C.textDim], ok: ["✓ Available", C.accent], taken: ["✗ This username is not available", C.red], invalid: ["3–20 characters: letters, numbers, _ or .", C.yellow] }[avail];

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: 20 }}>
      <div style={{ maxWidth: 440, margin: "0 auto" }}>
        <Card style={{ padding: 26 }}>
          <h2 style={{ fontSize: 20, fontWeight: 800, marginBottom: 6 }}>Choose your username</h2>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 20, lineHeight: 1.5 }}>Friends find you by this name. It's unique, so nobody else can use it, and it can't be changed later.</div>
          <div style={{ marginBottom: 18 }}><AvatarPicker preview={preview} p={{ display_name: name }} onPick={pick} /></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Inp label="Display name" value={name} onChange={setName} placeholder="Your name" />
            <div>
              <Inp label="Username" value={username} onChange={v => setUsername(v.toLowerCase().replace(/^@/, "").replace(/[^a-z0-9_.]/g, "").slice(0, 20))} placeholder="e.g. trader_joe" />
              {hint && <div style={{ fontSize: 12, color: hint[1], marginTop: 6, fontWeight: 600 }}>{hint[0]}</div>}
            </div>
          </div>
          {err && <div style={{ color: C.red, fontSize: 13, marginTop: 12 }}>{err}</div>}
          <Btn variant="gradient" onClick={save} disabled={!valid || avail === "taken" || avail === "checking" || busy} style={{ width: "100%", justifyContent: "center", marginTop: 18 }}>{busy ? "Saving…" : "Save and continue"}</Btn>
        </Card>
      </div>
    </div>
  );
}

function FriendsProfileEdit({ profile, userId, showStatus, onShowStatus, onClose, onSaved }) {
  const [name, setName] = useState(profile.display_name || "");
  const [show, setShow] = useState(showStatus !== false);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    try {
      const patch = { display_name: name.trim() || profile.username };
      if (file) patch.avatar_url = await uploadAvatar(userId, file);
      const { error } = await supabase.from("profiles").update(patch).eq("user_id", userId);
      if (error) throw error;
      if (onShowStatus && show !== (showStatus !== false)) { const r = await onShowStatus(show); if (r && !r.ok) throw new Error(r.error || "Could not save status setting"); }
      onSaved();
    } catch (e) { setErr(e.message || "Could not save"); }
    setBusy(false);
  };
  return (
    <FriendsModalShell title="Edit profile" onClose={onClose}>
      <div style={{ marginBottom: 16 }}><AvatarPicker preview={preview} p={profile} onPick={f => { setFile(f); setPreview(URL.createObjectURL(f)); }} /></div>
      <Inp label="Display name" value={name} onChange={setName} />
      <div style={{ fontSize: 12, color: C.textDim, margin: "10px 0 0" }}>Username: @{profile.username} (can't be changed)</div>
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 14, fontSize: 13, color: C.textMuted, lineHeight: 1.5, cursor: "pointer" }}>
        <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} style={{ marginTop: 3 }} />
        <span>Show my online status and last seen to my friends. If this is off, you won't see theirs either.</span>
      </label>
      {err && <div style={{ color: C.red, fontSize: 13, marginTop: 10 }}>{err}</div>}
      <Btn onClick={save} disabled={busy} style={{ width: "100%", justifyContent: "center", marginTop: 16 }}>{busy ? "Saving…" : "Save"}</Btn>
    </FriendsModalShell>
  );
}

function AddFriendModal({ userId, rows, onClose, onSent }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState(null);   // null | "none" | profile
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState("");
  const search = async () => {
    const name = q.trim().replace(/^@/, "").toLowerCase();
    if (!name) return;
    setBusy(true); setErr(""); setSent(false); setFound(null);
    const { data, error } = await supabase.rpc("find_profile", { p_username: name });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setFound(data && data.length ? data[0] : "none");
  };
  const existing = found && found !== "none" ? rows.find(r => r.from_user === found.user_id || r.to_user === found.user_id) : null;
  const status = !found || found === "none" ? "" :
    found.user_id === userId ? "self" :
    existing?.status === "accepted" ? "friends" :
    existing?.from_user === userId ? "sent" :
    existing ? "theysent" : "";
  const send = async () => {
    setBusy(true); setErr("");
    const { error } = await supabase.from("friend_requests").insert({ from_user: userId, to_user: found.user_id });
    setBusy(false);
    if (error) { setErr(error.code === "23505" ? "A request already exists between you two." : error.message); return; }
    setSent(true); onSent();
  };
  const note = { self: "That's you.", friends: "You're already friends.", sent: "Request already sent. Waiting for them to accept.", theysent: "They already sent you a request. Accept it from your list." }[status];
  return (
    <FriendsModalShell title="Add friend" onClose={onClose}>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === "Enter" && search()} placeholder="Type their exact username" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          style={{ flex: 1, minWidth: 0, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none" }} />
        <Btn small onClick={search} disabled={busy || !q.trim()}>Search</Btn>
      </div>
      {err && <div style={{ color: C.red, fontSize: 13, marginTop: 10 }}>{err}</div>}
      {found === "none" && <div style={{ color: C.textMuted, fontSize: 13, marginTop: 14 }}>No user with that username. Check the spelling and try again.</div>}
      {found && found !== "none" && (
        <div style={{ marginTop: 16, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 14, padding: 16, display: "flex", alignItems: "center", gap: 14 }}>
          <FriendAvatar p={found} size={52} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{found.display_name || found.username}</div>
            <div style={{ fontSize: 12.5, color: C.accent }}>@{found.username}</div>
          </div>
        </div>
      )}
      {found && found !== "none" && (
        sent ? <div style={{ marginTop: 14, color: C.accent, fontWeight: 700, fontSize: 14 }}>✓ Request sent. You'll get a notification when they accept.</div>
        : note ? <div style={{ marginTop: 14, color: C.textMuted, fontSize: 13 }}>{note}</div>
        : <Btn onClick={send} disabled={busy} style={{ width: "100%", justifyContent: "center", marginTop: 14 }}>Send friend request</Btn>
      )}
    </FriendsModalShell>
  );
}

function FriendsPage({ state, friends, calls, calShare }) {
  const userId = state.currentUser?.id;
  const narrow = useIsNarrow(760);
  const [selected, setSelected] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [calFor, setCalFor] = useState(null);
  const [showCalSettings, setShowCalSettings] = useState(false);
  const [notices, setNotices] = useState([]);
  const [busyId, setBusyId] = useState("");
  const [actionErr, setActionErr] = useState("");

  // "X accepted your request" — kept visible while you're on this page, and the red dot is cleared.
  const acceptKey = friends.unseenAccepts.map(r => r.id).join(",");
  useEffect(() => {
    if (!acceptKey) return;
    setNotices(n => [...new Set([...n, ...acceptKey.split(",")])]);
    const t = setTimeout(async () => { await supabase.rpc("mark_friend_accepts_seen"); friends.reload(); }, 1500);
    return () => clearTimeout(t);
  }, [acceptKey]);

  const Wrap = ({ children }) => <div style={{ height: "100%", overflowY: "auto", padding: 20 }}><div style={{ maxWidth: 560, margin: "0 auto" }}>{children}</div></div>;
  if (state.isDemo) return <Wrap><Card><div style={{ fontWeight: 800, marginBottom: 6 }}>Friends isn't available in demo mode</div><div style={{ color: C.textMuted, fontSize: 13 }}>Create a free account to add friends.</div></Card></Wrap>;
  if (friends.setupMissing) return <Wrap><Card><div style={{ fontWeight: 800, marginBottom: 6 }}>Friends needs a one-time setup</div><div style={{ color: C.textMuted, fontSize: 13, lineHeight: 1.6 }}>The journal admin needs to run <b>supabase/stage1_friends.sql</b> (and then <b>stage2_chat.sql</b>) in the Supabase SQL Editor. Then reload this page.</div></Card></Wrap>;
  if (friends.error) return <Wrap><Card><div style={{ fontWeight: 800, marginBottom: 6, color: C.red }}>Couldn't load Friends</div><div style={{ color: C.textMuted, fontSize: 13, marginBottom: 12 }}>{friends.error}</div><Btn small onClick={friends.reload}>Try again</Btn></Card></Wrap>;
  if (friends.loading) return <Wrap><div style={{ color: C.textDim, fontSize: 14 }}>Loading…</div></Wrap>;
  if (!friends.profile) return <FriendsSetup state={state} userId={userId} onDone={friends.reload} />;

  const me = friends.profile;
  const other = r => friends.people[r.from_user === userId ? r.to_user : r.from_user];
  const sent = friends.rows.filter(r => r.from_user === userId && r.status === "pending" && other(r));
  const incoming = friends.incoming.filter(r => other(r));
  const lastMsgOf = (fid) => { for (let i = friends.msgs.length - 1; i >= 0; i--) { const m = friends.msgs[i]; if (m.sender === fid || m.receiver === fid) return m; } return null; };
  const accepted = friends.rows.filter(r => r.status === "accepted").map(r => ({ row: r, p: other(r) })).filter(x => x.p)
    .map(x => ({ ...x, last: lastMsgOf(x.p.user_id) }))
    .sort((a, b) => {
      const ta = a.last ? new Date(a.last.created_at).getTime() : 0, tb = b.last ? new Date(b.last.created_at).getTime() : 0;
      if (ta !== tb) return tb - ta;
      return (a.p.display_name || a.p.username).localeCompare(b.p.display_name || b.p.username);
    });
  const selectedItem = accepted.find(x => x.row.id === selected);
  const noticeItems = friends.rows.filter(r => notices.includes(r.id) && other(r));

  const accept = async (r) => {
    setBusyId(r.id); setActionErr("");
    const { error } = await supabase.rpc("accept_friend_request", { p_id: r.id });
    if (error) setActionErr(error.message);
    await friends.reload(); setBusyId("");
  };
  const remove = async (r, confirmText) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusyId(r.id); setActionErr("");
    const { error } = await supabase.from("friend_requests").delete().eq("id", r.id);
    if (error) setActionErr(error.message);
    if (selected === r.id) setSelected(null);
    await friends.reload(); setBusyId("");
  };

  const Label = ({ children, count }) => (
    <div style={{ fontSize: 10, color: C.textDim, fontWeight: 800, letterSpacing: 1.4, textTransform: "uppercase", padding: "14px 16px 6px", display: "flex", gap: 6 }}>{children}{count > 0 && <span style={{ color: C.red }}>{count}</span>}</div>
  );
  const PersonRow = ({ p, right, onClick, active, sub, st }) => (
    <div onClick={onClick} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 16px", cursor: onClick ? "pointer" : "default", background: active ? C.accentDim : "transparent", borderLeft: `3px solid ${active ? C.accent : "transparent"}` }}>
      <PresenceAvatar p={p} size={42} state={st?.state} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.display_name || p.username}</div>
        <div style={{ fontSize: 12, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sub || `@${p.username}`}</div>
      </div>
      {right}
    </div>
  );

  const left = (
    <div style={{ width: narrow ? "100%" : 340, flexShrink: 0, borderRight: narrow ? "none" : `1px solid ${C.border}`, display: "flex", flexDirection: "column", minHeight: 0, background: C.surface }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 16px", borderBottom: `1px solid ${C.border}` }}>
        <div onClick={() => setShowEdit(true)} style={{ cursor: "pointer" }} title="Edit profile"><FriendAvatar p={me} size={44} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{me.display_name || me.username}</div>
          <div style={{ fontSize: 12, color: C.accent }}>@{me.username}</div>
        </div>
        <Btn small onClick={() => setShowAdd(true)}>+ Add friend</Btn>
      </div>
      {calShare && (
        <div onClick={() => setShowCalSettings(true)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 16px", borderBottom: `1px solid ${C.border}`, cursor: "pointer", fontSize: 12.5 }}>
          <span>📅</span>
          <span style={{ width: 20, height: 20, borderRadius: "50%", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 900, color: "#fff", background: calShare.shared ? C.accent2 : "transparent", border: `2px solid ${calShare.shared ? C.accent2 : C.textDim}` }}>{calShare.shared ? "✓" : ""}</span>
          <span style={{ color: C.textMuted }}>Calendar sharing: <b style={{ color: calShare.shared ? C.accent2 : C.textDim }}>{calShare.shared ? "ON" : "OFF"}</b></span>
          <span style={{ flex: 1 }} />
          <span style={{ color: C.accent, fontWeight: 700 }}>Manage ›</span>
        </div>
      )}
      <div style={{ flex: 1, overflowY: "auto", minHeight: 0, paddingBottom: 12 }}>
        {actionErr && <div style={{ color: C.red, fontSize: 12.5, padding: "10px 16px" }}>{actionErr}</div>}
        {noticeItems.length > 0 && <>
          <Label>New</Label>
          {noticeItems.map(r => (
            <PersonRow key={r.id} p={other(r)} sub="accepted your friend request 🎉" onClick={() => { setSelected(r.id); setNotices(n => n.filter(x => x !== r.id)); }}
              right={<button onClick={e => { e.stopPropagation(); setNotices(n => n.filter(x => x !== r.id)); }} style={{ background: "none", border: "none", color: C.textDim, fontSize: 18, cursor: "pointer" }}>×</button>} />
          ))}
        </>}
        {incoming.length > 0 && <>
          <Label count={incoming.length}>Friend requests</Label>
          {incoming.map(r => (
            <PersonRow key={r.id} p={other(r)} right={
              <div style={{ display: "flex", gap: 6 }}>
                <Btn small onClick={() => accept(r)} disabled={busyId === r.id} style={{ padding: "6px 12px" }}>Accept</Btn>
                <Btn small variant="ghost" onClick={() => remove(r)} disabled={busyId === r.id} style={{ padding: "6px 12px" }}>Decline</Btn>
              </div>} />
          ))}
        </>}
        {sent.length > 0 && <>
          <Label>Sent requests</Label>
          {sent.map(r => (
            <PersonRow key={r.id} p={other(r)} sub="Waiting for them to accept" right={<Btn small variant="ghost" onClick={() => remove(r)} disabled={busyId === r.id} style={{ padding: "6px 12px" }}>Cancel</Btn>} />
          ))}
        </>}
        <Label>Friends</Label>
        {accepted.length === 0
          ? <div style={{ padding: "8px 16px", fontSize: 13, color: C.textDim, lineHeight: 1.5 }}>No friends yet. Tap <b>+ Add friend</b> and type a username.</div>
          : accepted.map(({ row, p, last }) => {
              const un = friends.unreadBy[p.user_id] || 0;
              const preview = last ? `${last.sender === userId ? "You: " : ""}${last.audio_path ? `🎤 Voice message (${fmtDur(last.audio_secs || 0)})` : last.body}` : null;
              return (
                <PersonRow key={row.id} p={p} st={friends.statusOf(p.user_id)} active={selected === row.id} onClick={() => setSelected(row.id)} sub={preview}
                  right={last ? (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
                      <span style={{ fontSize: 10.5, color: un ? C.accent2 : C.textDim }}>{fmtClock(last.created_at)}</span>
                      {un > 0 && <span style={{ background: C.red, color: "#fff", borderRadius: 10, minWidth: 18, height: 18, padding: "0 5px", fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>{un > 9 ? "9+" : un}</span>}
                    </div>
                  ) : null} />
              );
            })}
      </div>
    </div>
  );

  const right = (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
      {selectedItem ? (
        <ChatPanel key={selectedItem.p.user_id} userId={userId} friend={selectedItem} friends={friends} calls={calls} onCalendar={() => setCalFor(selectedItem)} narrow={narrow}
          onBack={() => setSelected(null)}
          onRemove={() => remove(selectedItem.row, `Remove ${selectedItem.p.display_name || selectedItem.p.username} from your friends? Your chat with them will be deleted.`)} />
      ) : (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 14, textAlign: "center", padding: 24 }}>Select a friend to start chatting</div>
      )}
    </div>
  );

  return (
    <div style={{ display: "flex", height: "100%", minHeight: 0 }}>
      {(!narrow || !selectedItem) && left}
      {(!narrow || selectedItem) && right}
      {showAdd && <AddFriendModal userId={userId} rows={friends.rows} onClose={() => setShowAdd(false)} onSent={friends.reload} />}
      {showCalSettings && calShare && <CalendarShareSettings state={state} calShare={calShare} friendList={accepted} onClose={() => setShowCalSettings(false)} />}
      {calFor && <FriendCalendarModal friend={calFor} onClose={() => setCalFor(null)} />}
      {showEdit && <FriendsProfileEdit profile={me} userId={userId} showStatus={friends.showStatus} onShowStatus={friends.setShowStatus} onClose={() => setShowEdit(false)} onSaved={() => { setShowEdit(false); friends.reload(); }} />}
    </div>
  );
}

// ─── CALLS (audio / video / screen share between friends) ─────────────────────
// Needs supabase/stage4_calls.sql. The call itself goes straight between the two browsers (WebRTC).
// Supabase only carries the short "ringing" notes. functions/api/turn.js (optional) helps strict networks connect.
const CALL_RING_MS = 40000;
let _iceCache = { t: 0, v: null };
async function getIceServers() {
  const fallback = [{ urls: "stun:stun.cloudflare.com:3478" }];
  if (_iceCache.v && Date.now() - _iceCache.t < 10 * 60 * 1000) return _iceCache.v;
  try {
    const { data } = await supabase.auth.getSession();
    const tok = data?.session?.access_token;
    if (!tok) return fallback;
    const r = await fetch("/api/turn", { method: "POST", headers: { Authorization: `Bearer ${tok}` } });
    if (!r.ok) return fallback;
    const j = await r.json();
    let list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
    list = list.map(x => ({ ...x, urls: [].concat(x.urls || []).filter(u => !/:53(\?|$)/.test(u)) })).filter(x => x.urls.length);
    if (!list.length) return fallback;
    _iceCache = { t: Date.now(), v: list };
    return list;
  } catch (e) { return fallback; }
}

function useCalls(userId, enabled, friends) {
  const [call, setCall] = useState(null);
  const [media, setMedia] = useState({ local: null, remote: null });
  const R = useRef({ pc: null, stream: null, remote: null, cam: null, screen: null, vsender: null, pending: [], haveRemote: false, ring: null, disc: null, queue: Promise.resolve(), id: null, peer: null, hide: null });
  const callRef = useRef(null); callRef.current = call;
  const peopleRef = useRef({}); peopleRef.current = friends.people;
  const handleRef = useRef(null);
  const supported = typeof window !== "undefined" && !!window.RTCPeerConnection && !!navigator.mediaDevices?.getUserMedia;
  const canShare = supported && !!navigator.mediaDevices?.getDisplayMedia;

  const signal = useCallback(async (to, callId, kind, payload = {}) => {
    const { error } = await supabase.from("call_signals").insert({ call_id: callId, to_user: to, kind, payload });
    if (error) return { ok: false, error: isMissingErr(error) ? "Calls need a one-time setup (stage4_calls.sql)." : error.message };
    return { ok: true };
  }, []);

  const teardown = useCallback(() => {
    const r = R.current;
    clearTimeout(r.ring); clearTimeout(r.disc);
    try { r.pc && r.pc.close(); } catch (e) {}
    [r.stream && r.stream.getTracks(), r.cam ? [r.cam] : [], r.screen ? [r.screen] : []].flat().filter(Boolean).forEach(t => { try { t.stop(); } catch (e) {} });
    Object.assign(r, { pc: null, stream: null, remote: null, cam: null, screen: null, vsender: null, pending: [], haveRemote: false, ring: null, disc: null, id: null, peer: null });
    setMedia({ local: null, remote: null });
  }, []);

  const endCall = useCallback((reason, sig) => {
    const r = R.current;
    if (sig && r.peer && r.id) signal(r.peer, r.id, sig);
    const id = r.id;
    teardown();
    setCall(c => (c ? { ...c, phase: "ended", note: reason } : c));
    clearTimeout(r.hide);
    r.hide = setTimeout(() => setCall(c => (c && c.phase === "ended" && (!id || c.id === id) ? null : c)), /Missed/.test(reason) ? 7000 : 2500);
  }, [signal, teardown]);

  const refreshLocal = useCallback((notify = true) => {
    const r = R.current;
    const track = r.screen || r.cam;
    setMedia(m => ({ ...m, local: track ? new MediaStream([track]) : null }));
    setCall(c => (c ? { ...c, cam: !!r.cam, screen: !!r.screen } : c));
    if (notify && r.peer && r.id) signal(r.peer, r.id, "media", { cam: !!track, screen: !!r.screen });
  }, [signal]);

  const setupLocal = useCallback(async (peerId, callId, wantVideo) => {
    const r = R.current;
    let stream, note = "";
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: wantVideo ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch (e) {
      if (!wantVideo) throw new Error("Microphone is blocked. Allow the microphone for this site in your browser settings.");
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); note = "Camera is blocked, so this call is audio only."; }
      catch (e2) { throw new Error("Microphone and camera are blocked. Allow them for this site in your browser settings."); }
    }
    const pc = new RTCPeerConnection({ iceServers: await getIceServers() });
    r.pc = pc; r.stream = stream; r.pending = []; r.haveRemote = false;
    r.remote = new MediaStream();
    pc.onicecandidate = (e) => { if (e.candidate) signal(peerId, callId, "ice", { c: e.candidate.toJSON() }); };
    pc.ontrack = (e) => { r.remote.addTrack(e.track); setMedia(m => ({ ...m, remote: r.remote })); };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "connected") {
        clearTimeout(r.disc); clearTimeout(r.ring);
        setCall(c => (c && c.phase !== "ended" ? { ...c, phase: "connected", startedAt: c.startedAt || Date.now(), note: "" } : c));
        signal(peerId, callId, "media", { cam: !!(r.screen || r.cam), screen: !!r.screen });
      } else if (st === "disconnected") {
        clearTimeout(r.disc); r.disc = setTimeout(() => endCall("Connection lost", "end"), 12000);
      } else if (st === "failed") endCall("Connection failed", "end");
    };
    pc.addTrack(stream.getAudioTracks()[0], stream);
    const vt = stream.getVideoTracks()[0] || null;
    r.cam = vt;
    r.vsender = pc.addTransceiver(vt || "video", { direction: "sendrecv", streams: [stream] }).sender;
    setCall(c => (c ? { ...c, mic: true, cam: !!vt, note: note || c.note } : c));
    setMedia({ local: vt ? new MediaStream([vt]) : null, remote: null });
  }, [signal, endCall]);

  const start = useCallback(async (peerId, video) => {
    const r = R.current;
    if (!supported) return { ok: false, error: "Your browser can't make calls." };
    if (r.id || (callRef.current && callRef.current.phase !== "ended")) return { ok: false, error: "You are already in a call." };
    const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    r.id = id; r.peer = peerId;
    setCall({ id, peer: peerId, dir: "out", video: !!video, phase: "ringing", note: "Calling…", mic: true, cam: false, screen: false, remoteCam: false });
    try { await setupLocal(peerId, id, !!video); }
    catch (e) { endCall(e.message || "Could not start the call", null); return { ok: false, error: e.message }; }
    const sg = await signal(peerId, id, "invite", { video: !!video });
    if (!sg.ok) { endCall(sg.error, null); return sg; }
    r.ring = setTimeout(() => endCall("No answer", "cancel"), CALL_RING_MS);
    return { ok: true };
  }, [supported, setupLocal, signal, endCall]);

  const accept = useCallback(async () => {
    const r = R.current, c = callRef.current;
    if (!c || c.phase !== "incoming") return;
    clearTimeout(r.ring);
    setCall(x => (x ? { ...x, phase: "connecting", note: "Connecting…" } : x));
    try { await setupLocal(c.peer, c.id, c.video); }
    catch (e) { endCall(e.message || "Could not answer", "decline"); return; }
    await signal(c.peer, c.id, "accept");
  }, [setupLocal, signal, endCall]);
  const decline = useCallback(() => endCall("Call declined", "decline"), [endCall]);
  const hangup = useCallback(() => {
    const c = callRef.current;
    endCall("Call ended", c && c.phase === "ringing" ? "cancel" : "end");
  }, [endCall]);

  const toggleMic = useCallback(() => {
    const t = R.current.stream && R.current.stream.getAudioTracks()[0];
    if (!t) return;
    t.enabled = !t.enabled;
    setCall(c => (c ? { ...c, mic: t.enabled } : c));
  }, []);
  const toggleCam = useCallback(async () => {
    const r = R.current;
    if (!r.pc || !r.vsender) return;
    if (r.screen) { r.screen.stop(); r.screen = null; }
    if (r.cam) { r.cam.stop(); r.cam = null; await r.vsender.replaceTrack(null); refreshLocal(); return; }
    try {
      const s2 = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } });
      r.cam = s2.getVideoTracks()[0];
      await r.vsender.replaceTrack(r.cam);
      refreshLocal();
    } catch (e) { setCall(c => (c ? { ...c, note: "Camera is blocked or not available." } : c)); }
  }, [refreshLocal]);
  const stopScreen = useCallback(async () => {
    const r = R.current;
    if (!r.screen) return;
    try { r.screen.stop(); } catch (e) {}
    r.screen = null;
    try { r.vsender && await r.vsender.replaceTrack(r.cam || null); } catch (e) {}
    refreshLocal();
  }, [refreshLocal]);
  const toggleScreen = useCallback(async () => {
    const r = R.current;
    if (!r.pc || !r.vsender) return;
    if (r.screen) { stopScreen(); return; }
    try {
      const ds = await navigator.mediaDevices.getDisplayMedia({ video: true });
      r.screen = ds.getVideoTracks()[0];
      r.screen.onended = () => stopScreen();
      await r.vsender.replaceTrack(r.screen);
      refreshLocal();
    } catch (e) { /* the person cancelled the picker */ }
  }, [refreshLocal, stopScreen]);

  // What to do with each note from the other person (one at a time, in order)
  handleRef.current = async (row) => {
    const r = R.current;
    const { kind, call_id, from_user, payload = {} } = row;
    if (kind === "invite") {
      if (r.id) { signal(from_user, call_id, "busy"); return; }
      if (Date.now() - new Date(row.created_at).getTime() > 60000) return;
      r.id = call_id; r.peer = from_user;
      setCall({ id: call_id, peer: from_user, dir: "in", video: !!payload.video, phase: "incoming", note: "", mic: true, cam: false, screen: false, remoteCam: false });
      clearTimeout(r.ring);
      r.ring = setTimeout(() => endCall("Missed call", null), CALL_RING_MS + 5000);
      return;
    }
    if (call_id !== r.id || from_user !== r.peer) return;
    const flush = async () => {
      r.haveRemote = true;
      for (const c of r.pending.splice(0)) { try { await r.pc.addIceCandidate(c); } catch (e) {} }
    };
    if (kind === "accept") {
      clearTimeout(r.ring);
      setCall(c => (c ? { ...c, phase: "connecting", note: "Connecting…" } : c));
      if (!r.pc) return;
      const offer = await r.pc.createOffer();
      await r.pc.setLocalDescription(offer);
      await signal(r.peer, r.id, "offer", { sdp: { type: r.pc.localDescription.type, sdp: r.pc.localDescription.sdp } });
    } else if (kind === "offer") {
      if (!r.pc) return;
      await r.pc.setRemoteDescription(payload.sdp);
      await flush();
      const ans = await r.pc.createAnswer();
      await r.pc.setLocalDescription(ans);
      await signal(r.peer, r.id, "answer", { sdp: { type: r.pc.localDescription.type, sdp: r.pc.localDescription.sdp } });
    } else if (kind === "answer") {
      if (!r.pc) return;
      await r.pc.setRemoteDescription(payload.sdp);
      await flush();
    } else if (kind === "ice") {
      if (!r.pc || !payload.c) return;
      if (r.haveRemote) { try { await r.pc.addIceCandidate(payload.c); } catch (e) {} } else r.pending.push(payload.c);
    } else if (kind === "media") {
      setCall(c => (c ? { ...c, remoteCam: !!payload.cam, remoteScreen: !!payload.screen } : c));
    } else if (kind === "decline") endCall("Call declined", null);
    else if (kind === "busy") endCall("They are on another call", null);
    else if (kind === "cancel") endCall(`Missed call`, null);
    else if (kind === "end") endCall("Call ended", null);
  };

  useEffect(() => {
    if (!enabled || !userId) return;
    const ch = supabase.channel(`calls-${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "call_signals", filter: `to_user=eq.${userId}` }, (p) => {
        R.current.queue = R.current.queue.then(() => handleRef.current(p.new)).catch(() => {});
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); if (R.current.id) { const r = R.current; if (r.peer && r.id) signal(r.peer, r.id, "end"); } teardown(); setCall(null); };
  }, [enabled, userId, signal, teardown]);

  // Closing the tab hangs up
  useEffect(() => {
    const bye = () => { const r = R.current; if (r.id && r.peer) signal(r.peer, r.id, "end"); };
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, [signal]);

  return { call, media, supported, canShare, start, accept, decline, hangup, toggleMic, toggleCam, toggleScreen };
}

function StreamVideo({ stream, muted, style }) {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current; if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream || null;
    if (stream) { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} style={style} />;
}

function CallOverlay({ calls, friends }) {
  const c = calls.call;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!c) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [!!c]);

  // Ringtone while a call is coming in
  const incoming = c && c.phase === "incoming";
  useEffect(() => {
    if (!incoming) return;
    let ctx, timer, stopped = false;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    const beep = (f, at, dur) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = f; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + dur); };
    const ring = () => { if (stopped) return; if (ctx.state === "suspended") ctx.resume().catch(() => {}); beep(880, 0, 0.35); beep(660, 0.45, 0.35); };
    ring(); timer = setInterval(ring, 2200);
    const title = document.title; let flip = false;
    const tt = setInterval(() => { flip = !flip; document.title = flip ? "📞 Incoming call…" : title; }, 900);
    return () => { stopped = true; clearInterval(timer); clearInterval(tt); document.title = title; try { ctx.close(); } catch (e) {} };
  }, [incoming]);

  if (!c) return null;
  const p = friends.people[c.peer] || { username: "friend" };
  const name = p.display_name || p.username;
  const dur = c.startedAt ? fmtDur(Math.max(0, (now - c.startedAt) / 1000)) : "";
  const status = c.phase === "ended" ? c.note : c.phase === "connected" ? dur : c.phase === "incoming" ? `Incoming ${c.video ? "video" : "audio"} call` : c.phase === "ringing" ? "Ringing…" : "Connecting…";
  const round = (bg, fg = "#fff") => ({ width: 54, height: 54, borderRadius: "50%", border: "none", background: bg, color: fg, fontSize: 22, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" });
  const sub = (on) => ({ ...round(on ? "#fff" : "#ffffff22", on ? "#111" : "#fff") });

  if (c.phase === "incoming") {
    return (
      <div style={{ position: "fixed", inset: 0, zIndex: 500, background: "#000d", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 18, padding: "30px 28px", width: 320, maxWidth: "100%", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <FriendAvatar p={p} size={92} />
          <div style={{ fontWeight: 800, fontSize: 20 }}>{name}</div>
          <div style={{ fontSize: 13, color: C.textMuted }}>{status}</div>
          <div style={{ display: "flex", gap: 36, marginTop: 18 }}>
            <div style={{ textAlign: "center" }}><button onClick={calls.decline} style={round("#e5484d")} aria-label="Decline">✕</button><div style={{ fontSize: 11.5, color: C.textDim, marginTop: 6 }}>Decline</div></div>
            <div style={{ textAlign: "center" }}><button onClick={calls.accept} style={round("#2fbf71")} aria-label="Accept">{c.video ? "🎥" : "📞"}</button><div style={{ fontSize: 11.5, color: C.textDim, marginTop: 6 }}>Accept</div></div>
          </div>
        </div>
      </div>
    );
  }

  const showRemoteVideo = c.phase === "connected" && c.remoteCam;
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 500, background: "#0b0d10", color: "#fff", display: "flex", flexDirection: "column" }}>
      <div style={{ position: "relative", flex: 1, minHeight: 0, background: "#000" }}>
        <StreamVideo stream={media_remote(calls)} muted={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", background: "#000" }} />
        {!showRemoteVideo && (
          <div style={{ position: "absolute", inset: 0, background: "#0b0d10", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, textAlign: "center", padding: 20 }}>
            <FriendAvatar p={p} size={120} />
            <div style={{ fontWeight: 800, fontSize: 22 }}>{name}</div>
            <div style={{ fontSize: 14, color: "#ffffffaa" }}>{status}</div>
            {c.phase !== "ended" && c.note && <div style={{ fontSize: 12.5, color: C.yellow, maxWidth: 320 }}>{c.note}</div>}
          </div>
        )}
        {showRemoteVideo && <div style={{ position: "absolute", top: 12, left: 14, fontSize: 13, background: "#0009", borderRadius: 8, padding: "4px 10px" }}>{name} · {dur}{c.remoteScreen ? " · sharing screen" : ""}</div>}
        {calls.media.local && (
          <div style={{ position: "absolute", right: 12, bottom: 12, width: 132, aspectRatio: "3 / 4", borderRadius: 12, overflow: "hidden", border: "2px solid #ffffff33", background: "#000" }}>
            <StreamVideo stream={calls.media.local} muted style={{ width: "100%", height: "100%", objectFit: c.screen ? "contain" : "cover", transform: c.screen ? "none" : "scaleX(-1)" }} />
          </div>
        )}
      </div>
      {c.phase !== "ended" && (
        <div style={{ display: "flex", justifyContent: "center", gap: 16, padding: "16px 12px calc(16px + env(safe-area-inset-bottom, 0px))", background: "#111418" }}>
          <button onClick={calls.toggleMic} style={sub(!c.mic)} aria-label="Mute" title={c.mic ? "Mute microphone" : "Unmute microphone"}>{c.mic ? "🎤" : "🔇"}</button>
          <button onClick={calls.toggleCam} style={sub(!c.cam)} aria-label="Camera" title={c.cam ? "Turn camera off" : "Turn camera on"}>{c.cam ? "📷" : "🚫"}</button>
          {calls.canShare && <button onClick={calls.toggleScreen} style={sub(c.screen)} aria-label="Share screen" title={c.screen ? "Stop sharing" : "Share your screen"}>🖥️</button>}
          <button onClick={calls.hangup} style={round("#e5484d")} aria-label="Hang up">📞</button>
        </div>
      )}
    </div>
  );
}
const media_remote = (calls) => calls.media.remote;

// ─── FRIEND CALENDAR SHARING (read-only copy) ─────────────────────────────────
// Needs supabase/stage5_calendar.sql. While sharing is ON, a copy of your trades is kept in
// the database for your accepted friends to look at. They cannot change it. OFF deletes it.
const CAL_MAX_BYTES = 4500000;
function buildCalendarSnapshot(state, pickedIds) {
  const allIds = (state.accounts || []).map(a => a.id);
  const ids = new Set(Array.isArray(pickedIds) ? pickedIds : allIds);
  const everyAccount = allIds.every(id => ids.has(id));
  const cutoff = new Date(); cutoff.setMonth(cutoff.getMonth() - 24);
  const cut = cutoff.toISOString().slice(0, 10);
  const pick = (t) => ({
    id: t.id, symbol: t.symbol, direction: t.direction, date: t.date, entry: t.entry, exit: t.exit, size: t.size,
    pnl: t.pnl, fees: t.fees, pips: t.pips, outcome: t.outcome, setup: t.setup, session: t.session, mood: t.mood,
    postEmotion: t.postEmotion, notes: t.notes, noteIdea: t.noteIdea, noteEmotion: t.noteEmotion, noteResult: t.noteResult,
    account: t.account,
    screenshots: (t.screenshots || []).filter(x => x && typeof x.url === "string" && !x.url.startsWith("data:")).map(x => ({ id: x.id, url: x.url, linkUrl: x.linkUrl, timeframe: x.timeframe })),
  });
  let trades = (state.trades || []).filter(t => t && t.date && t.date.slice(0, 10) >= cut && ids.has(t.account)).map(pick)
    .sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const dayNotes = {};
  // Day notes belong to the whole journal, not one account, so they are shared only when every account is shared
  if (everyAccount) Object.entries(state.journalNotes || {}).forEach(([d, v]) => { if (d >= cut && v && v.calendarNote) dayNotes[d] = v.calendarNote; });
  const accounts = (state.accounts || []).filter(a => ids.has(a.id)).map(a => ({ id: a.id, name: a.name }));
  const make = () => ({ v: 1, accounts, trades, dayNotes, sharedAccountIds: [...ids] });
  let json = JSON.stringify(make());
  while (json.length > CAL_MAX_BYTES && trades.length > 10) { trades = trades.slice(0, Math.floor(trades.length * 0.85)); json = JSON.stringify(make()); }
  return { data: make(), json };
}

function useCalendarShare(userId, enabled, state) {
  const [shared, setShared] = useState(false);
  const [ready, setReady] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState("");
  const [lastSync, setLastSync] = useState(null);
  const [accountIds, setAccountIdsState] = useState(null); // null = not chosen yet (all accounts)
  const [blocked, setBlockedList] = useState([]);
  const [blocksReady, setBlocksReady] = useState(true);
  const accRef = useRef(null);
  const lastJson = useRef("");
  const stateRef = useRef(state); stateRef.current = state;

  useEffect(() => { setShared(false); setLoaded(false); setErr(""); setLastSync(null); setAccountIdsState(null); accRef.current = null; setBlockedList([]); setBlocksReady(true); lastJson.current = ""; }, [userId, enabled]);
  useEffect(() => {
    if (!enabled || !userId) return;
    let dead = false;
    (async () => {
      const r = await supabase.from("friend_calendars").select("owner, updated_at").eq("owner", userId).maybeSingle();
      if (dead) return;
      if (r.error) { if (isMissingErr(r.error)) setReady(false); setLoaded(true); return; }
      setReady(true); setShared(!!r.data);
      if (r.data) {
        setLastSync(r.data.updated_at);
        let ids = null;
        const q1 = await supabase.from("friend_calendars").select("ids:data->sharedAccountIds").eq("owner", userId).maybeSingle();
        if (!q1.error && q1.data && Array.isArray(q1.data.ids)) ids = q1.data.ids;
        else if (q1.error) {
          const q2 = await supabase.from("friend_calendars").select("data").eq("owner", userId).maybeSingle();
          if (!q2.error && q2.data && q2.data.data && Array.isArray(q2.data.data.sharedAccountIds)) ids = q2.data.data.sharedAccountIds;
        }
        if (dead) return;
        if (ids) { accRef.current = ids; setAccountIdsState(ids); }
      }
      setLoaded(true);
    })();
    supabase.from("calendar_blocks").select("friend").then(r => {
      if (dead) return;
      if (r.error) { if (isMissingErr(r.error)) setBlocksReady(false); return; }
      setBlocksReady(true); setBlockedList((r.data || []).map(x => x.friend));
    });
    return () => { dead = true; };
  }, [enabled, userId]);

  const push = useCallback(async () => {
    const st = stateRef.current;
    if (!userId || !(st.trades || []).length) return { ok: true };
    const { data, json } = buildCalendarSnapshot(st, accRef.current);
    if (json === lastJson.current) return { ok: true };
    const now = new Date().toISOString();
    const { error } = await supabase.from("friend_calendars").upsert({ owner: userId, data, updated_at: now }, { onConflict: "owner" });
    if (error) { setErr(error.message); return { ok: false, error: error.message }; }
    lastJson.current = json; setErr(""); setLastSync(now);
    return { ok: true };
  }, [userId]);

  // Keep the copy fresh a few seconds after anything changes
  useEffect(() => {
    if (!enabled || !shared) return;
    const t = setTimeout(push, 5000);
    return () => clearTimeout(t);
  }, [enabled, shared, state.trades, state.journalNotes, state.accounts, accountIds, push]);

  const setSharing = useCallback(async (on) => {
    if (on) {
      if (!(stateRef.current.trades || []).length) return { ok: false, error: "Add at least one trade first." };
      lastJson.current = "";
      const r = await push();
      if (!r.ok) return { ok: false, error: /schema cache|does not exist/i.test(r.error) ? "Calendar sharing needs a one-time setup (stage5_calendar.sql)." : r.error };
      setShared(true); return { ok: true };
    }
    const { error } = await supabase.from("friend_calendars").delete().eq("owner", userId);
    if (error) return { ok: false, error: error.message };
    lastJson.current = ""; setShared(false); setLastSync(null); return { ok: true };
  }, [push, userId]);

  const setAccounts = useCallback(async (ids) => {
    accRef.current = ids; setAccountIdsState(ids);
    if (!shared) return { ok: true };
    lastJson.current = "";
    return await push();
  }, [shared, push]);

  const setBlocked = useCallback(async (friendId, on) => {
    const r = on
      ? await supabase.from("calendar_blocks").insert({ friend: friendId })
      : await supabase.from("calendar_blocks").delete().eq("friend", friendId);
    if (r.error) return { ok: false, error: isMissingErr(r.error) ? "Needs a one-time setup (stage5b_calendar_access.sql)." : r.error.message };
    setBlockedList(b => (on ? [...new Set([...b, friendId])] : b.filter(x => x !== friendId)));
    return { ok: true };
  }, []);

  return { shared, ready, loaded, err, lastSync, setSharing, accountIds, setAccounts, blocked, blocksReady, setBlocked };
}

function CalendarShareSettings({ state, calShare, friendList, onClose }) {
  const accounts = state.accounts || [];
  const chosen = new Set(calShare.accountIds || accounts.map(a => a.id));
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const run = async (key, fn) => { setBusy(key); setErr(""); const r = await fn(); if (r && !r.ok) setErr(r.error || "Something went wrong"); setBusy(""); };
  const toggleAcc = (id) => {
    const n = new Set(chosen);
    if (n.has(id)) { if (n.size <= 1) { setErr("Pick at least one account to share, or turn sharing off."); return; } n.delete(id); } else n.add(id);
    run("acc", () => calShare.setAccounts([...n]));
  };
  const box = { background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 12, padding: 14, marginBottom: 14 };
  return (
    <FriendsModalShell title="Calendar sharing" onClose={onClose}>
      {!calShare.ready && <div style={{ color: C.yellow, fontSize: 13, lineHeight: 1.6, marginBottom: 12 }}>Calendar sharing needs a one-time setup. The journal admin must run <b>supabase/stage5_calendar.sql</b> (then <b>stage5b_calendar_access.sql</b>) in the Supabase SQL Editor.</div>}
      <div style={box}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, fontWeight: 900,
            background: calShare.shared ? C.accent2 : "transparent", color: "#fff", border: `3px solid ${calShare.shared ? C.accent2 : C.textDim}` }}>
            {calShare.shared ? "✓" : ""}
          </div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 900, letterSpacing: 0.3, color: calShare.shared ? C.accent2 : C.textMuted }}>{calShare.shared ? "SHARING IS ON" : "SHARING IS OFF"}</div>
            <div style={{ fontSize: 11.5, color: C.textDim }}>{calShare.shared ? "Your friends can view your calendar" : "Nobody can see your calendar"}</div>
          </div>
        </div>
        <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.55, marginBottom: 12 }}>
          <b style={{ color: C.text }}>Share my trading calendar with friends (view only).</b> Friends can see your last 24 months of trades from the accounts you pick below: results, notes and screenshots. They can't change anything. Turning this off deletes the shared copy.
        </div>
        <Btn variant={calShare.shared ? "danger" : "primary"} disabled={!calShare.ready || busy === "on"} style={{ width: "100%", justifyContent: "center" }}
          onClick={() => run("on", async () => {
            const turnOn = !calShare.shared;
            if (turnOn && !calShare.accountIds) { const r0 = await calShare.setAccounts(accounts.map(a => a.id)); if (r0 && !r0.ok) return r0; }
            return calShare.setSharing(turnOn);
          })}>
          {busy === "on" ? "Please wait…" : calShare.shared ? "Turn sharing off" : "Turn sharing on"}
        </Btn>
        {calShare.shared && calShare.lastSync && <div style={{ fontSize: 11.5, color: C.textDim, marginTop: 8 }}>Shared copy last updated {dayLabel(calShare.lastSync).toLowerCase()} at {fmtClock(calShare.lastSync)}.</div>}
      </div>
      <div style={{ ...box, opacity: calShare.ready ? 1 : 0.6 }}>
        <div style={{ fontWeight: 800, fontSize: 13.5, marginBottom: 8 }}>Which accounts to share</div>
        {accounts.length === 0 && <div style={{ fontSize: 13, color: C.textDim }}>You have no accounts yet.</div>}
        {accounts.map(a => (
          <label key={a.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", fontSize: 14, cursor: "pointer" }}>
            <input type="checkbox" checked={chosen.has(a.id)} disabled={!calShare.ready || busy === "acc"} onChange={() => toggleAcc(a.id)} />
            <span>{a.name}</span>
          </label>
        ))}
        <div style={{ fontSize: 11.5, color: C.textDim, marginTop: 8, lineHeight: 1.5 }}>Accounts you leave unticked stay private. A new account you add later is not shared until you tick it. Your calendar day notes are shared only when every account is ticked.</div>
      </div>
      <div style={{ ...box, marginBottom: 0 }}>
        <div style={{ fontWeight: 800, fontSize: 13.5, marginBottom: 4 }}>Who can open it</div>
        <div style={{ fontSize: 11.5, color: C.textDim, marginBottom: 8, lineHeight: 1.5 }}>All your friends can open it by default. Tap <b>Stop access</b> to block one friend. They are not told. They just see "no calendar shared".</div>
        {!calShare.blocksReady && <div style={{ color: C.yellow, fontSize: 12.5, marginBottom: 8 }}>Needs <b>stage5b_calendar_access.sql</b> to be run first.</div>}
        {friendList.length === 0 && <div style={{ fontSize: 13, color: C.textDim }}>You have no friends yet.</div>}
        {friendList.map(({ p }) => {
          const isBlocked = calShare.blocked.includes(p.user_id);
          return (
            <div key={p.user_id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0" }}>
              <FriendAvatar p={p} size={34} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.display_name || p.username}</div>
                <div style={{ fontSize: 11.5, color: isBlocked ? C.red : C.accent2 }}>{isBlocked ? "Access stopped" : "Can view"}</div>
              </div>
              <Btn small variant={isBlocked ? "primary" : "danger"} disabled={!calShare.blocksReady || busy === p.user_id} onClick={() => run(p.user_id, () => calShare.setBlocked(p.user_id, !isBlocked))} style={{ padding: "6px 12px" }}>{isBlocked ? "Allow access" : "Stop access"}</Btn>
            </div>
          );
        })}
      </div>
      {(err || calShare.err) && <div style={{ color: C.red, fontSize: 12.5, marginTop: 12 }}>{err || calShare.err}</div>}
      <Btn onClick={onClose} style={{ width: "100%", justifyContent: "center", marginTop: 16 }}>Done</Btn>
    </FriendsModalShell>
  );
}

function FriendCalendarModal({ friend, onClose }) {
  const fid = friend.p.user_id;
  const name = friend.p.display_name || friend.p.username;
  const [snap, setSnap] = useState(undefined); // undefined loading, null not shared
  const [updatedAt, setUpdatedAt] = useState(null);
  const [error, setError] = useState("");
  const [cur, setCur] = useState(new Date());
  const [acct, setAcct] = useState("all");
  const [day, setDay] = useState(null);
  const [trade, setTrade] = useState(null);

  const load = useCallback(async () => {
    const r = await supabase.from("friend_calendars").select("data, updated_at").eq("owner", fid).maybeSingle();
    if (r.error) { setError(isMissingErr(r.error) ? "Calendar sharing needs a one-time setup (stage5_calendar.sql)." : r.error.message); setSnap(null); return; }
    setError(""); setSnap(r.data ? r.data.data : null); setUpdatedAt(r.data ? r.data.updated_at : null);
  }, [fid]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [load]);
  useEffect(() => {
    const k = (e) => { if (e.key === "Escape") { if (trade) setTrade(null); else if (day) setDay(null); else onClose(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [trade, day, onClose]);

  const year = cur.getFullYear(), month = cur.getMonth();
  const toKey = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const all = (snap?.trades || []).filter(t => acct === "all" || t.account === acct);
  const byDay = {};
  all.forEach(t => { const k = String(t.date).slice(0, 10); (byDay[k] = byDay[k] || []).push(t); });
  const first = new Date(year, month, 1), dim = new Date(year, month + 1, 0).getDate(), lead = first.getDay();
  const total = Math.ceil((lead + dim) / 7) * 7;
  const cells = [];
  for (let i = 0; i < total; i++) { const d = i - lead + 1; cells.push(d >= 1 && d <= dim ? d : null); }
  const monthTrades = all.filter(t => { const dd = new Date(t.date); return dd.getMonth() === month && dd.getFullYear() === year; });
  const ms = calcStats(monthTrades);
  const netOf = (t) => t.pnl - (parseFloat(t.fees) || 0);
  const tradingDays = new Set(monthTrades.map(t => String(t.date).slice(0, 10))).size;
  const dayTrades = day ? (byDay[day] || []) : [];
  const nav = (n) => ({ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 32, height: 32, cursor: "pointer", fontSize: 16 });

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 320, background: C.bg, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: `1px solid ${C.border}`, background: C.surface }}>
        <button onClick={onClose} style={{ background: "none", border: "none", color: C.text, fontSize: 22, cursor: "pointer", padding: 0 }} aria-label="Back">←</button>
        <FriendAvatar p={friend.p} size={36} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}'s calendar</div>
          <div style={{ fontSize: 11.5, color: C.textDim }}>👁 View only{updatedAt ? ` · updated ${dayLabel(updatedAt).toLowerCase()} ${fmtClock(updatedAt)}` : ""}</div>
        </div>
        <Btn small variant="ghost" onClick={load}>Refresh</Btn>
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
        <div style={{ maxWidth: 900, margin: "0 auto" }}>
          {snap === undefined && <div style={{ color: C.textDim, padding: 30, textAlign: "center" }}>Loading…</div>}
          {snap === null && (
            <Card><div style={{ textAlign: "center", padding: 20 }}>
              <div style={{ fontSize: 34, marginBottom: 8 }}>📅</div>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>{error ? "Can't open this calendar" : `${name} hasn't shared a calendar`}</div>
              <div style={{ color: C.textMuted, fontSize: 13, lineHeight: 1.6 }}>{error || "They can turn on sharing in Friends → their profile picture → Edit profile."}</div>
            </div></Card>
          )}
          {snap && <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
              <button onClick={() => setCur(new Date(year, month - 1, 1))} style={nav()}>‹</button>
              <div style={{ fontSize: 17, fontWeight: 800 }}>{cur.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</div>
              <button onClick={() => setCur(new Date(year, month + 1, 1))} style={nav()}>›</button>
              <button onClick={() => setCur(new Date())} style={{ ...nav(), width: "auto", padding: "0 12px", fontSize: 12, color: C.textMuted }}>Today</button>
              <div style={{ flex: 1 }} />
              {(snap.accounts || []).length > 1 && (
                <select value={acct} onChange={e => setAcct(e.target.value)} style={{ background: C.surfaceHigh, color: C.text, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 10px", fontSize: 12.5 }}>
                  <option value="all">All accounts</option>
                  {snap.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10, marginBottom: 14 }}>
              {[["Net P&L", fmt$(ms.netPnl), ms.netPnl >= 0 ? C.accent : C.red], ["Trades", monthTrades.length, C.text], ["Trading days", tradingDays, C.text], ["Win rate", `${ms.winRate.toFixed(0)}%`, C.text]].map(([k, v, col]) => (
                <div key={k} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 12px" }}>
                  <div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 3 }}>{k}</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 800, color: col }}>{v}</div>
                </div>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 5, marginBottom: 5 }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => <div key={d} style={{ textAlign: "center", fontSize: 11, color: C.textMuted, fontWeight: 700, padding: "7px 0", background: C.surfaceHigh, borderRadius: 8 }}>{d}</div>)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 5 }}>
              {cells.map((d, i) => {
                if (!d) return <div key={i} />;
                const k = toKey(year, month, d), dt = byDay[k] || [];
                const pnl = dt.reduce((a, t) => a + netOf(t), 0), has = dt.length > 0;
                const isToday = new Date().toDateString() === new Date(year, month, d).toDateString();
                return (
                  <div key={i} onClick={() => setDay(k)} style={{
                    minHeight: 70, borderRadius: 10, padding: "6px 8px", cursor: "pointer", boxSizing: "border-box", position: "relative",
                    background: !has ? C.surfaceHigh : pnl >= 0 ? `${C.accent}1c` : `${C.red}1c`,
                    border: isToday ? "2px solid #8b5cf6" : `1px solid ${!has ? C.border : pnl >= 0 ? C.accent + "70" : C.red + "70"}`,
                    display: "flex", flexDirection: "column", justifyContent: "space-between",
                  }}>
                    <div style={{ fontSize: 11, color: C.textDim, fontWeight: 600, textAlign: "right" }}>{d}</div>
                    {snap.dayNotes && snap.dayNotes[k] && <span style={{ position: "absolute", top: 4, left: 6, fontSize: 10 }}>📝</span>}
                    {has && <div>
                      <div className="mono" style={{ fontSize: 12.5, fontWeight: 800, color: pnl >= 0 ? C.accent : C.red }}>{pnl >= 0 ? "+" : "-"}${Math.abs(pnl).toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
                      <div style={{ fontSize: 10, color: C.textMuted }}>{dt.length} trade{dt.length !== 1 ? "s" : ""}</div>
                    </div>}
                  </div>
                );
              })}
            </div>
          </>}
        </div>
      </div>

      {day && !trade && (
        <div style={{ position: "fixed", inset: 0, zIndex: 330, background: "#000b", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={e => e.target === e.currentTarget && setDay(null)}>
          <div style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", maxWidth: 480, maxHeight: "86vh", overflowY: "auto", padding: 18 }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <div style={{ flex: 1, fontWeight: 800, fontSize: 16 }}>{fmtDate(day + "T12:00:00")}</div>
              <button onClick={() => setDay(null)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
            </div>
            {snap?.dayNotes?.[day] && <div style={{ padding: 12, background: C.surfaceHigh, borderRadius: 10, fontSize: 13.5, color: C.textMuted, lineHeight: 1.6, whiteSpace: "pre-wrap", marginBottom: 12 }}>📝 {snap.dayNotes[day]}</div>}
            {dayTrades.length === 0 && <div style={{ color: C.textDim, fontSize: 13.5, padding: "10px 0" }}>No trades on this day.</div>}
            {dayTrades.map((t, i) => (
              <div key={t.id || i} onClick={() => setTrade(t)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", marginBottom: 6, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, cursor: "pointer" }}>
                <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
                <div style={{ flex: 1, fontWeight: 700, fontSize: 14 }}>{t.symbol}{(t.screenshots || []).length > 0 && <span style={{ marginLeft: 8, fontSize: 11, color: C.textDim }}>🖼 {t.screenshots.length}</span>}</div>
                <div className="mono" style={{ fontWeight: 800, color: outcomeColor(t.outcome, netOf(t)) }}>{fmt$(netOf(t))}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      {trade && (
        <div style={{ position: "fixed", inset: 0, zIndex: 340, background: C.bg, overflowY: "auto" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: `1px solid ${C.border}`, background: C.surface, position: "sticky", top: 0, zIndex: 1 }}>
            <button onClick={() => setTrade(null)} style={{ background: "none", border: "none", color: C.text, fontSize: 22, cursor: "pointer", padding: 0 }} aria-label="Back">←</button>
            <div style={{ fontWeight: 800 }}>{name}'s trade · 👁 View only</div>
          </div>
          <div style={{ maxWidth: 680, margin: "0 auto", padding: 20 }}><SharedTradeBody trade={trade} /></div>
        </div>
      )}
    </div>, document.body);
}

// ─── SIDEBAR ──────────────────────────────────────────────────────────────────
const NAV = [
  { id: "dashboard", icon: <NavIcon name="dashboard" />, label: "Dashboard" },
  { id: "journal", icon: <NavIcon name="journal" />, label: "Trades" },
  { id: "preparation", icon: <NavIcon name="preparation" />, label: "Preparation" },
  { id: "checklist", icon: <NavIcon name="checklist" />, label: "Checklist" },
  { id: "news", icon: <NavIcon name="news" />, label: "News" },
  { id: "markethours", icon: <NavIcon name="globe" />, label: "Market Hours" },
  { id: "friends", icon: <NavIcon name="friends" />, label: "Friends" },
  { id: "strategies", icon: <NavIcon name="strategies" />, label: "Playbook" },
  { id: "analytics", icon: <NavIcon name="analytics" />, label: "Analytics", plus: true },
  { id: "myrecord", icon: <NavIcon name="myrecord" />, label: "My Record", plus: true },
  { id: "mynotes", icon: <NavIcon name="mynotes" />, label: "My Notes", plus: true },
  { id: "emotions", icon: <NavIcon name="emotions" />, label: "Edge Score", plus: true },
  { id: "finances", icon: <NavIcon name="finances" />, label: "Prop Firms", plus: true },
  { id: "livecapital", icon: <NavIcon name="livecapital" />, label: "Live Capital", plus: true },
];

// Nav items grouped into labeled sections for the redesigned sidebar.
const NAV_GROUPS = [
  { label: "Overview", ids: ["dashboard", "journal", "preparation", "checklist", "news", "markethours"] },
  { label: "Community", ids: ["friends"] },
  { label: "Growth", ids: ["strategies", "analytics", "myrecord"] },
  { label: "Journal Plus", ids: ["mynotes", "emotions", "finances", "livecapital"] },
];

function Sidebar({ page, setPage, state, dispatch, mobileNavOpen, onClose, friendsBadge = 0 }) {
  const ritualDue = state.ritual?.enabled !== false && !state.ritualLog?.[ritualKeyFor(new Date())];
  const navItems = NAV.filter(n => n.id !== "preparation" || state.ritual?.enabled !== false);
  const byId = Object.fromEntries(navItems.map(n => [n.id, n]));
  const groups = NAV_GROUPS.map(g => ({ ...g, items: g.ids.map(id => byId[id]).filter(Boolean) })).filter(g => g.items.length);

  const NavRow = (n) => (
    <div key={n.id} onClick={() => { setPage(n.id); onClose && onClose(); }} style={{
      display: "flex", alignItems: "center", gap: 10, padding: "9px 10px", borderRadius: 10, cursor: "pointer",
      marginBottom: 2, position: "relative",
      background: page === n.id ? C.accentDim : "transparent",
      color: page === n.id ? C.accent : C.textMuted,
      fontWeight: page === n.id ? 700 : 500, fontSize: 13.5,
      boxShadow: page === n.id ? `inset 3px 0 0 ${C.accent}` : "inset 3px 0 0 transparent",
      transition: "background 0.12s, color 0.12s",
    }}
      onMouseEnter={e => { if (page !== n.id) e.currentTarget.style.background = C.surfaceHigh; }}
      onMouseLeave={e => { if (page !== n.id) e.currentTarget.style.background = "transparent"; }}>
      <span style={{ width: 18, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, opacity: page === n.id ? 1 : 0.75 }}>{n.icon}</span>
      <span style={{ flex: 1 }}>{n.label}</span>
      {n.id === "friends" && friendsBadge > 0 && <span style={{ minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: C.red, color: "#fff", fontSize: 10.5, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, boxShadow: `0 0 6px ${C.red}` }}>{friendsBadge > 9 ? "9+" : friendsBadge}</span>}
      {n.id === "preparation" && ritualDue && <span style={{ width: 7, height: 7, borderRadius: "50%", background: C.red, flexShrink: 0, boxShadow: `0 0 6px ${C.red}` }} />}
      {n.plus && !isPlus(state) && <PlusBadge small />}
    </div>
  );

  return (
    <>
      {mobileNavOpen && <div className="sidebar-scrim" onClick={onClose} />}
      <div className={`app-sidebar${mobileNavOpen ? " open" : ""}`} style={{ width: 232, minWidth: 232, background: C.sidebar, borderRight: `1px solid ${C.border}`, display: "flex", flexDirection: "column", height: "100%" }}>
        <div style={{ padding: "18px 16px", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <img src={C.logoUrl} alt={"DR. JOURNAL"} style={{ width: 64, height: 64, borderRadius: 14, objectFit: "cover", boxShadow: `0 0 0 1px ${C.border}, 0 0 14px ${C.accent}33`, flexShrink: 0 }} />
          <button onClick={onClose} className="sidebar-close-btn" style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer", display: "none" }}>×</button>
        </div>
        <div style={{ padding: "12px 8px", flex: 1, overflowY: "auto" }}>
          {groups.map((g, gi) => (
            <div key={g.label} style={{ marginBottom: gi < groups.length - 1 ? 16 : 0 }}>
              <div style={{ fontSize: 9, color: C.textDim, fontWeight: 700, letterSpacing: 1.5, textTransform: "uppercase", padding: "4px 10px 6px" }}>{g.label}</div>
              {g.items.map(NavRow)}
            </div>
          ))}
        </div>
        <div style={{ borderTop: `1px solid ${C.border}`, padding: "12px 10px" }}>
          <Btn variant="tealOutline" onClick={() => openAddTrade(state, dispatch)} style={{ width: "100%", justifyContent: "center", fontSize: 13, marginBottom: 8, borderRadius: 10 }}>+ Add Trade</Btn>
          <button onClick={() => { if (!isPlus(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); onClose && onClose(); return; } setPage("import"); onClose && onClose(); }} style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, background: `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)`, border: "none", borderRadius: 10, color: "#000", fontSize: 12, fontWeight: 700, padding: 9, cursor: "pointer", marginBottom: 10, opacity: page === "import" ? 1 : 0.9, boxShadow: page === "import" ? `0 0 0 2px ${C.accent}55` : "none" }}>Import Trades {!isPlus(state) && <PlusBadge small />}</button>
          <button onClick={async () => { await supabase.auth.signOut(); dispatch({ type: "LOGOUT" }); }} style={{ width: "100%", background: "transparent", border: `1px solid ${C.border}`, borderRadius: 10, color: C.textMuted, fontSize: 13, fontWeight: 600, padding: 9, cursor: "pointer" }}>Sign Out</button>
        </div>
      </div>
    </>
  );
}

// ─── SCREENSHOT UPLOAD ────────────────────────────────────────────────────────
// Chart timeframes a screenshot can be tagged with — shown as a dropdown on
// each thumbnail so it's clear which timeframe each chart is, both for the
// trader's own reference and for anyone they share the trade with.
const TIMEFRAME_OPTIONS = ["1m", "5m", "15m", "30m", "1H", "4H", "1D", "1W"];
const GRID_DEFAULT_TIMEFRAMES = ["15m", "30m", "1H", "4H"];

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}
// Draws `img` into the ctx rect (x,y,w,h) using "cover" fit (crop to fill,
// no distortion) — same behavior as CSS object-fit: cover.
function drawImageCover(ctx, img, x, y, w, h) {
  const ir = img.width / img.height, cr = w / h;
  let sx, sy, sw, sh;
  if (ir > cr) { sh = img.height; sw = sh * cr; sx = (img.width - sw) / 2; sy = 0; }
  else { sw = img.width; sh = sw / cr; sx = 0; sy = (img.height - sh) / 2; }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}
// Combines up to 4 chart screenshots into a single 2×2 grid image, labeling
// each quadrant with its timeframe. Empty quadrants are left blank. Returns
// a JPEG Blob ready to upload as one screenshot.
async function combineGridImages(slots) {
  const cw = 1280, ch = 720, cellW = cw / 2, cellH = ch / 2;
  const canvas = document.createElement("canvas");
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0b1220"; ctx.fillRect(0, 0, cw, ch);
  const positions = [[0, 0], [cellW, 0], [0, cellH], [cellW, cellH]];
  for (let i = 0; i < 4; i++) {
    const slot = slots[i];
    const [x, y] = positions[i];
    if (slot?.file) {
      try { drawImageCover(ctx, await loadImageFromFile(slot.file), x, y, cellW, cellH); }
      catch { ctx.fillStyle = "#1a2338"; ctx.fillRect(x, y, cellW, cellH); }
    } else {
      ctx.fillStyle = "#1a2338"; ctx.fillRect(x, y, cellW, cellH);
    }
    if (slot?.timeframe) {
      ctx.font = "bold 22px sans-serif";
      const label = slot.timeframe, padX = 10, boxW = ctx.measureText(label).width + padX * 2;
      ctx.fillStyle = "#000000cc"; ctx.fillRect(x + 10, y + 10, boxW, 34);
      ctx.fillStyle = "#ffffff"; ctx.fillText(label, x + 10 + padX, y + 34);
    }
  }
  ctx.strokeStyle = "#ffffff26"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(cellW, 0); ctx.lineTo(cellW, ch); ctx.moveTo(0, cellH); ctx.lineTo(cw, cellH); ctx.stroke();
  return new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
}

// ── Linked screenshots (no Supabase storage used) ─────────────────────────────
// Turns a pasted link into the picture to display. TradingView snapshot links
// (tradingview.com/x/<id>) map to s3.tradingview.com/snapshots/<first letter>/<id>.png;
// direct image links are used as they are. Returns null if the link can't be
// turned into a picture.
function resolveShotLink(raw) {
  let link = (raw || "").trim();
  if (!link) return null;
  if (!/^https?:\/\//i.test(link)) link = "https://" + link;
  let u;
  try { u = new URL(link); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const tv = u.hostname.match(/(^|\.)tradingview\.com$/i) && u.pathname.match(/^\/x\/([A-Za-z0-9]+)\/?$/);
  if (tv) return { linkUrl: `https://www.tradingview.com/x/${tv[2] || tv[1]}/`, imageUrl: `https://s3.tradingview.com/snapshots/${tv[tv.length - 1][0].toLowerCase()}/${tv[tv.length - 1]}.png`, source: "tradingview" };
  if (/\.(png|jpe?g|webp|gif)$/i.test(u.pathname)) return { linkUrl: u.href, imageUrl: u.href, source: "image" };
  return null;
}

// Shows a screenshot; if the picture can't load (deleted, blocked, bad link)
// it becomes a tappable "Open chart" tile instead of a broken image.
function ShotImg({ s, style, onClick, alt = "" }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [s.url]);
  if (failed) {
    return (
      <a href={s.linkUrl || s.url} target="_blank" rel="noopener noreferrer"
        style={{ ...style, aspectRatio: "16/9", display: "flex", alignItems: "center", justifyContent: "center", background: C.surfaceHigh, color: C.accent, fontSize: 12, fontWeight: 700, textDecoration: "none", textAlign: "center", padding: 8 }}>
        🔗 Chart preview unavailable — tap to open ↗
      </a>
    );
  }
  return <img src={s.url} alt={alt} referrerPolicy="no-referrer" onError={() => setFailed(true)} style={style} onClick={onClick} />;
}

function ScreenshotUploader({ screenshots = [], onChange, max = 4, locked, userId }) {
  const fileRef = useRef();
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState("");
  const [mode, setMode] = useState("single"); // "single" | "grid"
  const [gridSlots, setGridSlots] = useState(GRID_DEFAULT_TIMEFRAMES.map(tf => ({ timeframe: tf, file: null, preview: null })));
  const [combining, setCombining] = useState(false);
  const [gridSuccess, setGridSuccess] = useState(false);
  const [linkText, setLinkText] = useState("");
  const [linkTimeframe, setLinkTimeframe] = useState("");

  const addLink = () => {
    if (remainingSlots < 1) return;
    const r = resolveShotLink(linkText);
    if (!r) { setError("Paste a TradingView snapshot link (it looks like tradingview.com/x/…) or a direct link to an image (.png, .jpg)."); return; }
    if (screenshots.some(s => s.linkUrl === r.linkUrl)) { setError("That link is already added."); return; }
    setError("");
    onChange([...screenshots, { id: Date.now() + Math.random(), url: r.imageUrl, linkUrl: r.linkUrl, name: r.source === "tradingview" ? "TradingView snapshot" : "Linked image", timeframe: linkTimeframe, isLink: true }]);
    setLinkText("");
  };

  const handleFiles = async (files) => {
    const remaining = max - screenshots.length;
    const toProcess = Array.from(files).slice(0, remaining);
    if (!toProcess.length) return;
    setError(files.length > remaining ? `Only ${remaining} more screenshot${remaining !== 1 ? "s" : ""} allowed — extra files were skipped.` : "");
    setUploading(true);
    setProgress({ done: 0, total: toProcess.length });

    const results = await Promise.allSettled(toProcess.map(async (file) => {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = `${userId || "anon"}/${Date.now()}_${Math.random().toString(36).slice(2)}_${safeName}`;
      const { error: uploadErr } = await supabase.storage.from("trade-screenshots").upload(path, file, { cacheControl: "3600", upsert: false });
      if (uploadErr) throw uploadErr;
      const { data } = supabase.storage.from("trade-screenshots").getPublicUrl(path);
      setProgress(p => ({ ...p, done: p.done + 1 }));
      return { id: Date.now() + Math.random(), url: data.publicUrl, name: file.name, path, timeframe: "" };
    }));

    const uploaded = results.filter(r => r.status === "fulfilled").map(r => r.value);
    const failed = results.filter(r => r.status === "rejected");
    if (failed.length) setError(`${failed.length} file${failed.length !== 1 ? "s" : ""} failed to upload.`);
    if (uploaded.length) onChange([...screenshots, ...uploaded]);
    setUploading(false);
  };

  const remove = async (s) => {
    onChange(screenshots.filter(x => x.id !== s.id));
    if (s.path) { try { await supabase.storage.from("trade-screenshots").remove([s.path]); } catch {} }
  };

  const setTimeframe = (s, timeframe) => onChange(screenshots.map(x => x.id === s.id ? { ...x, timeframe } : x));

  const remainingSlots = max - screenshots.length;

  // ── 2×2 Grid builder ──────────────────────────────────────────────────
  const setSlotFile = (i, file) => {
    if (!file || !file.type?.startsWith("image/")) return;
    setGridSlots(slots => slots.map((s, idx) => {
      if (idx !== i) return s;
      if (s.preview) URL.revokeObjectURL(s.preview);
      return { ...s, file, preview: URL.createObjectURL(file) };
    }));
  };
  const clearSlot = (i) => setGridSlots(slots => slots.map((s, idx) => {
    if (idx !== i) return s;
    if (s.preview) URL.revokeObjectURL(s.preview);
    return { ...s, file: null, preview: null };
  }));
  const setSlotTimeframe = (i, tf) => setGridSlots(slots => slots.map((s, idx) => idx === i ? { ...s, timeframe: tf } : s));
  const handleSlotDrop = (i, e) => { e.preventDefault(); setSlotFile(i, e.dataTransfer.files?.[0]); };
  const handleSlotPaste = (i, e) => {
    const item = Array.from(e.clipboardData?.items || []).find(it => it.type?.startsWith("image/"));
    if (item) { e.preventDefault(); setSlotFile(i, item.getAsFile()); }
  };

  const filledCount = gridSlots.filter(s => s.file).length;
  const combineAndAttach = async () => {
    if (!filledCount || remainingSlots < 1) return;
    setCombining(true); setError("");
    try {
      const blob = await combineGridImages(gridSlots);
      const path = `${userId || "anon"}/${Date.now()}_${Math.random().toString(36).slice(2)}_grid.jpg`;
      const { error: uploadErr } = await supabase.storage.from("trade-screenshots").upload(path, blob, { cacheControl: "3600", upsert: false, contentType: "image/jpeg" });
      if (uploadErr) throw uploadErr;
      const { data } = supabase.storage.from("trade-screenshots").getPublicUrl(path);
      const label = gridSlots.filter(s => s.file).map(s => s.timeframe).join(" / ");
      onChange([...screenshots, { id: Date.now() + Math.random(), url: data.publicUrl, name: "2x2-grid.jpg", path, timeframe: label, isGrid: true }]);
      gridSlots.forEach(s => s.preview && URL.revokeObjectURL(s.preview));
      setGridSlots(GRID_DEFAULT_TIMEFRAMES.map(tf => ({ timeframe: tf, file: null, preview: null })));
      setGridSuccess(true);
      setTimeout(() => setGridSuccess(false), 2500);
    } catch {
      setError("Couldn't combine and upload the grid image. Try again.");
    }
    setCombining(false);
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <SectionLabel>Trade Screenshot ({screenshots.length}/{max})</SectionLabel>
        <Badge color={C.accent}>NEW!</Badge>
        {locked && <PlusBadge small />}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <button onClick={() => setMode("single")} style={{ flex: 1, padding: "10px 14px", borderRadius: 9, border: `1px solid ${mode === "single" ? C.accent : C.border}`, background: mode === "single" ? C.accent : "transparent", color: mode === "single" ? "#04110c" : C.textMuted, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Single Screenshot</button>
        <button onClick={() => setMode("grid")} style={{ flex: 1, padding: "10px 14px", borderRadius: 9, border: `1px solid ${mode === "grid" ? C.accent : C.border}`, background: mode === "grid" ? C.accent : "transparent", color: mode === "grid" ? "#04110c" : C.textMuted, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>2×2 Chart Grid</button>
        <button onClick={() => setMode("link")} style={{ flex: 1, padding: "10px 14px", borderRadius: 9, border: `1px solid ${mode === "link" ? C.accent : C.border}`, background: mode === "link" ? C.accent : "transparent", color: mode === "link" ? "#04110c" : C.textMuted, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>🔗 Paste Link</button>
      </div>

      {mode === "link" ? (
        <>
          <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 12, lineHeight: 1.5 }}>
            Paste a TradingView snapshot link (camera icon → Copy link) and it shows as a picture here, without using any storage. Pick the timeframe, then tap Add.
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 10 }}>
            {screenshots.map(s => (
              <div key={s.id} style={{ position: "relative", borderRadius: 8, overflow: "hidden", border: `1px solid ${C.border}`, aspectRatio: "16/9" }}>
                <ShotImg s={s} alt={s.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                <button onClick={() => remove(s)} style={{ position: "absolute", top: 4, right: 4, background: "#000b", border: "none", borderRadius: "50%", color: C.red, width: 22, height: 22, fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
                <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "#000c", color: "#fff", fontSize: 10.5, fontWeight: 800, padding: "5px 6px", textAlign: "center" }}>{s.isGrid ? `⊞ ${s.timeframe}` : `${s.isLink ? "🔗 " : ""}${s.timeframe || "No timeframe"}`}</div>
              </div>
            ))}
          </div>
          {remainingSlots > 0 ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select value={linkTimeframe} onChange={e => setLinkTimeframe(e.target.value)}
                style={{ background: C.accent, color: "#04110c", border: "none", borderRadius: 8, fontSize: 12, fontWeight: 800, padding: "9px 10px", cursor: "pointer", outline: "none" }}>
                <option value="">Timeframe…</option>
                {TIMEFRAME_OPTIONS.map(tf => <option key={tf} value={tf}>{tf}</option>)}
              </select>
              <input value={linkText} onChange={e => { setLinkText(e.target.value); setError(""); }} onKeyDown={e => { if (e.key === "Enter") addLink(); }}
                placeholder="https://www.tradingview.com/x/…" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                style={{ flex: 1, minWidth: 180, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 13, padding: "9px 12px", outline: "none" }} />
              <Btn variant="gradient" disabled={!linkText.trim()} onClick={addLink}>Add link</Btn>
            </div>
          ) : (
            <div style={{ fontSize: 11, color: C.textDim }}>You're at your screenshot limit — remove one to add a link.</div>
          )}
        </>
      ) : mode === "single" ? (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 10 }}>
            {screenshots.map(s => (
              <div key={s.id} style={{ position: "relative", borderRadius: 8, overflow: "hidden", border: `1px solid ${C.border}`, aspectRatio: "16/9" }}>
                <ShotImg s={s} alt={s.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                {s.isLink && <div style={{ position: "absolute", top: 4, left: 4, background: "#000b", color: "#fff", borderRadius: 6, fontSize: 10, fontWeight: 800, padding: "2px 6px" }}>🔗 Link</div>}
                <button onClick={() => remove(s)} style={{ position: "absolute", top: 4, right: 4, background: "#000b", border: "none", borderRadius: "50%", color: C.red, width: 22, height: 22, fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
                {s.isGrid ? (
                  <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "#000c", color: "#fff", fontSize: 10.5, fontWeight: 800, padding: "5px 6px", textAlign: "center" }}>⊞ {s.timeframe}</div>
                ) : (
                  <select value={s.timeframe || ""} onChange={e => setTimeframe(s, e.target.value)} onClick={e => e.stopPropagation()}
                    style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: s.timeframe ? "#000c" : C.accent, color: s.timeframe ? "#fff" : "#04110c", border: "none", fontSize: 11, fontWeight: 800, padding: "5px 6px", cursor: "pointer", outline: "none", appearance: "auto" }}>
                    <option value="">Timeframe…</option>
                    {TIMEFRAME_OPTIONS.map(tf => <option key={tf} value={tf}>{tf}</option>)}
                  </select>
                )}
              </div>
            ))}
            {remainingSlots > 0 && (
              <div onClick={() => !uploading && fileRef.current?.click()} style={{ border: `2px dashed ${C.border}`, borderRadius: 8, aspectRatio: "16/9", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", cursor: uploading ? "wait" : "pointer", gap: 4, color: C.textDim, fontSize: 12 }}>
                {uploading ? <span>Uploading {progress.done}/{progress.total}…</span> : <><span style={{ fontSize: 22 }}>↑</span><span>Upload / Drop Screenshot</span></>}
              </div>
            )}
          </div>
          {screenshots.some(s => !s.timeframe && !s.isGrid) && <div style={{ fontSize: 11, color: C.textDim, marginBottom: 4 }}>Tag each chart's timeframe below so it's clear which is which when you share.</div>}
          {remainingSlots > 1 && <div style={{ fontSize: 11, color: C.textDim, marginBottom: 4 }}>Tip: tap "Upload / Drop Screenshot" → choose "Photo Library" → select up to {remainingSlots} images at once before tapping Add.</div>}
          <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => { handleFiles(e.target.files); e.target.value = ""; }} />
        </>
      ) : (
        <>
          <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 12, lineHeight: 1.5 }}>
            Click a timeframe slot to upload, paste (Ctrl+V / ⌘+V), or drag & drop a screenshot. Combine them into one 2×2 image.
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
            {gridSlots.map((s, i) => (
              <div key={i} tabIndex={0}
                onPaste={e => handleSlotPaste(i, e)}
                onDragOver={e => e.preventDefault()}
                onDrop={e => handleSlotDrop(i, e)}
                onClick={() => !s.file && !combining && document.getElementById(`grid-slot-input-${i}`)?.click()}
                style={{ position: "relative", borderRadius: 10, overflow: "hidden", border: `1px solid ${C.border}`, aspectRatio: "16/10", background: C.surfaceHigh, cursor: s.file ? "default" : "pointer", outline: "none" }}>
                {s.preview ? (
                  <img src={s.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                ) : (
                  <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, color: C.textDim, fontSize: 12 }}>
                    <span style={{ fontSize: 18 }}>⇪</span>
                    <span>Upload / Drop</span>
                  </div>
                )}
                <select value={s.timeframe} onClick={e => e.stopPropagation()} onChange={e => setSlotTimeframe(i, e.target.value)}
                  style={{ position: "absolute", top: 6, left: 6, background: C.accent, color: "#04110c", border: "none", borderRadius: 6, fontSize: 11, fontWeight: 800, padding: "3px 6px", cursor: "pointer", outline: "none" }}>
                  {TIMEFRAME_OPTIONS.map(tf => <option key={tf} value={tf}>{tf}</option>)}
                </select>
                {s.file && <button onClick={e => { e.stopPropagation(); clearSlot(i); }} style={{ position: "absolute", top: 6, right: 6, background: "#000b", border: "none", borderRadius: "50%", color: C.red, width: 22, height: 22, fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>}
                <input id={`grid-slot-input-${i}`} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { setSlotFile(i, e.target.files[0]); e.target.value = ""; }} />
              </div>
            ))}
          </div>
          <Btn variant="gradient" style={{ width: "100%", justifyContent: "center" }} disabled={!filledCount || combining || remainingSlots < 1} onClick={combineAndAttach}>
            {combining ? "Combining…" : gridSuccess ? "✓ Attached!" : "⊞ Combine Images & Attach"}
          </Btn>
          {remainingSlots < 1 && <div style={{ fontSize: 11, color: C.textDim, marginTop: 6 }}>You're at your screenshot limit — remove one to attach a new grid.</div>}
        </>
      )}
      {error && <div style={{ fontSize: 11, color: C.red, marginTop: 8 }}>{error}</div>}
      {locked && screenshots.length >= max && <div style={{ fontSize: 11, color: C.textDim, marginTop: 4 }}>Journal Basic allows {max} screenshot per trade. Upgrade to Journal Plus for up to 6.</div>}
    </div>
  );
}

// ─── ADD/EDIT TRADE MODAL (TradeSet-style) ────────────────────────────────────
// Picks readable text (dark or white) for an arbitrary background hex color,
// so per-item colored buttons (setup/timeframe/mood/exit behavior) stay legible.
function textColorFor(hex) {
  if (!hex || hex[0] !== "#") return "#001018";
  let c = hex.slice(1);
  if (c.length === 3) c = c.split("").map(ch => ch + ch).join("");
  if (c.length !== 6) return "#001018";
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? "#001018" : "#fff";
}
const segBtnStyle = (active, activeColor, activeText = "#001018") => ({
  position: "relative", padding: "13px 14px", borderRadius: 10, cursor: "pointer",
  border: `1.5px solid ${active ? activeColor : C.border}`,
  background: active ? activeColor : C.surfaceHigh,
  color: active ? activeText : C.textMuted,
  fontWeight: 700, fontSize: 14, transition: "all 0.15s",
  boxShadow: active ? `0 0 0 3px ${activeColor}22` : "none",
  width: "100%", minWidth: 0, boxSizing: "border-box", overflowWrap: "break-word", wordBreak: "break-word",
});
const SegBadge = ({ color, textColor = "#001018", muted, children }) => (
  <span style={{ position: "absolute", top: -9, right: -6, background: muted ? "#0a0c10" : color, color: muted ? C.textMuted : textColor, border: muted ? `1px solid ${C.border}` : "none", fontSize: 9, fontWeight: 800, padding: "2px 6px", borderRadius: 20, letterSpacing: 0.4 }}>{children}</span>
);
const ModalField = ({ label, sub, children }) => (
  <div style={{ minWidth: 0 }}>
    <div style={{ fontSize: 13, fontWeight: 700, color: C.text, marginBottom: 8 }}>{label}{sub && <span style={{ fontWeight: 400, color: C.textDim, fontSize: 11 }}> ({sub})</span>}</div>
    {children}
  </div>
);
const modalInputStyle = { width: "100%", minWidth: 0, background: C.surfaceHigh, border: `1.5px solid ${C.border}`, borderRadius: 10, color: C.text, padding: "12px 14px", fontSize: 14, outline: "none", fontFamily: "inherit", boxSizing: "border-box" };
const modalDateTimeInputStyle = { ...modalInputStyle, colorScheme: "dark" };
const ModalSelect = ({ label, badge, value, onChange, options, valueColor, placeholder }) => (
  <div style={{ minWidth: 0 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
      <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{label}</span>
      {badge && <span style={{ background: C.accentDim, color: C.accent, fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 20, letterSpacing: 0.4 }}>{badge}</span>}
    </div>
    <select value={value || ""} onChange={e => onChange(e.target.value)} style={{ ...modalInputStyle, fontWeight: 700, color: value ? (valueColor || C.text) : C.textDim, cursor: "pointer" }}>
      <option value="">{placeholder || `Select ${label}`}</option>
      {options.map(o => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
    </select>
  </div>
);
const ModalDivider = () => <div style={{ height: 2, borderRadius: 2, margin: "22px 0", background: `linear-gradient(90deg, ${C.blue}, ${C.purple}, ${C.accent2})`, opacity: 0.5 }} />;

// ─── TIME PICKER (Entry / Exit time) ─────────────────────────────────────
// Replaces the native <input type="time"> with a typeable + grouped
// quick-pick dropdown: type a time like "9:30 AM" and hit Enter, or tap a
// preset grouped by part of the trading day. Internally still stores/reads
// 24hr "HH:MM" — the same format holdMinutes(), share cards, etc. expect —
// only the display and quick-pick labels are 12hr.
function to12Hour(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return "";
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}
function parseTimeInput(text) {
  if (!text) return null;
  const s = text.trim().toLowerCase().replace(/\s+/g, "");
  const m = s.match(/^(\d{1,2}):?(\d{2})?(am|pm)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const period = m[3];
  if (isNaN(h) || isNaN(min) || min > 59) return null;
  if (period) {
    if (h < 1 || h > 12) return null;
    if (period === "pm" && h !== 12) h += 12;
    if (period === "am" && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
// Quick-pick times grouped the way a trader thinks about the day.
const TIME_PICKER_SECTIONS = [
  { label: "Pre-Market", times: ["07:00", "07:30", "08:00", "08:30"] },
  { label: "Market Open", times: ["09:30", "09:45", "10:00", "10:30"] },
  { label: "Midday", times: ["11:00", "11:30", "12:00", "12:30"] },
  { label: "Afternoon", times: ["13:00", "13:30", "14:00", "14:30"] },
  { label: "Market Close", times: ["15:00", "15:30", "15:45", "16:00"] },
  { label: "After Hours", times: ["16:30", "17:00", "18:00", "20:00"] },
];

function TimePicker({ value, onChange, placeholder = "Select time" }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const inputRef = useRef(null);

  const commit = (hhmm) => { onChange(hhmm); setOpen(false); setTyped(""); };
  const handleKeyDown = (e) => {
    if (e.key === "Enter") {
      const parsed = parseTimeInput(typed);
      if (parsed) commit(parsed);
    } else if (e.key === "Escape") { setOpen(false); setTyped(""); }
  };

  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 10); }, [open]);

  return (
    <div style={{ position: "relative" }}>
      {/* Trigger styled like the app's pill buttons (same shape/weight as "+ Add Trade") instead of a plain native time input */}
      <button type="button" onClick={() => setOpen(o => !o)} style={{
        width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 7,
        background: open ? C.accentDim : C.surfaceHigh, border: `1.5px solid ${open ? C.accent : C.border}`,
        borderRadius: 10, color: value ? C.text : C.textDim, fontWeight: 700, fontSize: 13,
        padding: "12px 10px", cursor: "pointer", fontFamily: "inherit", transition: "all 0.12s",
      }}>
        <span style={{ fontSize: 13 }}>🕐</span>
        {value ? to12Hour(value) : placeholder}
      </button>
      {open && (
        <>
          <div onClick={() => { setOpen(false); setTyped(""); }} style={{ position: "fixed", inset: 0, zIndex: 149 }} />
          <div className="fade-in" style={{
            position: "absolute", top: "calc(100% + 6px)", left: 0, width: 230, maxWidth: "80vw",
            background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 10,
            boxShadow: "0 16px 40px #000a", zIndex: 150,
          }}>
            <input ref={inputRef} value={typed} onChange={e => setTyped(e.target.value)} onKeyDown={handleKeyDown}
              placeholder={'Type time, e.g. "9:30 AM" then Enter'}
              style={{ width: "100%", boxSizing: "border-box", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "9px 11px", fontSize: 12.5, outline: "none", fontFamily: "inherit", marginBottom: 6 }}
              onFocus={e => e.target.style.borderColor = C.accent} onBlur={e => e.target.style.borderColor = C.border} />
            <div style={{ fontSize: 10.5, color: C.textDim, marginBottom: 10, textAlign: "center" }}>Press Enter to confirm, or pick below</div>
            <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, paddingRight: 2 }}>
              {TIME_PICKER_SECTIONS.map(sec => (
                <div key={sec.label}>
                  <div style={{ fontSize: 9.5, color: C.textDim, fontWeight: 800, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>{sec.label}</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    {sec.times.map(t => {
                      const active = value === t;
                      return (
                        <button key={t} type="button" onClick={() => commit(t)} style={{
                          background: active ? C.accent : C.surfaceHigh, color: active ? "#001018" : C.text,
                          border: `1px solid ${active ? C.accent : C.border}`, borderRadius: 8, padding: "7px 0",
                          fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit",
                        }}>{to12Hour(t)}</button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// Timeframe entry options shown in the Add Trade modal. Kept as a constant and
// merged with whatever is saved in state, so existing users get the new
// options without a schema migration (which would reset their sessions/emotions).
const TIMEFRAME_ENTRY_OPTIONS = ["1 min", "5 min", "15 min", "30 min", "1 hr", "4 hr"];

function AddTradeModal({ state, dispatch }) {
  const { accounts, strategies, sessions, emotions, timeframes: savedTimeframes = [], riskLevels = ["Low Risk", "Normal Risk", "High Risk"], trendBiases = ["With Trend", "Counter"] } = state;
  const timeframes = [...new Set([...TIMEFRAME_ENTRY_OPTIONS, ...savedTimeframes])];
  const editing = state.modal?.trade;
  const defaultAccount = (state.activeAccount && state.activeAccount !== "all") ? state.activeAccount : (accounts[0]?.id || "");
  const [form, setForm] = useState(() => editing ? {
    ...editing, entryDate: editing.date.slice(0, 10), exitDate: editing.exitDate || "",
    partialExits: editing.partialExits || [],
    outcomeNeutral: editing.postTradeState === "Detached" ? "Yes" : editing.postTradeState === "Attached" ? "No" : "",
  } : {
    entryDate: new Date().toISOString().slice(0, 10), exitDate: "",
    symbol: "MGC", direction: "Long",
    entry: "", exit: "", size: "", pnl: "", pips: "", outcome: "",
    setup: "", session: "", mood: "", moodSecondary: "", postEmotion: "",
    timeframe: "", trendBias: "", risk: "", targetRR: "",
    openTime: "", closeTime: "", fees: "", exitBehavior: "", outcomeNeutral: "",
    notes: "", noteIdea: "", noteEmotion: "", noteResult: "", account: defaultAccount, screenshots: [], partialExits: [],
  });
  const [addingSetup, setAddingSetup] = useState(false);
  const [newSetupName, setNewSetupName] = useState("");
  const [hoveredMood, setHoveredMood] = useState(null);
  const [notebookOpen, setNotebookOpen] = useState(!!(editing && (editing.notes || editing.noteIdea || editing.noteEmotion || editing.noteResult)));
  const set = k => v => setForm(f => ({ ...f, [k]: v }));

  // Win → force +, Loss → force −. Breakeven leaves whatever value is
  // already there alone — BE trades aren't always exactly $0 (fees, partial
  // slippage, etc.), so the trader can type any +/-/0 amount by hand.
  const applySign = (outcome, val) => {
    if (val === "" || val === null || val === undefined) return val;
    const num = parseFloat(val);
    if (isNaN(num)) return val;
    if (outcome === "Win") return String(Math.abs(num));
    if (outcome === "Loss") return String(-Math.abs(num));
    return val;
  };
  const setOutcome = (val) => setForm(f => ({ ...f, outcome: val, pnl: applySign(val, f.pnl), pips: applySign(val, f.pips) }));
  const setSignedField = (field) => (v) => setForm(f => ({ ...f, [field]: applySign(f.outcome, v) }));

  // MGC / MGCQ6 (Micro Gold futures): tick size is 0.10, tick value is $1 per
  // contract — so 1 "pip" here = 1 tick = a 0.1 price move = $1/contract.
  // e.g. a 2.2 point move = 22 pips = $22 for 1 contract, $44 for 2.
  const isMGC = /^MGC/i.test((form.symbol || "").trim());
  const autoPipsMGC = (() => {
    if (!isMGC) return null;
    const en = parseFloat(form.entry), ex = parseFloat(form.exit);
    if (isNaN(en) || isNaN(ex)) return null;
    const dirMult = form.direction === "Short" ? -1 : 1;
    return Math.round((ex - en) * dirMult * 10);
  })();
  const autoPipsMGCGross = autoPipsMGC != null ? +(autoPipsMGC * (parseFloat(form.size) || 0)).toFixed(2) : null;
  const applyAutoPipsMGC = () => {
    if (autoPipsMGC == null) return;
    setSignedField("pips")(String(autoPipsMGC));
    const sz = parseFloat(form.size) || 0;
    if (sz) setSignedField("pnl")(String(+(autoPipsMGC * sz).toFixed(2)));
  };

  // 🧮 Auto — MGC only. Gross P&L is the exact same contracts × pips value
  // as 🥇 Auto (MGC) above; this button just also subtracts the Fees /
  // Commission field to get Net P&L, and stores that. Nothing else.
  const autoGrossPnl = autoPipsMGCGross;
  const autoPnl = autoGrossPnl != null ? +(autoGrossPnl - (parseFloat(form.fees) || 0)).toFixed(2) : null;
  const applyAutoPnl = () => { if (autoPnl != null) setSignedField("pnl")(String(autoPnl)); };


  const addPartialExit = () => setForm(f => ({ ...f, partialExits: [...(f.partialExits || []), { id: `pe${Date.now()}`, price: "", size: "" }] }));
  const updatePartialExit = (id, k, v) => setForm(f => ({ ...f, partialExits: f.partialExits.map(p => p.id === id ? { ...p, [k]: v } : p) }));
  const removePartialExit = (id) => setForm(f => ({ ...f, partialExits: f.partialExits.filter(p => p.id !== id) }));

  const saveNewSetup = () => {
    if (!canAddSetup(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); return; }
    const name = newSetupName.trim();
    if (!name) return;
    const strategy = { id: `s${Date.now()}`, name, color: ACCOUNT_COLORS[strategies.length % ACCOUNT_COLORS.length], description: "", rules: [] };
    dispatch({ type: "ADD_STRATEGY", strategy });
    set("setup")(name);
    setNewSetupName(""); setAddingSetup(false);
  };

  const submit = () => {
    const pnl = parseFloat(form.pnl) || 0;
    const outcome = form.outcome || (pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "BE");
    const postTradeState = form.outcomeNeutral === "Yes" ? "Detached" : form.outcomeNeutral === "No" ? "Attached" : (editing?.postTradeState || "");
    const isoDate = new Date(`${form.entryDate || new Date().toISOString().slice(0, 10)}T${form.openTime || "00:00"}`).toISOString();
    // Combine the 3 notebook paragraphs into the plain `notes` string too, so
    // search, the Journal preview snippet, and shared-trade links (which all
    // read `notes`) keep working without needing to know about the 3 fields.
    const combinedNotes = [
      form.noteIdea && `💡 Trade Idea / Plan\n${form.noteIdea}`,
      form.noteEmotion && `❤️ Feelings & Emotions\n${form.noteEmotion}`,
      form.noteResult && `📝 Result & Takeaways\n${form.noteResult}`,
    ].filter(Boolean).join("\n\n");
    const trade = {
      id: editing?.id || `t${Date.now()}`, ...form, date: isoDate, outcome, postTradeState,
      entry: parseFloat(form.entry) || 0, exit: parseFloat(form.exit) || 0, size: parseInt(form.size) || 1,
      pnl, pips: parseFloat(form.pips) || 0, fees: parseFloat(form.fees) || 0,
      notes: combinedNotes,
    };
    dispatch({ type: editing ? "UPDATE_TRADE" : "ADD_TRADE", trade, id: editing?.id, data: trade });
    dispatch({ type: "CLOSE_MODAL" });
  };

  const emotionRows = []; for (let i = 0; i < emotions.length; i += 2) emotionRows.push(emotions.slice(i, i + 2));
  const exitBehaviorOptions = [["Early", "Exit Early"], ["Planned", "As Planned"], ["Late", "Exit Late"]];
  const canSubmit = form.symbol && (!isPlus(state) || form.mood);

  if (!editing && !canAddTrade(state)) {
    return (
      <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && dispatch({ type: "CLOSE_MODAL" })}>
        <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, borderRadius: 18, padding: 30, width: "100%", maxWidth: 420, textAlign: "center" }}>
          <div style={{ width: 52, height: 52, borderRadius: 14, background: C.purpleDim, color: C.purple, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, margin: "0 auto 16px" }}>🔒</div>
          <div style={{ marginBottom: 8 }}><PlusBadge /></div>
          <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 8 }}>Journal Basic trade limit reached</div>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 22, lineHeight: 1.6 }}>You've logged {state.trades.length} of {FREE_LIMITS.maxTrades} trades available on Journal Basic. Upgrade to Journal Plus for unlimited trades.</div>
          <Btn variant="gradient" onClick={() => dispatch({ type: "OPEN_MODAL", modal: "upgrade" })} style={{ width: "100%", justifyContent: "center", marginBottom: 10 }}>✨ Upgrade to Journal Plus</Btn>
          <Btn variant="ghost" onClick={() => dispatch({ type: "CLOSE_MODAL" })} style={{ width: "100%", justifyContent: "center" }}>Close</Btn>
        </div>
      </div>
    );
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && dispatch({ type: "CLOSE_MODAL" })}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, boxShadow: `0 0 0 1px ${C.accent}2a, 0 30px 80px #000d`, borderRadius: 18, padding: 28, width: "100%", maxWidth: 600, maxHeight: "92vh", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 22 }}>
          <h2 style={{ fontSize: 20, fontWeight: 800, flex: 1 }}>{editing ? "Edit Trade" : "Add New Trade"}</h2>
          <button onClick={() => dispatch({ type: "CLOSE_MODAL" })} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, width: 32, height: 32, color: C.textMuted, fontSize: 20, cursor: "pointer" }}>×</button>
        </div>

        {/* Outcome — Win / Loss / Breakeven */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text, marginBottom: 8 }}>Outcome</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            {[["Win", C.accent, "#001018"], ["Loss", C.red, "#fff"], ["BE", C.yellow, "#001018"]].map(([val, color, txt]) => (
              <button key={val} onClick={() => setOutcome(val)} style={segBtnStyle(form.outcome === val, color, txt)}>{val === "BE" ? "Breakeven" : val}</button>
            ))}
          </div>
        </div>

        {/* Entry / Exit Date & Time */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 16 }}>
          <ModalField label="Entry Date & Time">
            <div style={{ display: "flex", gap: 6 }}>
              <input type="date" value={form.entryDate} onChange={e => set("entryDate")(e.target.value)} style={{ ...modalDateTimeInputStyle, flex: 1, minWidth: 0, padding: "12px 6px", fontSize: 12.5 }} />
              <div style={{ flex: 1, minWidth: 0 }}><TimePicker value={form.openTime} onChange={set("openTime")} /></div>
            </div>
          </ModalField>
          <ModalField label="Exit Date & Time" sub="Optional">
            <div style={{ display: "flex", gap: 6 }}>
              <input type="date" value={form.exitDate} onChange={e => set("exitDate")(e.target.value)} style={{ ...modalDateTimeInputStyle, flex: 1, minWidth: 0, padding: "12px 6px", fontSize: 12.5 }} />
              <div style={{ flex: 1, minWidth: 0 }}><TimePicker value={form.closeTime} onChange={set("closeTime")} /></div>
            </div>
          </ModalField>
        </div>

        {/* Entry / Exit Price */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 16 }}>
          <ModalField label="Entry Price"><input type="number" value={form.entry} onChange={e => set("entry")(e.target.value)} placeholder="0.00" style={modalInputStyle} /></ModalField>
          <ModalField label="Exit Price"><input type="number" value={form.exit} onChange={e => set("exit")(e.target.value)} placeholder="0.00" style={modalInputStyle} /></ModalField>
        </div>

        {/* Entry / Exit Time now combined into Entry/Exit Date & Time above */}

        {/* Direction / Symbol */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 16 }}>
          <ModalField label="Direction">
            <div style={{ display: "flex", gap: 8 }}>
              {["Long", "Short"].map(d => (
                <button key={d} onClick={() => set("direction")(d)} style={{ ...segBtnStyle(form.direction === d, d === "Long" ? C.accent : C.red, "#fff"), flex: 1 }}>{d}</button>
              ))}
            </div>
          </ModalField>
          <ModalField label="Symbol" sub="*">
            <input value={form.symbol} onChange={e => set("symbol")(e.target.value.toUpperCase())} placeholder="MGC, ES, GC…" style={modalInputStyle} />
          </ModalField>
        </div>

        {/* Quantity / Fees */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 16 }}>
          <ModalField label="Quantity" sub="Contracts/Lots/Shares"><input type="number" value={form.size} onChange={e => set("size")(e.target.value)} placeholder="1" style={modalInputStyle} /></ModalField>
          <ModalField label="Fees / Commission"><input type="number" value={form.fees} onChange={e => set("fees")(e.target.value)} placeholder="0" style={modalInputStyle} /></ModalField>
        </div>

        {/* Account (needed for multi-account tracking) */}
        <div style={{ marginBottom: 16 }}>
          <ModalSelect label="Account" value={form.account} onChange={set("account")} options={accounts.map(a => ({ value: a.id, label: a.name }))} valueColor={accounts.find(a => a.id === form.account)?.color} />
        </div>

        {/* Partial Exits */}
        <div style={{ marginBottom: 6 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text, marginBottom: 8 }}>Partial Exits <span style={{ fontWeight: 400, color: C.textDim, fontSize: 11 }}>(Optional)</span></div>
          {(form.partialExits || []).map(p => (
            <div key={p.id} style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input type="number" value={p.price} onChange={e => updatePartialExit(p.id, "price", e.target.value)} placeholder="Exit price" style={{ ...modalInputStyle, flex: 1, minWidth: 0 }} />
              <input type="number" value={p.size} onChange={e => updatePartialExit(p.id, "size", e.target.value)} placeholder="Size" style={{ ...modalInputStyle, flex: 1, minWidth: 0 }} />
              <button onClick={() => removePartialExit(p.id)} style={{ background: C.redDim, border: "none", borderRadius: 10, color: C.red, width: 44, flexShrink: 0, cursor: "pointer", fontSize: 16 }}>×</button>
            </div>
          ))}
          <button onClick={addPartialExit} style={{ width: "100%", background: C.surfaceHigh, border: `1.5px dashed ${C.border}`, borderRadius: 10, color: C.textMuted, padding: "12px 0", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>+ Add Partial Exit</button>
        </div>

        <ModalDivider />

        {/* Setup / Strategy */}
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
            <div style={{ flex: 1, fontSize: 14, fontWeight: 700 }}>Setup / Strategy</div>
            <button onClick={() => canAddSetup(state) ? setAddingSetup(a => !a) : dispatch({ type: "OPEN_MODAL", modal: "upgrade" })} style={{ background: "none", border: "none", color: canAddSetup(state) ? C.accent : C.textDim, fontSize: 13, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}>+ Add New Setup {!canAddSetup(state) && <PlusBadge small />}</button>
          </div>
          {!canAddSetup(state) && <div style={{ fontSize: 11, color: C.textDim, marginBottom: 10 }}>Journal Basic is limited to {FREE_LIMITS.maxSetups} Playbook setups — you can still use your existing ones below.</div>}
          {addingSetup && (
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <input value={newSetupName} onChange={e => setNewSetupName(e.target.value)} placeholder="New setup name…" style={{ ...modalInputStyle, flex: 1, minWidth: 0 }} />
              <Btn small onClick={saveNewSetup}>Save</Btn>
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {strategies.map(s => {
              const active = form.setup === s.name;
              const col = s.color || C.accent;
              return (
                <button key={s.id} onClick={() => set("setup")(s.name)} style={segBtnStyle(active, col, textColorFor(col))}>
                  {s.name}
                  {active && <SegBadge color={col}>1ST</SegBadge>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Time Frame Entry */}
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>Time Frame Entry</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {timeframes.map(tf => (
              <button key={tf} onClick={() => set("timeframe")(tf)} style={segBtnStyle(form.timeframe === tf, timeframeColor(tf), textColorFor(timeframeColor(tf)))}>{tf}</button>
            ))}
          </div>
        </div>

        {/* Trading Session / Risk Meter / Trend Alignment / Target RR */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16, marginBottom: 6 }}>
          <ModalSelect label="Trading Session" badge="NEW!" value={form.session} onChange={set("session")} options={sessions} valueColor={C.blue} placeholder="Select Trading Session" />
          <ModalSelect label="Risk Meter" badge="NEW!" value={form.risk} onChange={set("risk")} options={riskLevels} valueColor={form.risk === "High Risk" ? C.red : form.risk === "Normal Risk" ? C.yellow : C.accent} placeholder="Select Risk Level" />
          <ModalSelect label="Trend Alignment" badge="NEW!" value={form.trendBias} onChange={set("trendBias")} options={trendBiases} valueColor={form.trendBias === "With Trend" ? C.accent : C.red} placeholder="Select Trend Alignment" />
          <RRTargetField value={form.targetRR} onChange={set("targetRR")} />
        </div>

        <ModalDivider />

        {/* Behavioral Edge Score */}
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Behavioral Edge Score™</div>
            {!isPlus(state) && <PlusBadge small />}
          </div>
          <div style={{ fontSize: 11, color: C.textDim, marginBottom: 14 }}>Logged per-trade so your Edge Score and coaching insights stay accurate.</div>

          {isPlus(state) ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>Primary Emotion</span>
                <span style={{ background: C.surfaceHigh, color: C.textDim, fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 20, border: `1px solid ${C.border}` }}>REQUIRED</span>
              </div>
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {emotionRows.map((row, ri) => (
                    <div key={ri} style={{ display: "grid", gridTemplateColumns: `repeat(${row.length}, 1fr)`, gap: 10 }}>
                      {row.map((m, ci) => {
                        const is1st = form.mood === m, is2nd = form.moodSecondary === m;
                        const col = moodColor(m);
                        const onPick = () => {
                          if (is1st) { setForm(f => ({ ...f, mood: f.moodSecondary, moodSecondary: "" })); return; }
                          if (is2nd) { setForm(f => ({ ...f, moodSecondary: "" })); return; }
                          setForm(f => {
                            if (!f.mood) return { ...f, mood: m };
                            if (!f.moodSecondary) return { ...f, moodSecondary: m };
                            return { ...f, mood: m, moodSecondary: f.mood }; // rotate: new -> 1st, old 1st -> 2nd, old 2nd dropped
                          });
                        };
                        const baseStyle = is1st
                          ? segBtnStyle(true, col, textColorFor(col))
                          : is2nd
                            ? { ...segBtnStyle(false, col), border: `1.5px dashed ${col}`, background: col + "14", color: col }
                            : segBtnStyle(false, col);
                        // Anchor the tooltip to THIS button. Left-column buttons open the
                        // tooltip left-aligned, right-column buttons open it right-aligned,
                        // so it never spills outside the modal regardless of which of the
                        // 4 emotions is hovered.
                        const isRightCol = ci >= row.length / 2;
                        return (
                          <div key={m} style={{ position: "relative" }}>
                            {hoveredMood === m && (
                              <div className="fade-in" style={{
                                position: "absolute", bottom: "calc(100% + 8px)", [isRightCol ? "right" : "left"]: 0,
                                background: C.surfaceHigh, border: `1px solid ${col}55`, borderRadius: 12,
                                padding: "12px 16px", minWidth: 220, maxWidth: 260, boxShadow: "0 10px 30px #000a", zIndex: 20, pointerEvents: "none",
                              }}>
                                <div style={{ fontSize: 12.5, fontWeight: 700, color: col, marginBottom: emotionMeta(m).examples.length ? 8 : 0 }}>{emotionMeta(m).description}</div>
                                {emotionMeta(m).examples.length > 0 && (
                                  <>
                                    <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 4 }}>Examples:</div>
                                    <ul style={{ margin: 0, paddingLeft: 16, display: "flex", flexDirection: "column", gap: 2 }}>
                                      {emotionMeta(m).examples.map(ex => <li key={ex} style={{ fontSize: 11.5, color: C.textMuted }}>{ex}</li>)}
                                    </ul>
                                  </>
                                )}
                              </div>
                            )}
                            <button onClick={onPick} onMouseEnter={() => setHoveredMood(m)} onMouseLeave={() => setHoveredMood(h => h === m ? null : h)} style={{ ...baseStyle, width: "100%" }}>
                              {m}
                              {is1st && <SegBadge color="#0a0c10" textColor={col}>1ST</SegBadge>}
                              {is2nd && <SegBadge muted>2ND</SegBadge>}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
              {(form.mood || form.moodSecondary) && (
                <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 9, padding: "10px 12px", marginBottom: 16, fontSize: 12, color: C.textDim, display: "flex", flexDirection: "column", gap: 6 }}>
                  {form.mood && <div><span style={{ background: moodColor(form.mood), color: textColorFor(moodColor(form.mood)), fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 20, marginRight: 8 }}>1ST</span>{form.mood}</div>}
                  {form.moodSecondary && <div><span style={{ background: "#0a0c10", border: `1px solid ${C.border}`, color: C.textMuted, fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 20, marginRight: 8 }}>2ND</span>{form.moodSecondary}</div>}
                  {!form.moodSecondary && <div>Tap another emotion to add an optional secondary.</div>}
                </div>
              )}

              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Post-Trade Emotion <span style={{ fontWeight: 400, color: C.textDim, fontSize: 11 }}>(How did you feel after it closed?)</span></div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 16 }}>
                {POST_EMOTIONS.map(m => {
                  const active = form.postEmotion === m;
                  const col = postEmotionColor(m);
                  return (
                    <button key={m} type="button" onClick={() => set("postEmotion")(active ? "" : m)} style={segBtnStyle(active, col, textColorFor(col))}>{m}</button>
                  );
                })}
              </div>

              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>Were you outcome neutral?</div>
              <div style={{ fontSize: 11, color: C.textDim, marginBottom: 10 }}>Did you remain emotionally detached from whether this trade won or lost?</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 16 }}>
                <button onClick={() => set("outcomeNeutral")("Yes")} style={segBtnStyle(form.outcomeNeutral === "Yes", C.accent)}>Yes</button>
                <button onClick={() => set("outcomeNeutral")("No")} style={segBtnStyle(form.outcomeNeutral === "No", C.red, "#fff")}>No</button>
              </div>

              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Exit Behavior</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 18 }}>
                {exitBehaviorOptions.map(([val, label]) => (
                  <button key={val} onClick={() => set("exitBehavior")(val)} style={segBtnStyle(form.exitBehavior === val, exitBehaviorColor(val), textColorFor(exitBehaviorColor(val)))}>{label}</button>
                ))}
              </div>
            </>
          ) : (
            <div style={{ marginBottom: 18 }}>
              <InlineUpgradeLock dispatch={dispatch} text="Logging Primary Emotion, Outcome Neutrality, and Exit Behavior is a Journal Plus feature — this data powers your Edge Score." />
            </div>
          )}

          {/* Trade Notebook */}
          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 16, marginBottom: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ width: 34, height: 34, borderRadius: 9, background: C.purpleDim, color: C.purple, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, flexShrink: 0 }}>📄</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>Trade Notebook</div>
                <div style={{ fontSize: 11, color: C.textDim }}>Open a dedicated rich note workspace linked to this trade.</div>
              </div>
              <Btn small variant={notebookOpen ? "success" : "primary"} onClick={() => setNotebookOpen(o => !o)}>{notebookOpen ? "✓ Open" : "+ Add Note"}</Btn>
            </div>
            {notebookOpen && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>💡 Trade Idea / Plan</div>
                  <textarea value={form.noteIdea} onChange={e => set("noteIdea")(e.target.value)} placeholder="What was your setup, thesis, or plan going into this trade?" rows={3}
                    style={{ ...modalInputStyle, resize: "vertical" }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>❤️ Feelings & Emotions</div>
                  <textarea value={form.noteEmotion} onChange={e => set("noteEmotion")(e.target.value)} placeholder="How did you feel before, during, and after the trade?" rows={3}
                    style={{ ...modalInputStyle, resize: "vertical" }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>📝 Result & Takeaways</div>
                  <textarea value={form.noteResult} onChange={e => set("noteResult")(e.target.value)} placeholder="How did it play out? What was executed perfectly, and what needs to change next time?" rows={3}
                    style={{ ...modalInputStyle, resize: "vertical" }} />
                </div>
              </div>
            )}
          </div>

          {/* Trade Screenshot */}
          <ScreenshotUploader screenshots={form.screenshots} onChange={ss => set("screenshots")(ss)} max={isPlus(state) ? 6 : FREE_LIMITS.maxScreenshots} locked={!isPlus(state)} userId={state.currentUser?.id} />
        </div>

        <ModalDivider />

        {/* P&L */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>P&amp;L</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <input type="number" value={form.pnl} onChange={e => setSignedField("pnl")(e.target.value)} placeholder="Enter P&L or use auto-populate" style={{ ...modalInputStyle, flex: "1 1 160px", minWidth: 0 }} />
            {isMGC && (
              <button onClick={applyAutoPnl} disabled={autoPnl == null} style={{ background: autoPnl == null ? C.surfaceHigh : C.accentDim, border: `1px solid ${autoPnl == null ? C.border : C.accent + "55"}`, color: autoPnl == null ? C.textDim : C.accent, borderRadius: 10, padding: "0 18px", fontWeight: 700, fontSize: 13, cursor: autoPnl == null ? "not-allowed" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, flexShrink: 0, whiteSpace: "nowrap", minHeight: 44 }}>🧮 Auto</button>
            )}
          </div>
          {isMGC && autoPnl != null && (
            <div style={{ fontSize: 12, color: C.accent, marginTop: 8 }}>
              Gross P&L: {fmt$(autoGrossPnl)}{(parseFloat(form.fees) || 0) > 0 && <span style={{ color: C.textDim }}> − Fee {fmt$(parseFloat(form.fees) || 0)}</span>} = Net P&L (saved): <b>{fmt$(autoPnl)}</b>
            </div>
          )}
        </div>

        {/* Pips */}
        <div style={{ marginBottom: 20 }}>
          <ModalField label="Pips" sub="+ gain / − loss">
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <input type="number" value={form.pips} onChange={e => setSignedField("pips")(e.target.value)} placeholder="e.g. 12.5 or -8" style={{ ...modalInputStyle, flex: "1 1 160px", minWidth: 0 }} />
              {isMGC && (
                <button onClick={applyAutoPipsMGC} disabled={autoPipsMGC == null} style={{ background: autoPipsMGC == null ? C.surfaceHigh : C.accentDim, border: `1px solid ${autoPipsMGC == null ? C.border : C.accent + "55"}`, color: autoPipsMGC == null ? C.textDim : C.accent, borderRadius: 10, padding: "0 18px", fontWeight: 700, fontSize: 13, cursor: autoPipsMGC == null ? "not-allowed" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, flexShrink: 0, whiteSpace: "nowrap", minHeight: 44 }}>🥇 Auto (MGC)</button>
              )}
            </div>
          </ModalField>
          {isMGC && autoPipsMGC != null && (
            <div style={{ fontSize: 12, color: C.accent, marginTop: 8 }}>
              MGC: 1 pip = 1 tick (0.10) = $1/contract → {autoPipsMGC} pip{Math.abs(autoPipsMGC) !== 1 ? "s" : ""} × {parseFloat(form.size) || 1} contract{parseFloat(form.size) !== 1 ? "s" : ""} = Gross P&L (saved): {fmt$(autoPipsMGCGross)}
            </div>
          )}
        </div>

        <Btn onClick={submit} disabled={!canSubmit} style={{ width: "100%", justifyContent: "center", padding: "14px 0", fontSize: 15 }}>{editing ? "Update Trade" : "Add Trade"}</Btn>
      </div>
    </div>
  );
}

// ─── SHARE MODAL ─────────────────────────────────────────────────────────────
function ShareModal({ trade, dispatch }) {
  const [link, setLink] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { createShareLink(trade).then(setLink).catch(() => setError("Couldn't generate link. Try again.")); }, [trade.id]);
  const copy = () => { if (link) navigator.clipboard.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); };
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && dispatch({ type: "CLOSE_MODAL" })}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 28, width: "100%", maxWidth: 500 }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 20 }}>
          <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>Share Trade</h2>
          <button onClick={() => dispatch({ type: "CLOSE_MODAL" })} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 16 }}>Anyone with this link can view your trade — no account needed.</div>
        <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: C.textMuted, wordBreak: "break-all", marginBottom: 14, lineHeight: 1.6 }}>
          {link || (error ? <span style={{ color: C.red }}>{error}</span> : "Generating link…")}
        </div>
        <Btn onClick={copy} disabled={!link} style={{ width: "100%", justifyContent: "center" }}>{copied ? "✓ Copied!" : "📋 Copy Share Link"}</Btn>
        <div style={{ marginTop: 16, padding: 14, background: C.surfaceHigh, borderRadius: 10 }}>
          <SectionLabel>Trade Summary</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {[["Symbol", trade.symbol], ["Direction", trade.direction], ["P&L", fmt$(trade.pnl)], ["Pips", trade.pips ? `${trade.pips > 0 ? "+" : ""}${trade.pips}` : "—"], ["Outcome", trade.outcome], ["Setup", trade.setup || "—"]].map(([k, v]) => (
              <div key={k}><span style={{ fontSize: 11, color: C.textDim }}>{k}: </span><span style={{ fontSize: 12, fontWeight: 600 }}>{v}</span></div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}function ShareLinkBox({ trade }) {
  const [link, setLink] = useState(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { createShareLink(trade).then(setLink); }, [trade.id]);
  const copy = () => { if (link) navigator.clipboard.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); };
  return (
    <>
      <div className="mono" style={{ background: C.bg, border: `1px solid ${C.accent}30`, borderRadius: 12, padding: "14px 16px", fontSize: 12, color: C.textMuted, wordBreak: "break-all", marginBottom: 14, lineHeight: 1.7 }}>{link || "Generating link…"}</div>
      <Btn onClick={copy} disabled={!link} style={{ width: "100%", justifyContent: "center" }}>{copied ? "✓ Copied to clipboard!" : <><LinkIcon size={15} /> Copy Share Link</>}</Btn>
    </>
  );
}


// ─── SOCIAL SHARE CARD (PNG export) ──────────────────────────────────────────
// Renders a trade as a full "trade report" card — brand header, a big P&L
// beside icon stat rows (Direction / Session / Setup / Outcome), the trade's
// chart screenshot cropped/zoomed by the user, a daily rotating mindset
// quote, and a branded footer. The same draw routine backs both the live
// "frame your chart" preview and the full-resolution PNG export, so the
// preview is truly WYSIWYG — no surprises between what's shown and what
// gets downloaded.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const SHARE_CARD_W = 1080;
const SHARE_CHART_H = { wide: 460, tall: 660 };
const SHARE_BRAND = "DR. JOURNAL";
const SHARE_SITE_URL = "drjournal.pages.dev";

function loadImageFromURL(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load chart image"));
    img.src = url;
  });
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// Wraps `text` to fit within `maxWidth`, returns an array of lines. Assumes
// ctx.font is already set to the font that should be measured.
function wrapCanvasText(ctx, text, maxWidth) {
  const words = (text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? line + " " + word : word;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

// ── Daily mindset quotes ─────────────────────────────────────────────────
// Rotates automatically once per calendar day (deterministic by day-of-year
// + year, so every device shows the same quote on the same day without
// needing a server). Each quote carries a short "emphasis" phrase that gets
// highlighted in the share card's quote box.
const DAILY_QUOTES = [
  { text: "One trade never makes a trader — the next one matters just as much.", emphasis: "the next one" },
  { text: "Discipline is choosing what you want most over what you want now.", emphasis: "what you want now" },
  { text: "Patience isn't waiting. It's how you act while you wait for your setup.", emphasis: "how you act" },
  { text: "The market rewards process, not urgency.", emphasis: "not urgency" },
  { text: "A good exit protects tomorrow's opportunities as much as today's account.", emphasis: "tomorrow's opportunities" },
  { text: "Your edge only works if you let it play out enough times.", emphasis: "play out" },
  { text: "Time in the market beats timing every candle.", emphasis: "beats timing" },
  { text: "Discipline is remembering the plan after the trade is already open.", emphasis: "already open" },
  { text: "Small, consistent decisions compound faster than one big swing.", emphasis: "compound faster" },
  { text: "The best traders are boring on purpose.", emphasis: "boring on purpose" },
  { text: "Losses are tuition. Keep showing up to class.", emphasis: "keep showing up" },
  { text: "You don't need to be right — you need to be disciplined.", emphasis: "be disciplined" },
  { text: "Protect your focus like you protect your capital.", emphasis: "protect your capital" },
  { text: "Every session is a fresh decision, not a continuation of yesterday's mood.", emphasis: "fresh decision" },
  { text: "Slow down at the entry so you don't have to rush the exit.", emphasis: "rush the exit" },
  { text: "Consistency is a decision made before the chart opens, not during it.", emphasis: "before the chart opens" },
  { text: "The plan is only as good as your patience to follow it.", emphasis: "patience to follow it" },
  { text: "Waiting for the setup is still doing the work.", emphasis: "still doing the work" },
  { text: "Great trades are built in the preparation, not the execution.", emphasis: "in the preparation" },
  { text: "One disciplined no is worth ten undisciplined yeses.", emphasis: "worth ten" },
];
function dailyQuote(date = new Date()) {
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date - start) / 86400000);
  const idx = (dayOfYear + date.getFullYear()) % DAILY_QUOTES.length;
  return DAILY_QUOTES[idx];
}
// Wraps `text` to maxWidth (same greedy algorithm as wrapCanvasText) while
// tagging which words fall inside the `emphasis` phrase, so each line can be
// drawn with that phrase in a different color/weight.
function wrapEmphasisLines(ctx, text, emphasis, maxWidth) {
  const words = (text || "").split(/\s+/).filter(Boolean);
  const emphWords = (emphasis || "").split(/\s+/).filter(Boolean);
  const norm = s => s.toLowerCase().replace(/[^a-z']/g, "");
  let emphStart = -1;
  if (emphWords.length) {
    for (let i = 0; i <= words.length - emphWords.length; i++) {
      if (emphWords.every((w, j) => norm(words[i + j]) === norm(w))) { emphStart = i; break; }
    }
  }
  const tagged = words.map((w, i) => ({ w, emph: emphStart >= 0 && i >= emphStart && i < emphStart + emphWords.length }));
  const lines = []; let cur = [], curText = "";
  for (const tw of tagged) {
    const test = curText ? curText + " " + tw.w : tw.w;
    if (ctx.measureText(test).width > maxWidth && curText) { lines.push(cur); cur = [tw]; curText = tw.w; }
    else { cur.push(tw); curText = test; }
  }
  if (cur.length) lines.push(cur);
  return lines;
}
// Draws one wrapped+tagged line, switching font/color per word for the
// emphasized phrase. `align` is "left" or "center" (x is the left edge or
// the center point, respectively).
function drawEmphasisLine(ctx, lineWords, x, y, fontNormal, fontEmph, colorNormal, colorEmph, align) {
  const widths = lineWords.map(tw => { ctx.font = tw.emph ? fontEmph : fontNormal; return ctx.measureText(tw.w).width; });
  ctx.font = fontNormal; const spaceW = ctx.measureText(" ").width;
  const total = widths.reduce((a, b) => a + b, 0) + spaceW * (lineWords.length - 1);
  let cx = align === "center" ? x - total / 2 : x;
  ctx.textAlign = "left";
  lineWords.forEach((tw, i) => {
    ctx.font = tw.emph ? fontEmph : fontNormal; ctx.fillStyle = tw.emph ? colorEmph : colorNormal;
    ctx.fillText(tw.w, cx, y);
    cx += widths[i] + spaceW;
  });
}

// Small vector icon set drawn directly on the canvas (no emoji/webfont
// glyphs — keeps rendering identical across every browser and OS).
function drawStatIcon(ctx, cx, cy, r, type, color) {
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (type === "direction-long" || type === "direction-short") {
    const up = type === "direction-long";
    ctx.beginPath();
    ctx.moveTo(cx, cy + (up ? -r * 0.55 : r * 0.55));
    ctx.lineTo(cx - r * 0.42, cy + (up ? r * 0.15 : -r * 0.15));
    ctx.lineTo(cx - r * 0.18, cy + (up ? r * 0.15 : -r * 0.15));
    ctx.lineTo(cx - r * 0.18, cy + (up ? r * 0.55 : -r * 0.55));
    ctx.lineTo(cx + r * 0.18, cy + (up ? r * 0.55 : -r * 0.55));
    ctx.lineTo(cx + r * 0.18, cy + (up ? r * 0.15 : -r * 0.15));
    ctx.lineTo(cx + r * 0.42, cy + (up ? r * 0.15 : -r * 0.15));
    ctx.closePath(); ctx.fill();
  } else if (type === "session") {
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.55, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy, r * 0.26, r * 0.55, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - r * 0.55, cy); ctx.lineTo(cx + r * 0.55, cy); ctx.stroke();
  } else if (type === "setup") {
    [-0.32, 0, 0.32].forEach((off, i) => {
      const ly = cy + off * r * 1.5;
      ctx.beginPath(); ctx.moveTo(cx - r * 0.5, ly); ctx.lineTo(cx + r * 0.5, ly); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + [0.12, -0.1, 0.2][i] * r, ly, r * 0.14, 0, Math.PI * 2); ctx.fill();
    });
  } else if (type === "outcome-win") {
    ctx.beginPath(); ctx.moveTo(cx - r * 0.4, cy); ctx.lineTo(cx - r * 0.08, cy + r * 0.32); ctx.lineTo(cx + r * 0.45, cy - r * 0.35); ctx.stroke();
  } else if (type === "outcome-loss") {
    ctx.beginPath(); ctx.moveTo(cx - r * 0.32, cy - r * 0.32); ctx.lineTo(cx + r * 0.32, cy + r * 0.32); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + r * 0.32, cy - r * 0.32); ctx.lineTo(cx - r * 0.32, cy + r * 0.32); ctx.stroke();
  } else if (type === "symbol") {
    [-0.34, 0.02, 0.34].forEach((off, i) => {
      const bx = cx + off * r * 1.7, h = [0.75, 1.05, 0.55][i] * r * 0.55;
      ctx.beginPath(); ctx.moveTo(bx, cy - r * 0.6); ctx.lineTo(bx, cy + r * 0.6); ctx.stroke();
      ctx.fillRect(bx - r * 0.12, cy - h / 2, r * 0.24, h);
    });
  } else if (type === "entry") {
    ctx.beginPath(); ctx.moveTo(cx - r * 0.85, cy); ctx.lineTo(cx + r * 0.15, cy); ctx.moveTo(cx - r * 0.1, cy - r * 0.5); ctx.lineTo(cx + r * 0.5, cy); ctx.lineTo(cx - r * 0.1, cy + r * 0.5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + r * 0.75, cy - r * 0.85); ctx.lineTo(cx + r * 0.75, cy + r * 0.85); ctx.stroke();
  } else if (type === "exit") {
    ctx.beginPath(); ctx.moveTo(cx - r * 0.15, cy); ctx.lineTo(cx + r * 0.85, cy); ctx.moveTo(cx + r * 0.4, cy - r * 0.5); ctx.lineTo(cx + r, cy); ctx.lineTo(cx + r * 0.4, cy + r * 0.5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - r * 0.75, cy - r * 0.85); ctx.lineTo(cx - r * 0.75, cy + r * 0.85); ctx.stroke();
  } else if (type === "duration") {
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - r * 0.55); ctx.moveTo(cx, cy); ctx.lineTo(cx + r * 0.42, cy + r * 0.14); ctx.stroke();
  } else if (type === "percent") {
    ctx.beginPath(); ctx.arc(cx - r * 0.42, cy - r * 0.42, r * 0.24, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx + r * 0.42, cy + r * 0.42, r * 0.24, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - r * 0.7, cy + r * 0.7); ctx.lineTo(cx + r * 0.7, cy - r * 0.7); ctx.stroke();
  } else if (type === "calendar") {
    ctx.strokeRect(cx - r * 0.82, cy - r * 0.62, r * 1.64, r * 1.44);
    ctx.beginPath(); ctx.moveTo(cx - r * 0.82, cy - r * 0.16); ctx.lineTo(cx + r * 0.82, cy - r * 0.16); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - r * 0.4, cy - r * 0.9); ctx.lineTo(cx - r * 0.4, cy - r * 0.42); ctx.moveTo(cx + r * 0.4, cy - r * 0.9); ctx.lineTo(cx + r * 0.4, cy - r * 0.42); ctx.stroke();
  } else { // outcome-be
    ctx.beginPath(); ctx.moveTo(cx - r * 0.38, cy); ctx.lineTo(cx + r * 0.38, cy); ctx.stroke();
  }
  ctx.restore();
}

function drawTargetIcon(ctx, cx, cy, r, color) {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 2.5;
  [1, 0.62, 0.26].forEach(f => { ctx.beginPath(); ctx.arc(cx, cy, r * f, 0, Math.PI * 2); ctx.stroke(); });
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(cx, cy, r * 0.08, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

// All fixed pixel positions for the card, given the chosen chart aspect —
// drives both the export canvas's height and the live preview, so they
// always agree.
function shareCardLayout(aspect) {
  const W = SHARE_CARD_W, outerPad = 18, pad = 56;
  const headerY = pad + 6, headerH = 78;
  const quoteY = headerY + headerH + 30, quoteH = 172;
  const statsRowY = quoteY + quoteH + 32, statsRowH = 168;
  const chartLabelH = 36;
  const chartY = statsRowY + statsRowH + 30 + chartLabelH, chartH = SHARE_CHART_H[aspect] || SHARE_CHART_H.wide;
  const bottomY = chartY + chartH + 28, bottomRowH = 100, bottomH = bottomRowH * 2 + 4;
  const taglineY = bottomY + bottomH + 44;
  const urlY = taglineY + 24;
  const H = urlY + 20;
  return { W, H, pad, outerPad, headerY, headerH, quoteY, quoteH, statsRowY, statsRowH, chartLabelH, chartY, chartH, bottomY, bottomRowH, bottomH, taglineY, urlY };
}
// Derives 2–3 letter initials from SHARE_BRAND for the decorative watermark
// mark (e.g. "DR. JOURNAL" → "DJ") — used in the header and footer.
function shareBrandInitials() {
  const letters = SHARE_BRAND.split(/\s+/).map(w => w.replace(/[^A-Za-z]/g, "")).filter(Boolean).map(w => w[0]);
  return (letters.join("") || "DJ").slice(0, 3).toUpperCase();
}

// Draws the pan/zoomed crop of `img` into rect (x,y,w,h). zoom 1 = plain
// object-fit:cover; zoom >1 crops in further. offsetXFrac/offsetYFrac
// (-1..1) position the crop within however much pan room the zoom allows.
function drawShareChartCrop(ctx, img, x, y, w, h, zoom, offsetXFrac, offsetYFrac) {
  const iw = img.width, ih = img.height, cr = w / h, ir = iw / ih;
  let sw0, sh0;
  if (ir > cr) { sh0 = ih; sw0 = sh0 * cr; } else { sw0 = iw; sh0 = sw0 / cr; }
  const sw = Math.min(iw, sw0 / (zoom || 1)), sh = Math.min(ih, sh0 / (zoom || 1));
  const panX = Math.max(0, iw - sw), panY = Math.max(0, ih - sh);
  let sx = (iw - sw) / 2 + (offsetXFrac || 0) * (panX / 2);
  let sy = (ih - sh) / 2 + (offsetYFrac || 0) * (panY / 2);
  sx = clamp(sx, 0, iw - sw); sy = clamp(sy, 0, ih - sh);
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

// Core draw routine, shared by the live chart-crop preview (small canvas,
// chart region only) and the full card export (whole layout) — see below.
function drawShareCard(ctx, layout, trade, chartImg, frame, logoImg) {
  const { W, H, pad, outerPad, headerY, headerH, quoteY, quoteH, statsRowY, statsRowH, chartLabelH, chartY, chartH, bottomY, bottomRowH, bottomH, taglineY, urlY } = layout;
  const fees = parseFloat(trade.fees) || 0;
  const netPnl = trade.pnl - fees;
  const pnlColor = trade.outcome === "BE" ? "#FFD400" : netPnl >= 0 ? "#A1E503" : "#FF2965";
  const isLong = /long|buy/i.test(trade.direction || "");
  const dirColor = isLong ? "#A1E503" : "#00E5FF";
  const outcomeIcon = trade.outcome === "Win" ? "outcome-win" : trade.outcome === "Loss" ? "outcome-loss" : "outcome-be";
  const initials = shareBrandInitials();
  const bg = "#050505";

  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(60, 20, 0, 60, 20, 460);
  glow.addColorStop(0, pnlColor + "1c"); glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);

  // ── Outer framed-card border + HUD corner accents ──────────────────────
  ctx.save();
  ctx.shadowColor = "#A1E50355"; ctx.shadowBlur = 26;
  ctx.strokeStyle = "#A1E50399"; ctx.lineWidth = 2;
  roundRectPath(ctx, outerPad, outerPad, W - outerPad * 2, H - outerPad * 2, 28); ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = "#A1E50355"; ctx.lineWidth = 1.5;
  const chC = 26; // corner chamfer size
  // top-right
  ctx.beginPath(); ctx.moveTo(W - outerPad - 210, outerPad + 18); ctx.lineTo(W - outerPad - chC, outerPad + 18); ctx.lineTo(W - outerPad - 2, outerPad + chC); ctx.stroke();
  // bottom-left
  ctx.beginPath(); ctx.moveTo(outerPad + 2, H - outerPad - chC); ctx.lineTo(outerPad + chC, H - outerPad - 18); ctx.lineTo(outerPad + 150, H - outerPad - 18); ctx.stroke();
  // bottom-right
  ctx.beginPath(); ctx.moveTo(W - outerPad - 150, H - outerPad - 18); ctx.lineTo(W - outerPad - chC, H - outerPad - 18); ctx.lineTo(W - outerPad - 2, H - outerPad - chC); ctx.stroke();

  // ── Header ──────────────────────────────────────────────────────────────
  ctx.save();
  ctx.textAlign = "right"; ctx.fillStyle = "#ffffff08"; ctx.font = "800 128px Inter, sans-serif";
  ctx.fillText(initials, W - pad, headerY + 92);
  ctx.restore();

  if (logoImg) {
    ctx.strokeStyle = "#A1E503aa"; ctx.lineWidth = 2; roundRectPath(ctx, pad - 2, headerY - 2, 68, 68, 17); ctx.stroke();
    ctx.save(); roundRectPath(ctx, pad, headerY, 64, 64, 16); ctx.clip();
    drawShareChartCrop(ctx, logoImg, pad, headerY, 64, 64, 1, 0, 0);
    ctx.restore();
  } else {
    ctx.fillStyle = "#A1E503"; roundRectPath(ctx, pad, headerY, 64, 64, 16); ctx.fill();
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#000000"; ctx.font = "800 24px Inter, sans-serif";
    ctx.fillText(initials.slice(0, 2), pad + 32, headerY + 33);
  }

  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.fillStyle = "#f2f4f9"; ctx.font = "800 25px Inter, sans-serif";
  ctx.fillText(SHARE_BRAND, pad + 80, headerY + 28);
  ctx.fillStyle = "#8a93a8"; ctx.font = "500 17px Inter, sans-serif";
  ctx.fillText(fmtDate(trade.date), pad + 80, headerY + 54);

  // "TRADE RESULT" — plain label + status dot, no pill this time
  ctx.font = "700 14px Inter, sans-serif";
  const pillLabel = "T R A D E   R E S U L T";
  const labelW = ctx.measureText(pillLabel).width;
  const dotCx = W - pad - 8, dotCy = headerY + 20;
  ctx.textAlign = "left"; ctx.fillStyle = pnlColor;
  ctx.fillText(pillLabel, dotCx - 24 - labelW, dotCy + 5);
  ctx.strokeStyle = pnlColor + "88"; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(dotCx, dotCy, 7, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = pnlColor; ctx.beginPath(); ctx.arc(dotCx, dotCy, 3.4, 0, Math.PI * 2); ctx.fill();

  // ── Quote box ───────────────────────────────────────────────────────────
  ctx.fillStyle = "#ffffff08"; roundRectPath(ctx, pad, quoteY, W - pad * 2, quoteH, 18); ctx.fill();
  ctx.strokeStyle = "#A1E5033d"; ctx.lineWidth = 1.2; roundRectPath(ctx, pad, quoteY, W - pad * 2, quoteH, 18); ctx.stroke();

  ctx.font = "800 56px Georgia, serif"; ctx.fillStyle = "#A1E5036e";
  ctx.textAlign = "left"; ctx.fillText("“", pad + 26, quoteY + 78);
  ctx.textAlign = "right"; ctx.fillText("”", W - pad - 26, quoteY + 132);

  const quote = dailyQuote(new Date(trade.date || Date.now()));
  const quoteFontNormal = "500 25px Inter, sans-serif", quoteFontEmph = "800 25px Inter, sans-serif";
  const quoteMaxW = W - pad * 2 - 220;
  ctx.font = quoteFontNormal;
  const qLines = wrapEmphasisLines(ctx, quote.text, quote.emphasis, quoteMaxW);
  const qLineH = 34, qStartY = quoteY + quoteH / 2 - ((Math.min(qLines.length, 2) - 1) * qLineH) / 2 + 4;
  qLines.slice(0, 2).forEach((ln, i) => drawEmphasisLine(ctx, ln, W / 2, qStartY + i * qLineH, quoteFontNormal, quoteFontEmph, "#e5e7ef", "#A1E503", "center"));

  ctx.strokeStyle = "#A1E50399"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(W / 2 - 26, quoteY + quoteH - 26); ctx.lineTo(W / 2 + 26, quoteY + quoteH - 26); ctx.stroke();

  // ── P&L (borderless) + Outcome box ─────────────────────────────────────
  ctx.textAlign = "left"; ctx.fillStyle = "#8a93a8"; ctx.font = "700 15px Inter, sans-serif";
  ctx.fillText("P & L", pad, statsRowY + 34);
  ctx.fillStyle = pnlColor; ctx.font = "800 68px Inter, sans-serif";
  ctx.fillText(fmt$(netPnl), pad, statsRowY + 116);

  const outW = 330, outH = statsRowH, outX = W - pad - outW, outY = statsRowY;
  ctx.strokeStyle = "#A1E5034d"; ctx.lineWidth = 1.5; roundRectPath(ctx, outX, outY, outW, outH, 16); ctx.stroke();
  ctx.textAlign = "left"; ctx.fillStyle = "#A1E503"; ctx.font = "700 13px Inter, sans-serif";
  ctx.fillText("O U T C O M E", outX + 26, outY + 40);
  ctx.fillStyle = "#f2f4f9"; ctx.font = "800 32px Inter, sans-serif";
  ctx.fillText((trade.outcome || "—").toUpperCase(), outX + 26, outY + 84);
  const pipsKnown = trade.pips !== undefined && trade.pips !== null && trade.pips !== "";
  ctx.fillStyle = "#8a93a8"; ctx.font = "500 16px Inter, sans-serif";
  ctx.fillText(pipsKnown ? `(${trade.pips > 0 ? "+" : ""}${trade.pips} pips)` : "", outX + 26, outY + 112);
  const obSize = 58, obCx = outX + outW - 44, obCy = outY + outH / 2;
  ctx.fillStyle = pnlColor + "12"; ctx.beginPath(); ctx.arc(obCx, obCy, obSize / 2, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = pnlColor + "88"; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(obCx, obCy, obSize / 2, 0, Math.PI * 2); ctx.stroke();
  drawStatIcon(ctx, obCx, obCy, 22, outcomeIcon, pnlColor);

  // ── Chart ───────────────────────────────────────────────────────────────
  ctx.textAlign = "left"; ctx.fillStyle = "#A1E503"; ctx.font = "700 14px Inter, sans-serif";
  const chartLabelY = chartY - chartLabelH + 24;
  drawStatIcon(ctx, pad + 10, chartLabelY - 5, 11, "symbol", "#A1E503");
  ctx.fillText("T R A D E   C H A R T", pad + 30, chartLabelY);

  roundRectPath(ctx, pad, chartY, W - pad * 2, chartH, 18);
  ctx.save(); ctx.clip();
  if (chartImg) drawShareChartCrop(ctx, chartImg, pad, chartY, W - pad * 2, chartH, frame.zoom, frame.offsetX, frame.offsetY);
  else { ctx.fillStyle = "#151b2c"; ctx.fillRect(pad, chartY, W - pad * 2, chartH); }
  ctx.restore();
  ctx.save();
  ctx.shadowColor = "#A1E50340"; ctx.shadowBlur = 14;
  ctx.strokeStyle = "#A1E50366"; ctx.lineWidth = 1.5;
  roundRectPath(ctx, pad, chartY, W - pad * 2, chartH, 18); ctx.stroke();
  ctx.restore();

  // ── Bottom stats bar — row 1: Direction/Session/Setup/Symbol; row 2: Entry/Exit/Time in Trade ──
  ctx.strokeStyle = "#A1E5034d"; ctx.lineWidth = 1.5;
  roundRectPath(ctx, pad, bottomY, W - pad * 2, bottomH, 18); ctx.stroke();
  ctx.strokeStyle = "#ffffff16"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad + 18, bottomY + bottomRowH + 2); ctx.lineTo(W - pad - 18, bottomY + bottomRowH + 2); ctx.stroke();

  function drawStatColumns(rows, rowY, rowH) {
    const colW = (W - pad * 2) / rows.length, iconBoxSize = 42;
    rows.forEach(([icon, color, label, value], i) => {
      const colX = pad + colW * i;
      if (i > 0) { ctx.strokeStyle = "#ffffff16"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(colX, rowY + 14); ctx.lineTo(colX, rowY + rowH - 14); ctx.stroke(); }
      const iconX = colX + 22, iconCy = rowY + rowH / 2;
      ctx.fillStyle = color + "1a"; roundRectPath(ctx, iconX, iconCy - iconBoxSize / 2, iconBoxSize, iconBoxSize, 11); ctx.fill();
      ctx.strokeStyle = color + "55"; ctx.lineWidth = 1.5; roundRectPath(ctx, iconX, iconCy - iconBoxSize / 2, iconBoxSize, iconBoxSize, 11); ctx.stroke();
      drawStatIcon(ctx, iconX + iconBoxSize / 2, iconCy, 16, icon, color);
      const textX = iconX + iconBoxSize + 15, textMaxW = colW - (iconBoxSize + 22 + 18);
      ctx.textAlign = "left"; ctx.fillStyle = "#6b7488"; ctx.font = "700 11.5px Inter, sans-serif";
      ctx.fillText(label, textX, iconCy - 8);
      ctx.fillStyle = "#eef0f5"; ctx.font = "800 17px Inter, sans-serif";
      let val = String(value);
      while (ctx.measureText(val).width > textMaxW && val.length > 3) val = val.slice(0, -2) + "…";
      ctx.fillText(val, textX, iconCy + 16);
    });
  }

  drawStatColumns([
    ["direction-" + (isLong ? "long" : "short"), dirColor, "DIRECTION", (trade.direction || "—").toUpperCase()],
    ["session", "#c9a9ff", "SESSION", (trade.session || "—").toUpperCase()],
    ["setup", "#FFD400", "SETUP", trade.setup || "—"],
    ["symbol", "#A1E503", "SYMBOL", (trade.symbol || "—").toUpperCase()],
  ], bottomY, bottomRowH);

  const holdMins = holdMinutes(trade);
  drawStatColumns([
    ["entry", "#00E5FF", "ENTRY PRICE", trade.entry ? `$${trade.entry.toLocaleString()}` : "—"],
    ["exit", "#FF9A3D", "EXIT PRICE", trade.exit ? `$${trade.exit.toLocaleString()}` : "—"],
    ["duration", "#A1E503", "TIME IN TRADE", fmtMin(holdMins)],
  ], bottomY + bottomRowH + 4, bottomRowH);

  // Bottom tagline — auto-shrinks to fit the card width since letter-spaced
  // taglines can run long.
  const taglineText = "WINNER IS JUST A LOSER THAT TRIES ONE MORE TIME";
  const taglineSpaced = taglineText.split("").map(c => c === " " ? "   " : c).join(" ");
  const taglineMaxW = W - pad * 2 - 40;
  let taglineSize = 15;
  ctx.textAlign = "center"; ctx.fillStyle = "#A1E503bb";
  ctx.font = `700 ${taglineSize}px Inter, sans-serif`;
  while (ctx.measureText(taglineSpaced).width > taglineMaxW && taglineSize > 9) {
    taglineSize -= 1; ctx.font = `700 ${taglineSize}px Inter, sans-serif`;
  }
  ctx.fillText(taglineSpaced, W / 2, taglineY);

  ctx.font = "600 13px Inter, sans-serif"; ctx.fillStyle = "#5b6478"; ctx.textAlign = "center";
  ctx.fillText(SHARE_SITE_URL, W / 2, urlY);
}

async function renderShareCardPNG(trade, screenshotUrl, frame) {
  if (document.fonts?.ready) { try { await document.fonts.ready; } catch {} }
  const layout = shareCardLayout(frame.aspect);
  const canvas = document.createElement("canvas");
  canvas.width = layout.W; canvas.height = layout.H;
  const ctx = canvas.getContext("2d");
  let img = null;
  if (screenshotUrl) { try { img = await loadImageFromURL(screenshotUrl); } catch { img = null; } }
  let logoImg = null;
  try { logoImg = await loadImageFromURL(logoUrl); } catch { logoImg = null; }
  drawShareCard(ctx, layout, trade, img, frame, logoImg);
  return new Promise(resolve => canvas.toBlob(resolve, "image/png"));
}

// ─── MONTH CALENDAR SHARE CARD ───────────────────────────────────────────────
// Same brand chrome as the single-trade card (header, HUD corners, footer
// tagline) around a rendered month calendar grid instead of a chart image —
// no chart/frame step needed since there's no screenshot to crop.
function shareMonthCardLayout(weekRowCount) {
  const W = SHARE_CARD_W, outerPad = 18, pad = 56;
  const headerY = pad + 6, headerH = 78;
  const heroY = headerY + headerH + 30, heroH = 108;
  const statsBarY = heroY + heroH + 18, statsBarH = 100;
  const calLabelH = 36;
  const calY = statsBarY + statsBarH + 30 + calLabelH;
  const dowH = 40, cellGap = 8, cellH = 84;
  const calGridH = dowH + cellGap + weekRowCount * cellH + (weekRowCount - 1) * cellGap;
  const calH = calGridH + 28;
  const taglineY = calY + calH + 46;
  const urlY = taglineY + 24;
  const H = urlY + 20;
  return { W, H, pad, outerPad, headerY, headerH, heroY, heroH, statsBarY, statsBarH, calLabelH, calY, calH, dowH, cellGap, cellH, taglineY, urlY };
}

function drawMonthShareCard(ctx, layout, monthData, logoImg) {
  const { W, H, pad, outerPad, headerY, headerH, heroY, heroH, statsBarY, statsBarH, calLabelH, calY, calH, dowH, cellGap, cellH } = layout;
  const { monthLabel, dateRange, accountLabel, netPnl, tradeCount, greenDays, redDays, cells } = monthData;
  const pnlColor = netPnl > 0 ? "#A1E503" : netPnl < 0 ? "#FF2965" : "#FFD400";
  const tradingDays = greenDays + redDays;
  const dayWinPct = tradingDays ? Math.round((greenDays / tradingDays) * 100) : 0;
  const initials = shareBrandInitials();
  const bg = "#050505";

  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(60, 20, 0, 60, 20, 460);
  glow.addColorStop(0, pnlColor + "1c"); glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);

  // Outer framed-card border + HUD corner accents
  ctx.save();
  ctx.shadowColor = "#A1E50355"; ctx.shadowBlur = 26;
  ctx.strokeStyle = "#A1E50399"; ctx.lineWidth = 2;
  roundRectPath(ctx, outerPad, outerPad, W - outerPad * 2, H - outerPad * 2, 28); ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = "#A1E50355"; ctx.lineWidth = 1.5;
  const chC = 26;
  ctx.beginPath(); ctx.moveTo(W - outerPad - 210, outerPad + 18); ctx.lineTo(W - outerPad - chC, outerPad + 18); ctx.lineTo(W - outerPad - 2, outerPad + chC); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(outerPad + 2, H - outerPad - chC); ctx.lineTo(outerPad + chC, H - outerPad - 18); ctx.lineTo(outerPad + 150, H - outerPad - 18); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(W - outerPad - 150, H - outerPad - 18); ctx.lineTo(W - outerPad - chC, H - outerPad - 18); ctx.lineTo(W - outerPad - 2, H - outerPad - chC); ctx.stroke();

  // Header
  ctx.save();
  ctx.textAlign = "right"; ctx.fillStyle = "#ffffff08"; ctx.font = "800 128px Inter, sans-serif";
  ctx.fillText(initials, W - pad, headerY + 92);
  ctx.restore();

  if (logoImg) {
    ctx.strokeStyle = "#A1E503aa"; ctx.lineWidth = 2; roundRectPath(ctx, pad - 2, headerY - 2, 68, 68, 17); ctx.stroke();
    ctx.save(); roundRectPath(ctx, pad, headerY, 64, 64, 16); ctx.clip();
    drawShareChartCrop(ctx, logoImg, pad, headerY, 64, 64, 1, 0, 0);
    ctx.restore();
  } else {
    ctx.fillStyle = "#A1E503"; roundRectPath(ctx, pad, headerY, 64, 64, 16); ctx.fill();
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#000000"; ctx.font = "800 24px Inter, sans-serif";
    ctx.fillText(initials.slice(0, 2), pad + 32, headerY + 33);
  }
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.fillStyle = "#f2f4f9"; ctx.font = "800 25px Inter, sans-serif";
  ctx.fillText(SHARE_BRAND, pad + 80, headerY + 28);
  ctx.fillStyle = "#8a93a8"; ctx.font = "500 17px Inter, sans-serif";
  ctx.fillText(accountLabel || dateRange, pad + 80, headerY + 54);

  ctx.font = "700 14px Inter, sans-serif";
  const pillLabel = "M O N T H   S U M M A R Y";
  const labelW = ctx.measureText(pillLabel).width;
  const dotCx = W - pad - 8, dotCy = headerY + 20;
  ctx.textAlign = "left"; ctx.fillStyle = pnlColor;
  ctx.fillText(pillLabel, dotCx - 24 - labelW, dotCy + 5);
  ctx.strokeStyle = pnlColor + "88"; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(dotCx, dotCy, 7, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = pnlColor; ctx.beginPath(); ctx.arc(dotCx, dotCy, 3.4, 0, Math.PI * 2); ctx.fill();

  // Hero — Month P&L (borderless, matching the trade card's P&L treatment)
  ctx.textAlign = "left"; ctx.fillStyle = "#8a93a8"; ctx.font = "700 15px Inter, sans-serif";
  ctx.fillText(monthLabel.toUpperCase(), pad, heroY + 22);
  ctx.fillStyle = pnlColor; ctx.font = "800 62px Inter, sans-serif";
  ctx.fillText(fmt$(netPnl), pad, heroY + 92);

  // Stats bar — Trades / Green Days / Red Days / Win Rate, 4 columns
  ctx.strokeStyle = "#A1E5034d"; ctx.lineWidth = 1.5;
  roundRectPath(ctx, pad, statsBarY, W - pad * 2, statsBarH, 18); ctx.stroke();
  const statCols = [
    ["symbol", "#00E5FF", "TRADES", String(tradeCount)],
    ["outcome-win", "#A1E503", "GREEN DAYS", String(greenDays)],
    ["outcome-loss", "#FF2965", "RED DAYS", String(redDays)],
    ["percent", "#FFD400", "DAY WIN RATE", `${dayWinPct}%`],
  ];
  const colW = (W - pad * 2) / 4, iconBoxSize = 42;
  statCols.forEach(([icon, color, label, value], i) => {
    const colX = pad + colW * i;
    if (i > 0) { ctx.strokeStyle = "#ffffff16"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(colX, statsBarY + 14); ctx.lineTo(colX, statsBarY + statsBarH - 14); ctx.stroke(); }
    const iconX = colX + 22, iconCy = statsBarY + statsBarH / 2;
    ctx.fillStyle = color + "1a"; roundRectPath(ctx, iconX, iconCy - iconBoxSize / 2, iconBoxSize, iconBoxSize, 11); ctx.fill();
    ctx.strokeStyle = color + "55"; ctx.lineWidth = 1.5; roundRectPath(ctx, iconX, iconCy - iconBoxSize / 2, iconBoxSize, iconBoxSize, 11); ctx.stroke();
    drawStatIcon(ctx, iconX + iconBoxSize / 2, iconCy, 16, icon, color);
    const textX = iconX + iconBoxSize + 15;
    ctx.textAlign = "left"; ctx.fillStyle = "#6b7488"; ctx.font = "700 11px Inter, sans-serif";
    ctx.fillText(label, textX, iconCy - 8);
    ctx.fillStyle = "#eef0f5"; ctx.font = "800 19px Inter, sans-serif";
    ctx.fillText(value, textX, iconCy + 17);
  });

  // Calendar label
  ctx.textAlign = "left"; ctx.fillStyle = "#A1E503"; ctx.font = "700 14px Inter, sans-serif";
  const calTitleY = statsBarY + statsBarH + 30 + 24;
  drawStatIcon(ctx, pad + 10, calTitleY - 5, 11, "calendar", "#A1E503");
  ctx.fillText("M O N T H   C A L E N D A R", pad + 30, calTitleY);

  // Calendar grid box
  ctx.strokeStyle = "#A1E5034d"; ctx.lineWidth = 1.5;
  roundRectPath(ctx, pad, calY, W - pad * 2, calH, 18); ctx.stroke();

  const gridPad = 16, gridX = pad + gridPad, gridW = W - pad * 2 - gridPad * 2;
  const dowLabels = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const cellW = (gridW - cellGap * 6) / 7;
  ctx.textAlign = "center"; ctx.font = "700 11px Inter, sans-serif"; ctx.fillStyle = "#6b7488";
  dowLabels.forEach((d, i) => { ctx.fillText(d, gridX + cellW * i + cellW / 2, calY + gridPad + 24); });

  const gridTop = calY + gridPad + dowH;
  cells.forEach((row, ri) => {
    row.forEach((c, ci) => {
      const x = gridX + ci * (cellW + cellGap), y = gridTop + ri * (cellH + cellGap);
      if (!c) { ctx.fillStyle = "#ffffff05"; roundRectPath(ctx, x, y, cellW, cellH, 10); ctx.fill(); return; }
      const hasT = c.count > 0;
      const cellColor = !hasT ? null : c.pnl >= 0 ? "#A1E503" : "#FF2965";
      ctx.fillStyle = hasT ? cellColor + "1c" : "#ffffff08";
      roundRectPath(ctx, x, y, cellW, cellH, 10); ctx.fill();
      ctx.strokeStyle = hasT ? cellColor + "60" : "#ffffff14"; ctx.lineWidth = 1.2;
      roundRectPath(ctx, x, y, cellW, cellH, 10); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillStyle = "#5b6478"; ctx.font = "600 11px Inter, sans-serif";
      ctx.fillText(String(c.day), x + cellW - 8, y + 17);
      if (hasT) {
        ctx.textAlign = "center"; ctx.fillStyle = cellColor; ctx.font = "800 15px Inter, sans-serif";
        const amt = `${c.pnl >= 0 ? "+" : "-"}$${Math.abs(Math.round(c.pnl))}`;
        ctx.fillText(amt, x + cellW / 2, y + cellH / 2 + 8);
        ctx.font = "600 10px Inter, sans-serif"; ctx.fillStyle = "#8a93a8";
        ctx.fillText(`${c.count} trade${c.count !== 1 ? "s" : ""}`, x + cellW / 2, y + cellH - 12);
      }
    });
  });

  // Bottom tagline
  const taglineText = "WINNER IS JUST A LOSER THAT TRIES ONE MORE TIME";
  const taglineSpaced = taglineText.split("").map(c => c === " " ? "   " : c).join(" ");
  const taglineMaxW = W - pad * 2 - 40;
  let taglineSize = 15;
  ctx.textAlign = "center"; ctx.fillStyle = "#A1E503bb";
  ctx.font = `700 ${taglineSize}px Inter, sans-serif`;
  while (ctx.measureText(taglineSpaced).width > taglineMaxW && taglineSize > 9) {
    taglineSize -= 1; ctx.font = `700 ${taglineSize}px Inter, sans-serif`;
  }
  ctx.fillText(taglineSpaced, W / 2, layout.taglineY);

  ctx.font = "600 13px Inter, sans-serif"; ctx.fillStyle = "#5b6478"; ctx.textAlign = "center";
  ctx.fillText(SHARE_SITE_URL, W / 2, layout.urlY);
}

// Builds the compact per-day payload shared by the PNG renderer, the shared
// link, and the public read-only view — one source of truth for "what a
// month share contains."
function buildMonthSharePayload(state, current) {
  const { trades, activeAccount, accounts } = state;
  const year = current.getFullYear(), month = current.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const leading = new Date(year, month, 1).getDay();
  const accTrades = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const toKey = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dayCell = (d) => {
    const key = toKey(year, month, d);
    const dt = accTrades.filter(t => t.date.startsWith(key));
    const fees = t => parseFloat(t.fees) || 0;
    const pnl = dt.reduce((s, t) => s + (t.pnl - fees(t)), 0);
    return { day: d, pnl, count: dt.length };
  };
  const flatCells = [];
  for (let i = 0; i < leading; i++) flatCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) flatCells.push(dayCell(d));
  while (flatCells.length % 7 !== 0) flatCells.push(null);
  const cells = [];
  for (let i = 0; i < flatCells.length; i += 7) cells.push(flatCells.slice(i, i + 7));

  const monthTrades = accTrades.filter(t => { const d = new Date(t.date); return d.getFullYear() === year && d.getMonth() === month; });
  const stats = calcStats(monthTrades);
  const dayPnls = cells.flat().filter(Boolean).filter(c => c.count > 0);
  const greenDays = dayPnls.filter(c => c.pnl >= 0).length;
  const redDays = dayPnls.filter(c => c.pnl < 0).length;
  const accountLabel = activeAccount === "all" ? "All Accounts" : (accounts.find(a => a.id === activeAccount)?.name || "");

  return {
    monthLabel: current.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    dateRange: current.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    accountLabel, netPnl: stats.netPnl, tradeCount: monthTrades.length, greenDays, redDays, cells,
  };
}

// Public-profile snapshot — deliberately excludes notes, mood, and
// screenshots even though the person has opted in to a public profile;
// those stay private regardless (only the trade facts themselves, which is
// what "see my trades" means here, are exposed).
function buildPublicProfilePayload(state) {
  const stats = calcStats(state.trades);
  const sorted = [...state.trades].sort((a, b) => new Date(b.date) - new Date(a.date));
  const recentTrades = sorted.slice(0, 15).map(t => ({
    symbol: t.symbol, direction: t.direction, date: t.date, outcome: t.outcome,
    pnl: t.pnl - (parseFloat(t.fees) || 0), pips: t.pips,
  }));
  let streak = 0;
  for (const t of sorted) { if (t.outcome === "Win") streak++; else break; }
  return {
    name: state.currentUser?.name || "Trader",
    avatarUrl: state.profileAvatar || null,
    netPnl: stats.netPnl, winRate: stats.winRate, profitFactor: stats.profitFactor,
    totalTrades: state.trades.length, streak, recentTrades,
  };
}

async function renderMonthShareCardPNG(monthPayload) {
  if (document.fonts?.ready) { try { await document.fonts.ready; } catch {} }
  const layout = shareMonthCardLayout(monthPayload.cells.length);
  const canvas = document.createElement("canvas");
  canvas.width = layout.W; canvas.height = layout.H;
  const ctx = canvas.getContext("2d");
  let logoImg = null;
  try { logoImg = await loadImageFromURL(logoUrl); } catch { logoImg = null; }
  drawMonthShareCard(ctx, layout, monthPayload, logoImg);
  return new Promise(resolve => canvas.toBlob(resolve, "image/png"));
}

// Step 1 of the image flow — pick which screenshot, its aspect, and its
// crop/zoom. The chart-crop preview canvas uses the exact same
// drawShareChartCrop() call the final export uses, just at a smaller size.
// ─── SHARE FLOW — shared step-wizard chrome ─────────────────────────────────
// One consistent shell (icon chip, title, step-progress dots, footer) used by
// every screen in the share flow (chooser → frame → result, and the link
// variant) so the whole thing reads as one guided flow instead of four
// separately-styled popups.
const CameraIcon = ({ size = 20, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13.5" r="3.5" />
  </svg>
);
const LinkIcon = ({ size = 20, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 17H7a5 5 0 0 1 0-10h2" /><path d="M15 7h2a5 5 0 0 1 0 10h-2" /><path d="M8 12h8" />
  </svg>
);
function ShareStepChrome({ icon, iconColor, title, subtitle, step, totalSteps, onClose, maxWidth = 480, children, footer }) {
  // Portaled to <body> — this modal gets triggered from deep inside scrolling
  // page content (e.g. the Calendar section, itself inside Dashboard's own
  // scroll container). Rendering it in place and relying on `position: fixed`
  // is unreliable there — some browsers treat a scrolling ancestor as the
  // containing block for fixed descendants, so the popup ends up positioned
  // relative to that container's scroll position instead of the real
  // viewport. A portal sidesteps that by mounting the DOM node directly on
  // <body>, guaranteeing it's always centered in the actual viewport.
  return createPortal(
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 210, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && onClose && onClose()}>
      <div className="fade-in" onClick={e => e.stopPropagation()} style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 20, padding: 0, width: "100%", maxWidth, maxHeight: "92vh", overflowY: "auto", boxShadow: `0 0 0 1px ${C.accent}22, 0 20px 60px #000a` }}>
        <div style={{ padding: "22px 24px 0" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 14, marginBottom: step ? 14 : 6 }}>
            <div style={{ width: 40, height: 40, borderRadius: 12, background: (iconColor || C.accent) + "1f", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: iconColor || C.accent }}>{icon}</div>
            <div style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>
              <h2 style={{ fontSize: 17, fontWeight: 800, margin: 0 }}>{title}</h2>
              {subtitle && <div style={{ fontSize: 12.5, color: C.textMuted, marginTop: 3, lineHeight: 1.4 }}>{subtitle}</div>}
            </div>
            {onClose && <button onClick={onClose} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer", flexShrink: 0, lineHeight: 1 }}>×</button>}
          </div>
          {step && (
            <div style={{ display: "flex", gap: 5, marginBottom: 18 }}>
              {Array.from({ length: totalSteps }).map((_, i) => (
                <div key={i} style={{ flex: 1, height: 3, borderRadius: 2, background: i < step ? C.accent : C.border }} />
              ))}
            </div>
          )}
        </div>
        <div style={{ padding: "0 24px 22px" }}>{children}</div>
        {footer && <div style={{ padding: "16px 24px", borderTop: `1px solid ${C.border}`, display: "flex", gap: 10 }}>{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

function FrameChartModal({ trade, onCancel, onConfirm }) {
  const screenshots = trade.screenshots || [];
  const [shotIndex, setShotIndex] = useState(0);
  const [aspect, setAspect] = useState("wide");
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [imgEl, setImgEl] = useState(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const canvasRef = useRef();
  const dragRef = useRef(null);
  const shot = screenshots[shotIndex];

  useEffect(() => {
    setImgEl(null); setImgFailed(false);
    if (shot?.url) loadImageFromURL(shot.url).then(setImgEl).catch(() => { setImgEl(null); setImgFailed(true); });
  }, [shot?.url]);

  useEffect(() => { setZoom(1); setOffset({ x: 0, y: 0 }); }, [shotIndex, aspect]);

  const PREVIEW_W = 452;
  const layout = shareCardLayout(aspect);
  const previewH = Math.round(layout.chartH * (PREVIEW_W / (layout.W - layout.pad * 2)));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    canvas.width = PREVIEW_W; canvas.height = previewH;
    ctx.fillStyle = "#151b2c"; ctx.fillRect(0, 0, PREVIEW_W, previewH);
    if (imgEl) drawShareChartCrop(ctx, imgEl, 0, 0, PREVIEW_W, previewH, zoom, offset.x, offset.y);
  }, [imgEl, zoom, offset, previewH]);

  const onPointerDown = e => { dragRef.current = { startX: e.clientX, startY: e.clientY, offset }; e.currentTarget.setPointerCapture(e.pointerId); };
  const onPointerMove = e => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX, dy = e.clientY - dragRef.current.startY;
    setOffset({
      x: clamp(dragRef.current.offset.x - dx / (PREVIEW_W / 2), -1, 1),
      y: clamp(dragRef.current.offset.y - dy / (previewH / 2), -1, 1),
    });
  };
  const onPointerUp = () => { dragRef.current = null; };

  const create = async () => {
    if (!shot?.url || generating) return;
    setGenerating(true);
    try { await onConfirm({ screenshotUrl: shot.url, aspect, zoom, offsetX: offset.x, offsetY: offset.y }); }
    finally { setGenerating(false); }
  };

  const toggleBtn = (val, label, Icon) => (
    <button onClick={() => setAspect(val)} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "10px 0", borderRadius: 12, border: `1px solid ${aspect === val ? C.accent : C.border}`, background: aspect === val ? C.accentDim : C.surfaceHigh, color: aspect === val ? C.accent : C.textMuted, fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
      <Icon size={16} /> {label}
    </button>
  );
  const WideIcon = ({ size }) => <svg width={size} height={size * 0.7} viewBox="0 0 24 17" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="1" width="22" height="15" rx="2.5" /></svg>;
  const TallIcon = ({ size }) => <svg width={size * 0.7} height={size} viewBox="0 0 17 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="1" width="15" height="22" rx="2.5" /></svg>;

  return (
    <ShareStepChrome icon={<CameraIcon />} title="Frame your chart" subtitle="Drag to move, use the slider to zoom — what you see is what goes on the card." step={2} totalSteps={3} onClose={onCancel} maxWidth={520}
      footer={<>
        <Btn variant="ghost" onClick={onCancel} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
        <Btn disabled={!imgEl || generating} onClick={create} style={{ flex: 1, justifyContent: "center" }}>{generating ? "Creating…" : "Create Image →"}</Btn>
      </>}>

      {/* Source strip — screenshot picker + aspect toggle grouped in one card */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, padding: 12, marginBottom: 14 }}>
        {screenshots.length > 1 && (
          <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            {screenshots.map((s, i) => (
              <button key={i} onClick={() => setShotIndex(i)} style={{ width: 56, height: 40, borderRadius: 8, overflow: "hidden", border: `2px solid ${i === shotIndex ? C.accent : C.border}`, padding: 0, background: C.surfaceHigh, cursor: "pointer", flexShrink: 0 }}>
                <img src={s.url} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
              </button>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          {toggleBtn("wide", "Wide", WideIcon)}
          {toggleBtn("tall", "Tall", TallIcon)}
        </div>
      </div>

      {/* Live preview */}
      <div style={{ position: "relative", marginBottom: 14 }}>
        <div style={{ position: "absolute", top: 10, left: 10, zIndex: 2, background: "#000a", border: `1px solid ${C.accent}55`, borderRadius: 999, padding: "3px 10px", fontSize: 10, fontWeight: 700, color: C.accent, letterSpacing: 0.5 }}>LIVE PREVIEW</div>
        <div style={{ borderRadius: 14, overflow: "hidden", border: `1px solid ${C.accent}40`, boxShadow: `0 0 0 1px ${C.border}, 0 8px 24px #0007`, position: "relative", touchAction: "none", cursor: imgEl ? "grab" : "default" }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp}>
          <canvas ref={canvasRef} style={{ width: "100%", height: previewH, display: "block" }} />
          {!imgEl && (
            <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13, pointerEvents: "none" }}>
              {!screenshots.length ? "No screenshots on this trade" : imgFailed ? "This chart can't be used on a picture card (the linked site blocks it). Pick an uploaded screenshot, or share as a link." : "Loading chart…"}
            </div>
          )}
        </div>
      </div>

      {/* Zoom control */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 14px" }}>
        <span style={{ color: C.textMuted, fontSize: 15 }}>−</span>
        <input type="range" min="1" max="3" step="0.01" value={zoom} onChange={e => setZoom(parseFloat(e.target.value))} style={{ flex: 1, accentColor: C.accent }} />
        <span style={{ color: C.textMuted, fontSize: 15 }}>+</span>
        <div className="mono" style={{ fontSize: 12, fontWeight: 700, color: C.accent, width: 42, textAlign: "right" }}>{Math.round(zoom * 100)}%</div>
        <Btn small variant="ghost" onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }}>Reset</Btn>
      </div>
    </ShareStepChrome>
  );
}

// Step 2 — final PNG preview with Download / Copy.
function ShareCardResultModal({ trade, pngUrl, onBack, onClose }) {
  const [copied, setCopied] = useState(false);
  const download = () => {
    const a = document.createElement("a");
    a.href = pngUrl; a.download = `${(trade.symbol || "trade").replace(/[^a-z0-9]/gi, "_")}_${trade.date ? trade.date.slice(0, 10) : "trade"}.png`;
    document.body.appendChild(a); a.click(); a.remove();
  };
  const copyImage = async () => {
    try {
      const res = await fetch(pngUrl); const blob = await res.blob();
      await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { download(); }
  };
  return (
    <ShareStepChrome icon={<span style={{ fontSize: 18 }}>✓</span>} title="Your card is ready" subtitle="Share it anywhere — download the file or copy it straight to your clipboard." step={3} totalSteps={3} onClose={onClose} maxWidth={400}
      footer={<>
        <Btn variant="ghost" onClick={onBack} style={{ flex: 1, justifyContent: "center" }}>← Re-frame</Btn>
        <Btn onClick={download} style={{ flex: 1, justifyContent: "center" }}>⬇ Download</Btn>
      </>}>
      <div style={{ borderRadius: 14, overflow: "hidden", border: `1px solid ${C.accent}40`, boxShadow: `0 0 0 1px ${C.border}, 0 8px 24px #0007`, marginBottom: 14 }}>
        <img src={pngUrl} style={{ width: "100%", display: "block" }} />
      </div>
      <Btn variant="tealOutline" onClick={copyImage} style={{ width: "100%", justifyContent: "center" }}>{copied ? "✓ Copied to clipboard!" : "📋 Copy Image"}</Btn>
    </ShareStepChrome>
  );
}

// Step 0 — chooser between the new PNG card and the existing view-only link.
function ShareChooserModal({ trade, onClose, onPickImage, onPickLink }) {
  const hasScreenshots = (trade.screenshots || []).length > 0;
  const tile = (Icon, iconColor, title, sub, onClick, disabled) => (
    <button onClick={disabled ? undefined : onClick} style={{
      flex: 1, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 10,
      padding: "22px 14px", borderRadius: 16, border: `1px solid ${C.border}`, background: C.surfaceHigh, color: C.text,
      cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.45 : 1, transition: "border-color 0.15s, background 0.15s",
    }}
      onMouseEnter={disabled ? null : e => { e.currentTarget.style.borderColor = iconColor; e.currentTarget.style.background = iconColor + "10"; }}
      onMouseLeave={disabled ? null : e => { e.currentTarget.style.borderColor = C.border; e.currentTarget.style.background = C.surfaceHigh; }}>
      <div style={{ width: 44, height: 44, borderRadius: 12, background: iconColor + "1f", color: iconColor, display: "flex", alignItems: "center", justifyContent: "center" }}><Icon size={20} /></div>
      <div style={{ fontWeight: 700, fontSize: 13.5 }}>{title}</div>
      <div style={{ fontSize: 11, color: C.textDim, lineHeight: 1.4 }}>{sub}</div>
    </button>
  );
  return (
    <ShareStepChrome icon={<LinkIcon />} title="Share" subtitle={`${trade.symbol} · ${fmtDate(trade.date)} — 1 trade`} step={1} totalSteps={3} onClose={onClose} maxWidth={420}>
      <div style={{ display: "flex", gap: 12 }}>
        {tile(CameraIcon, C.accent, "Image for social", hasScreenshots ? "A card you can post anywhere" : "Add a chart screenshot first", onPickImage, !hasScreenshots)}
        {tile(LinkIcon, C.blue, "Shareable link", "Anyone with the link can view it", onPickLink, false)}
      </div>
    </ShareStepChrome>
  );
}

// ─── MONTH CALENDAR SHARE FLOW ───────────────────────────────────────────────
// Same idea as the single-trade share flow (chooser → image or link) but for
// a whole month's calendar. No "frame your chart" step — there's no
// screenshot to crop, so picking "Image for social" renders straight away.
function MonthShareModal({ state, current, onClose }) {
  const [step, setStep] = useState("chooser"); // chooser | generating | image | link
  const [pngUrl, setPngUrl] = useState(null);
  const [link, setLink] = useState(null);
  const [linkError, setLinkError] = useState("");
  const [copied, setCopied] = useState(false);

  const monthPayload = useMemo(() => buildMonthSharePayload(state, current), [state, current]);

  const pickImage = async () => {
    setStep("generating");
    try {
      const blob = await renderMonthShareCardPNG(monthPayload);
      setPngUrl(URL.createObjectURL(blob));
      setStep("image");
    } catch { setStep("chooser"); }
  };
  const pickLink = async () => {
    setStep("link"); setLinkError("");
    try { setLink(await createMonthShareLink(monthPayload)); }
    catch (err) { setLinkError(err?.message ? `Couldn't generate link: ${err.message}` : "Couldn't generate link. Try again."); }
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = pngUrl; a.download = `${monthPayload.monthLabel.replace(/\s+/g, "_")}_calendar.png`;
    document.body.appendChild(a); a.click(); a.remove();
  };
  const copyImage = async () => {
    try {
      const res = await fetch(pngUrl); const blob = await res.blob();
      await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { download(); }
  };
  const copyLink = () => { if (link) navigator.clipboard.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); };

  if (step === "chooser") {
    const tile = (Icon, iconColor, title, sub, onClick) => (
      <button onClick={onClick} style={{
        flex: 1, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 10,
        padding: "22px 14px", borderRadius: 16, border: `1px solid ${C.border}`, background: C.surfaceHigh, color: C.text, cursor: "pointer", transition: "border-color 0.15s, background 0.15s",
      }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = iconColor; e.currentTarget.style.background = iconColor + "10"; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = C.border; e.currentTarget.style.background = C.surfaceHigh; }}>
        <div style={{ width: 44, height: 44, borderRadius: 12, background: iconColor + "1f", color: iconColor, display: "flex", alignItems: "center", justifyContent: "center" }}><Icon size={20} /></div>
        <div style={{ fontWeight: 700, fontSize: 13.5 }}>{title}</div>
        <div style={{ fontSize: 11, color: C.textDim, lineHeight: 1.4 }}>{sub}</div>
      </button>
    );
    return (
      <ShareStepChrome icon={<NavIcon name="calendar" size={18} />} title="Share Calendar" subtitle={`${monthPayload.monthLabel} — ${monthPayload.tradeCount} trade${monthPayload.tradeCount !== 1 ? "s" : ""}`} onClose={onClose} maxWidth={420}>
        <div style={{ display: "flex", gap: 12 }}>
          {tile(CameraIcon, C.accent, "Image for social", "A card you can post anywhere", pickImage)}
          {tile(LinkIcon, C.blue, "Shareable link", "Anyone with the link can view it", pickLink)}
        </div>
      </ShareStepChrome>
    );
  }

  if (step === "generating") {
    return (
      <ShareStepChrome icon={<CameraIcon />} title="Creating your calendar card…" onClose={onClose} maxWidth={420}>
        <div style={{ display: "flex", justifyContent: "center", padding: "34px 0" }}><SpadeLoader label="Rendering…" /></div>
      </ShareStepChrome>
    );
  }

  if (step === "image") {
    return (
      <ShareStepChrome icon={<span style={{ fontSize: 18 }}>✓</span>} title="Your card is ready" subtitle="Share it anywhere — download the file or copy it straight to your clipboard." onClose={onClose} maxWidth={400}
        footer={<>
          <Btn variant="ghost" onClick={() => setStep("chooser")} style={{ flex: 1, justifyContent: "center" }}>← Back</Btn>
          <Btn onClick={download} style={{ flex: 1, justifyContent: "center" }}>⬇ Download</Btn>
        </>}>
        <div style={{ borderRadius: 14, overflow: "hidden", border: `1px solid ${C.accent}40`, boxShadow: `0 0 0 1px ${C.border}, 0 8px 24px #0007`, marginBottom: 14 }}>
          <img src={pngUrl} style={{ width: "100%", display: "block" }} />
        </div>
        <Btn variant="tealOutline" onClick={copyImage} style={{ width: "100%", justifyContent: "center" }}>{copied ? "✓ Copied to clipboard!" : "📋 Copy Image"}</Btn>
      </ShareStepChrome>
    );
  }

  // link step
  return (
    <ShareStepChrome icon={<LinkIcon />} iconColor={C.blue} title="Shareable Link" subtitle="Anyone with this link can view your calendar — no account needed." onClose={onClose} maxWidth={460}>
      {linkError ? (
        <div style={{ color: C.red, fontSize: 13, marginBottom: 10 }}>{linkError} <span onClick={pickLink} style={{ color: C.accent, cursor: "pointer", fontWeight: 700 }}>Retry</span></div>
      ) : (
        <>
          <div className="mono" style={{ background: C.bg, border: `1px solid ${C.accent}30`, borderRadius: 12, padding: "14px 16px", fontSize: 12, color: C.textMuted, wordBreak: "break-all", marginBottom: 14, lineHeight: 1.7 }}>{link || "Generating link…"}</div>
          <Btn onClick={copyLink} disabled={!link} style={{ width: "100%", justifyContent: "center" }}>{copied ? "✓ Copied to clipboard!" : <><LinkIcon size={15} /> Copy Share Link</>}</Btn>
        </>
      )}
      <div style={{ marginTop: 16, padding: 14, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12 }}>
        <SectionLabel>Month Summary</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          {[["Month", monthPayload.monthLabel], ["Trades", monthPayload.tradeCount], ["Net P&L", fmt$(monthPayload.netPnl)], ["Green Days", monthPayload.greenDays], ["Red Days", monthPayload.redDays], ["Account", monthPayload.accountLabel || "—"]].map(([k, v]) => (
            <div key={k}><span style={{ fontSize: 11, color: C.textDim }}>{k}: </span><span style={{ fontSize: 12, fontWeight: 600 }}>{v}</span></div>
          ))}
        </div>
      </div>
    </ShareStepChrome>
  );
}


// images: array of URL strings. index: currently shown position. onNavigate(newIndex): called when user moves prev/next.
function ImageLightbox({ images, index, onClose, onNavigate, labels, title = "Trade Screenshot" }) {
  const hasMultiple = Array.isArray(images) && images.length > 1;
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [copied, setCopied] = useState(false);
  const draggingRef = useRef(false);
  const lastPosRef = useRef({ x: 0, y: 0 });

  const goPrev = e => { e && e.stopPropagation(); if (!hasMultiple) return; onNavigate((index - 1 + images.length) % images.length); };
  const goNext = e => { e && e.stopPropagation(); if (!hasMultiple) return; onNavigate((index + 1) % images.length); };

  // Reset zoom/pan whenever the displayed image changes.
  useEffect(() => { setZoom(1); setOffset({ x: 0, y: 0 }); }, [index]);

  useEffect(() => {
    const onKey = e => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") goPrev();
      else if (e.key === "ArrowRight") goNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, index, images]);

  // Wheel zooms in (scroll up) and out (scroll down), clamped 1x–5x. Panning
  // offset resets automatically once zoomed all the way back out to 1x.
  const handleWheel = e => {
    e.preventDefault(); e.stopPropagation();
    const factor = 1 + Math.abs(e.deltaY) * 0.0015;
    setZoom(z => {
      const next = e.deltaY < 0 ? z * factor : z / factor;
      const clamped = Math.min(5, Math.max(1, next));
      if (clamped <= 1) setOffset({ x: 0, y: 0 });
      return clamped;
    });
  };
  const handleMouseDown = e => {
    if (zoom <= 1) return;
    e.stopPropagation();
    draggingRef.current = true;
    lastPosRef.current = { x: e.clientX, y: e.clientY };
  };
  const handleMouseMove = e => {
    if (!draggingRef.current) return;
    const dx = e.clientX - lastPosRef.current.x, dy = e.clientY - lastPosRef.current.y;
    lastPosRef.current = { x: e.clientX, y: e.clientY };
    setOffset(o => ({ x: o.x + dx, y: o.y + dy }));
  };
  const stopDrag = () => { draggingRef.current = false; };
  const resetZoom = e => { e && e.stopPropagation(); setZoom(1); setOffset({ x: 0, y: 0 }); };
  const toggleZoom = e => { e && e.stopPropagation(); if (zoom > 1) resetZoom(); else { setZoom(2.5); setOffset({ x: 0, y: 0 }); } };

  const url = Array.isArray(images) ? images[index] : images;
  const label = labels && labels[index];

  const handleCopy = async e => {
    e.stopPropagation();
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch {}
    }
  };
  const handleNewTab = e => { e.stopPropagation(); window.open(url, "_blank", "noopener"); };

  const headerBtn = { border: "none", borderRadius: 20, padding: "7px 14px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" };

  // Block wheel-driven scroll chaining to the page behind this popup. The
  // image itself still zooms (its own onWheel below calls preventDefault),
  // but wheeling over the header/backdrop/anywhere else in the lightbox
  // must not leak through to whatever scrollable page is rendering behind it.
  const blockWheel = e => { e.preventDefault(); e.stopPropagation(); };
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prevOverflow; };
  }, []);

  return (
    <div onClick={onClose} onWheel={blockWheel} style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div onClick={e => e.stopPropagation()} style={{ display: "flex", flexDirection: "column", width: "min(94vw, 1100px)", height: "min(88vh, 780px)", background: C.modalBg || C.surface, border: `1px solid ${C.border}`, borderRadius: 16, boxShadow: "0 24px 70px #000b", overflow: "hidden" }}>
        {/* Header bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "14px 18px", borderBottom: `1px solid ${C.border}`, flexWrap: "wrap" }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: C.text, flexShrink: 0 }}>
            {title}{label ? <span style={{ color: C.textMuted, fontWeight: 600 }}> · {label}</span> : null}
          </div>
          <div style={{ flex: 1, textAlign: "center", fontSize: 12, color: C.textDim, minWidth: 220 }}>
            Scroll to zoom in/out · Drag to pan · Double-click to reset
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <button onClick={handleCopy} style={{ ...headerBtn, background: `linear-gradient(90deg, ${C.accent}, ${C.accent2})`, color: "#000" }}>
              {copied ? "✓ Copied" : <>⧉ Copy</>}
            </button>
            <button onClick={handleNewTab} style={{ ...headerBtn, background: C.accentDim, color: C.accent, border: `1px solid ${C.accent}55` }}>
              ↗ New Tab
            </button>
            <button onClick={onClose} aria-label="Close" style={{ border: "none", background: C.surfaceHigh, color: C.text, borderRadius: "50%", width: 32, height: 32, fontSize: 18, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>×</button>
          </div>
        </div>

        {/* Image area */}
        <div style={{ position: "relative", flex: 1, minHeight: 0, background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", cursor: zoom > 1 ? "grab" : "zoom-in" }}>
          <img src={url} alt=""
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={stopDrag}
            onMouseLeave={stopDrag}
            onDoubleClick={toggleZoom}
            draggable={false}
            style={{ maxWidth: "94%", maxHeight: "94%", objectFit: "contain", transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`, transition: draggingRef.current ? "none" : "transform 0.08s ease-out", userSelect: "none", touchAction: "none" }} />

          {zoom > 1 && (
            <div onClick={resetZoom} title="Reset zoom" style={{ position: "absolute", top: 14, right: 14, background: "#00000088", border: `1px solid ${C.border}`, borderRadius: 20, padding: "5px 12px", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{Math.round(zoom * 100)}% · Reset</div>
          )}

          {hasMultiple && (
            <>
              <button onClick={goPrev} aria-label="Previous image" style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", background: "#00000088", border: `1px solid ${C.border}`, borderRadius: "50%", width: 40, height: 40, color: "#fff", fontSize: 20, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>‹</button>
              <button onClick={goNext} aria-label="Next image" style={{ position: "absolute", right: 14, top: "50%", transform: "translateY(-50%)", background: "#00000088", border: `1px solid ${C.border}`, borderRadius: "50%", width: 40, height: 40, color: "#fff", fontSize: 20, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>›</button>
              <div style={{ position: "absolute", bottom: 14, left: "50%", transform: "translateX(-50%)", background: "#00000088", border: `1px solid ${C.border}`, borderRadius: 20, padding: "5px 12px", color: "#fff", fontSize: 12, fontWeight: 600 }}>{index + 1} / {images.length}</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── COPY TRADE TO ACCOUNT ────────────────────────────────────────────────────
// Dropdown that lets a user duplicate a trade into any of their accounts
// (including the trade's current account, to create a plain duplicate).
function CopyToAccountMenu({ trade, state, dispatch, iconOnly }) {
  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const { accounts } = state;
  const close = () => setOpen(false);
  const copyTo = (accountId) => {
    dispatch({ type: "COPY_TRADE", trade, accountId });
    setCopiedId(accountId);
    setTimeout(() => setCopiedId(null), 1200);
    setTimeout(close, 550);
  };
  return (
    <div style={{ position: "relative", display: "inline-block" }} onClick={e => e.stopPropagation()}>
      {iconOnly ? (
        <button onClick={() => setOpen(o => !o)} title="Copy to account" style={{ width: 28, height: 28, borderRadius: 7, border: "none", background: C.purpleDim, color: C.purple, cursor: "pointer", fontSize: 12 }}>📋</button>
      ) : (
        <Btn small variant="ghost" onClick={() => setOpen(o => !o)}>📋 Copy to Account</Btn>
      )}
      {open && (
        <>
          <div onClick={close} style={{ position: "fixed", inset: 0, zIndex: 149 }} />
          <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, minWidth: 220, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: 6, boxShadow: "0 12px 30px #000a", zIndex: 150, maxHeight: 320, overflowY: "auto" }}>
            <div style={{ padding: "6px 10px", fontSize: 11, color: C.textDim, textTransform: "uppercase", letterSpacing: 1 }}>Copy this trade to</div>
            {accounts.length === 0 && <div style={{ padding: "8px 10px", fontSize: 13, color: C.textDim }}>No accounts yet.</div>}
            {accounts.map(a => (
              <div key={a.id} onClick={() => copyTo(a.id)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 7, cursor: "pointer", fontSize: 13, color: C.text }}>
                <span style={{ width: 7, height: 7, borderRadius: "50%", background: a.color, flexShrink: 0 }} />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}{a.id === trade.account ? " (current)" : ""}</span>
                {copiedId === a.id && <span style={{ color: C.accent, fontSize: 11, fontWeight: 700 }}>Copied ✓</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── PUBLIC TRADE VIEW (when URL has #share=...) ─────────────────────────────
// One trade, read-only (used by shared-trade links and by friends' calendars)
function SharedTradeBody({ trade }) {
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const shotUrls = (trade.screenshots || []).map(s => s.url);
  const shotLabels = (trade.screenshots || []).map(s => s.timeframe);
  return (
    <>
      {lightboxIndex !== null && <ImageLightbox images={shotUrls} labels={shotLabels} index={lightboxIndex} onClose={() => setLightboxIndex(null)} onNavigate={setLightboxIndex} />}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 18 }}>
          <div style={{ fontSize: 28, fontWeight: 800 }}>{trade.symbol}</div>
          <Badge color={trade.direction === "Long" ? C.accent : C.red}>{trade.direction}</Badge>
          <Badge color={outcomeColor(trade.outcome, trade.pnl)}>{trade.outcome || (trade.pnl >= 0 ? "Win" : "Loss")}</Badge>
          <div style={{ flex: 1 }} />
          <div className="mono" style={{ fontSize: 32, fontWeight: 800, color: outcomeColor(trade.outcome, trade.pnl) }}>{fmt$(trade.pnl)}</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
          {[["Date", fmtDate(trade.date)], ["Session", trade.session], ["Setup", trade.setup || "—"], ["Entry", trade.entry ? `$${trade.entry}` : "—"], ["Exit", trade.exit ? `$${trade.exit}` : "—"], ["Pips", trade.pips ? `${trade.pips > 0 ? "+" : ""}${trade.pips}` : "—"], ["Size", `${trade.size} lot${trade.size > 1 ? "s" : ""}`], ["Mood", trade.mood], ["Outcome", trade.outcome]].map(([k, v]) => (
            <div key={k} style={{ background: C.surfaceHigh, borderRadius: 8, padding: "10px 12px" }}>
              <div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 4 }}>{k}</div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{v}</div>
            </div>
          ))}
        </div>
        {(trade.noteIdea || trade.noteEmotion || trade.noteResult) ? (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            {trade.noteIdea && <div style={{ padding: 14, background: C.surfaceHigh, borderRadius: 10 }}><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>💡 Trade Idea / Plan</div><div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteIdea}</div></div>}
            {trade.noteEmotion && <div style={{ padding: 14, background: C.surfaceHigh, borderRadius: 10 }}><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>❤️ Feelings & Emotions</div><div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteEmotion}</div></div>}
            {trade.noteResult && <div style={{ padding: 14, background: C.surfaceHigh, borderRadius: 10 }}><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>📝 Result & Takeaways</div><div style={{ fontSize: 14, color: C.textMuted, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteResult}</div></div>}
          </div>
        ) : trade.notes && <div style={{ marginTop: 16, padding: 14, background: C.surfaceHigh, borderRadius: 10, fontSize: 14, color: C.textMuted, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.notes}</div>}
      </Card>
      {trade.screenshots?.length > 0 && (
        <Card>
          <SectionLabel>Chart Screenshots</SectionLabel>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 10 }}>
            {trade.screenshots.map((s, i) => (
              <div key={s.id} style={{ position: "relative" }}>
                <ShotImg s={s} style={{ width: "100%", borderRadius: 8, border: `1px solid ${C.border}`, cursor: "zoom-in", display: "block" }} onClick={() => setLightboxIndex(i)} />
                {s.timeframe && <div style={{ position: "absolute", bottom: 6, left: 6, background: "#000c", color: "#fff", fontSize: 10.5, fontWeight: 800, padding: "3px 8px", borderRadius: 6 }}>{s.timeframe}</div>}
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

function PublicTradeView({ id }) {
  const [trade, setTrade] = useState(undefined); // undefined = loading, null = not found
  useEffect(() => { fetchSharedTrade(id).then(setTrade); }, [id]);
  if (trade === undefined) return <SpadeLoader label="Loading shared trade…" />;
  if (!trade) return <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", color: C.red }}>Invalid or expired trade link.</div>;
  return (
    <div style={{ minHeight: "100vh", background: C.bg, padding: 28, maxWidth: 680, margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: 28 }}>
        <img src={C.logoUrl} alt="" style={{ width: 44, height: 44, borderRadius: 12, marginBottom: 8, objectFit: "cover" }} />
        <div style={{ fontSize: 22, fontWeight: 800, color: C.accent, fontFamily: "'Inter', sans-serif" }}>DR. JOURNAL</div>
        <div style={{ fontSize: 11, color: C.textMuted, letterSpacing: 3, textTransform: "uppercase" }}>Shared Trade</div>
      </div>
      <SharedTradeBody trade={trade} />
      <div style={{ textAlign: "center", marginTop: 24, fontSize: 12, color: C.textDim }}>Shared via DR. JOURNAL Trading Journal</div>
    </div>
  );
}

// ─── PUBLIC MONTH VIEW (when URL has #sharemonth=...) ────────────────────────
function PublicMonthView({ id }) {
  const [month, setMonth] = useState(undefined); // undefined = loading, null = not found
  useEffect(() => { fetchSharedMonth(id).then(setMonth); }, [id]);
  if (month === undefined) return <SpadeLoader label="Loading shared calendar…" />;
  if (!month) return <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", color: C.red }}>Invalid or expired calendar link.</div>;
  const { monthLabel, accountLabel, netPnl, tradeCount, greenDays, redDays, cells } = month;
  const tradingDays = greenDays + redDays;
  const dayWinPct = tradingDays ? Math.round((greenDays / tradingDays) * 100) : 0;
  return (
    <div style={{ minHeight: "100vh", background: C.bg, padding: 28, maxWidth: 760, margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: 28 }}>
        <img src={C.logoUrl} alt="" style={{ width: 44, height: 44, borderRadius: 12, marginBottom: 8, objectFit: "cover" }} />
        <div style={{ fontSize: 22, fontWeight: 800, color: C.accent, fontFamily: "'Inter', sans-serif" }}>DR. JOURNAL</div>
        <div style={{ fontSize: 11, color: C.textMuted, letterSpacing: 3, textTransform: "uppercase" }}>Shared Calendar</div>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 4, flexWrap: "wrap" }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>{monthLabel}</div>
          {accountLabel && <Badge color={C.blue}>{accountLabel}</Badge>}
          <div style={{ flex: 1 }} />
          <div className="mono" style={{ fontSize: 30, fontWeight: 800, color: netPnl >= 0 ? C.accent : C.red }}>{fmt$(netPnl)}</div>
        </div>
        <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginTop: 14 }}>
          {[["Trades", tradeCount], ["Green Days", greenDays], ["Red Days", redDays], ["Day Win Rate", `${dayWinPct}%`]].map(([k, v]) => (
            <div key={k} style={{ background: C.surfaceHigh, borderRadius: 10, padding: "10px 12px" }}>
              <div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 4 }}>{k}</div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{v}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, marginBottom: 6 }}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => (
            <div key={d} style={{ textAlign: "center", fontSize: 11, color: C.textMuted, fontWeight: 700, padding: "8px 0", background: C.surfaceHigh, borderRadius: 8 }}>{d}</div>
          ))}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {cells.map((row, ri) => (
            <div key={ri} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
              {row.map((c, ci) => {
                const hasT = c && c.count > 0;
                const positive = hasT && c.pnl >= 0;
                return (
                  <div key={ci} style={{
                    minHeight: 74, borderRadius: 10, padding: "8px 10px", boxSizing: "border-box",
                    background: !c ? "transparent" : !hasT ? C.surfaceHigh : positive ? `${C.accent}1c` : `${C.red}1c`,
                    border: !c ? "none" : `1px solid ${!hasT ? C.border : positive ? C.accent + "70" : C.red + "70"}`,
                    display: "flex", flexDirection: "column", justifyContent: "space-between",
                  }}>
                    {c && <>
                      <div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 600, textAlign: "right" }}>{c.day}</div>
                      {hasT && (
                        <div>
                          <div className="mono" style={{ fontSize: 13, fontWeight: 800, color: positive ? C.accent : C.red }}>{positive ? "+" : "-"}${Math.abs(Math.round(c.pnl))}</div>
                          <div style={{ fontSize: 9.5, color: C.textMuted }}>{c.count} trade{c.count !== 1 ? "s" : ""}</div>
                        </div>
                      )}
                    </>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </Card>

      <div style={{ textAlign: "center", marginTop: 24, fontSize: 12, color: C.textDim }}>Shared via DR. JOURNAL Trading Journal</div>
    </div>
  );
}

// ─── PUBLIC PROFILE VIEW ──────────────────────────────────────────────────────
// Renders as a full page when reached via #profile=handle (onClose omitted),
// or as an in-app modal when opened from a search result (onClose provided).
// Only ever shows what buildPublicProfilePayload put in the snapshot — no
// notes, mood, or screenshots, regardless of what the profile owner logs.
function PublicProfileView({ handle, onClose }) {
  const [profile, setProfile] = useState(undefined); // undefined = loading, null = not found/private
  useEffect(() => { fetchPublicProfile(handle).then(setProfile); }, [handle]);

  const body = () => {
    if (profile === undefined) return <SpadeLoader label="Loading profile…" />;
    if (!profile) return (
      <div style={{ textAlign: "center", padding: 60 }}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>@{handle} isn't public</div>
        <div style={{ fontSize: 13, color: C.textDim }}>This profile doesn't exist, or its owner has kept it private.</div>
      </div>
    );
    const { name, avatarUrl, netPnl, winRate, profitFactor, totalTrades, streak, recentTrades } = profile;
    return (
      <>
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          {avatarUrl ? (
            <img src={avatarUrl} alt="" style={{ width: 72, height: 72, borderRadius: "50%", objectFit: "cover", margin: "0 auto 12px" }} />
          ) : (
            <div style={{ width: 72, height: 72, borderRadius: "50%", background: C.accentDim, color: C.accent, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 28, fontWeight: 800, margin: "0 auto 12px" }}>{name.charAt(0).toUpperCase()}</div>
          )}
          <div style={{ fontSize: 19, fontWeight: 800 }}>{name}</div>
          <div style={{ fontSize: 13, color: C.accent, fontWeight: 600 }}>@{handle}</div>
        </div>

        <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 10, marginBottom: 20 }}>
          <StatCard label="Net P&L" value={fmt$(netPnl)} color={netPnl >= 0 ? C.accent : C.red} />
          <StatCard label="Win Rate" value={`${winRate.toFixed(1)}%`} />
          <StatCard label="Profit Factor" value={profitFactor >= 99 ? "∞" : profitFactor.toFixed(2)} />
          <StatCard label="Total Trades" value={totalTrades} />
          <StatCard label="Win Streak" value={streak} color={streak >= 3 ? C.accent : C.text} />
        </div>

        {recentTrades.length > 0 && (
          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ padding: "14px 18px", borderBottom: `1px solid ${C.border}`, fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Recent Trades</div>
            {recentTrades.map((t, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 18px", borderTop: i ? `1px solid ${C.border}20` : "none" }}>
                <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
                <div style={{ flex: 1, fontSize: 13, fontWeight: 700 }}>{t.symbol}</div>
                <div style={{ fontSize: 11, color: C.textDim }}>{fmtDate(t.date)}</div>
                <Badge color={outcomeColor(t.outcome, t.pnl)}>{t.outcome}</Badge>
                <div className="mono" style={{ fontWeight: 700, fontSize: 13, color: outcomeColor(t.outcome, t.pnl), minWidth: 74, textAlign: "right" }}>{fmt$(t.pnl)}</div>
              </div>
            ))}
          </Card>
        )}
        <div style={{ textAlign: "center", marginTop: 20, fontSize: 11.5, color: C.textDim }}>Notes and screenshots stay private — only trade results are shown on public profiles.</div>
      </>
    );
  };

  if (onClose) {
    return (
      <ShareStepChrome icon={<NavIcon name="mynotes" size={18} />} title={`@${handle}`} onClose={onClose} maxWidth={480}>
        {body()}
      </ShareStepChrome>
    );
  }
  return (
    <div style={{ minHeight: "100vh", background: C.bg, padding: 28, maxWidth: 640, margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: 24 }}>
        <img src={C.logoUrl} alt="" style={{ width: 40, height: 40, borderRadius: 11, marginBottom: 8, objectFit: "cover" }} />
        <div style={{ fontSize: 11, color: C.textMuted, letterSpacing: 3, textTransform: "uppercase" }}>DR. JOURNAL Public Profile</div>
      </div>
      {body()}
    </div>
  );
}

// ─── DASHBOARD CALENDAR SECTION ──────────────────────────────────────────────
function DashboardCalendarSection({ state, dispatch, onSelectTrade, setPage }) {
  const { trades, activeAccount } = state;
  const [current, setCurrent] = useState(new Date());
  const [popup, setPopup] = useState(null);
  const [hoverTradeId, setHoverTradeId] = useState(null);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    const onKey = e => { if (e.key === "Escape") setPopup(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const year = current.getFullYear(), month = current.getMonth();
  const first = new Date(year, month, 1), daysInMonth = new Date(year, month + 1, 0).getDate();

  const leading = first.getDay();
  const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;
  const prevMonthDays = new Date(year, month, 0).getDate();
  const cells = [];
  for (let i = 0; i < leading; i++) cells.push({ d: prevMonthDays - leading + 1 + i, inMonth: false, dateObj: new Date(year, month - 1, prevMonthDays - leading + 1 + i) });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ d, inMonth: true, dateObj: new Date(year, month, d) });
  let nextD = 1;
  while (cells.length < totalCells) { cells.push({ d: nextD, inMonth: false, dateObj: new Date(year, month + 1, nextD) }); nextD++; }

  const accTrades = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const toKey = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  const tradesForDate = dt => accTrades.filter(t => t.date.startsWith(toKey(dt)));
  const getDayNote = dt => state.journalNotes?.[toKey(dt)]?.calendarNote || "";
  const getWeekNote = row => state.weeklyNotes?.[`weekOf:${toKey(row[0].dateObj)}`] || "";
  const monthTrades = accTrades.filter(t => { const dd = new Date(t.date); return dd.getMonth() === month && dd.getFullYear() === year; });
  const mStats = calcStats(monthTrades);
  const tradingDays = new Set(monthTrades.map(t => t.date.slice(0, 10))).size;

  const weekRows = [];
  for (let i = 0; i < cells.length; i += 7) weekRows.push(cells.slice(i, i + 7));

  const weekStats = (row) => {
    const wTrades = row.filter(c => c.inMonth).flatMap(c => tradesForDate(c.dateObj));
    const s = calcStats(wTrades);
    const activeDays = new Set(wTrades.map(t => t.date.slice(0, 10))).size;
    return { ...s, days: activeDays, count: wTrades.length };
  };

  const CELL_H = 110;

  return (
    <Card style={{ padding: "20px 20px 18px", position: "relative", overflow: popup ? "hidden" : "visible" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <button onClick={() => setCurrent(new Date(year, month - 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer", fontSize: 16 }}>‹</button>
        <h2 style={{ fontSize: 17, fontWeight: 800, letterSpacing: -0.5, margin: 0 }}>{current.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</h2>
        <button onClick={() => setCurrent(new Date(year, month + 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer", fontSize: 16 }}>›</button>
        <button onClick={() => setCurrent(new Date())} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.textMuted, padding: "4px 12px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Today</button>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: C.textMuted }}>Monthly stats:</span>
        <span className="mono" style={{ color: mStats.netPnl >= 0 ? C.accent : C.red, fontWeight: 800, fontSize: 15 }}>{mStats.netPnl >= 0 ? "+" : ""}{fmt$(mStats.netPnl).replace("+","").replace("-","")}</span>
        <Badge color={C.blue}>{tradingDays} days · {monthTrades.length} trades</Badge>
        <Btn small variant="tealOutline" onClick={() => setShareOpen(true)}><LinkIcon size={13} /> Share</Btn>
      </div>

      {shareOpen && <MonthShareModal state={state} current={current} onClose={() => setShareOpen(false)} />}

      {/* Calendar grid + week sidebar */}
      <div className="calendar-scroll" style={{ overflowX: "auto" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 158px", gap: 10, minWidth: 680 }}>
          {/* Main grid */}
          <div>
            {/* Day headers */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, marginBottom: 6 }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => (
                <div key={d} style={{ textAlign: "center", fontSize: 12, color: C.text, fontWeight: 700, padding: "9px 0", background: C.surfaceHigh, borderRadius: 10 }}>{d}</div>
              ))}
            </div>
            {/* Weeks */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {weekRows.map((row, ri) => (
                <div key={ri} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
                  {row.map((c, ci) => {
                    const dt = tradesForDate(c.dateObj);
                    const pnl = dt.reduce((s, t) => s + (t.pnl - (parseFloat(t.fees) || 0)), 0);
                    const wins = dt.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && (t.pnl - (parseFloat(t.fees) || 0)) > 0)).length;
                    const decided = dt.filter(t => t.outcome !== "BE").length;
                    const winPct = decided ? Math.round((wins / decided) * 100) : null;
                    const isToday = c.dateObj.toDateString() === new Date().toDateString();
                    const hasTrades = dt.length > 0 && c.inMonth;
                    const hasNote = c.inMonth && !!getDayNote(c.dateObj);
                    return (
                      <div key={ci}
                        onClick={() => c.inMonth && setPopup({ kind: "day", dateObj: c.dateObj })}
                        onMouseEnter={e => c.inMonth && (e.currentTarget.style.transform = "scale(1.025)")}
                        onMouseLeave={e => (e.currentTarget.style.transform = "scale(1)")}
                        style={{
                          height: CELL_H, borderRadius: 12, padding: "10px 12px", cursor: c.inMonth ? "pointer" : "default",
                          position: "relative", overflow: "hidden", boxSizing: "border-box",
                          background: !hasTrades ? C.surfaceHigh : pnl >= 0 ? `${C.accent}1c` : `${C.red}1c`,
                          border: isToday ? `2px solid #8b5cf6` : hasTrades ? `1px solid ${pnl >= 0 ? C.accent + "70" : C.red + "70"}` : `1px solid ${C.border}`,
                          opacity: c.inMonth ? 1 : 0.28,
                          transition: "transform 0.12s",
                          display: "flex", flexDirection: "column",
                        }}>
                        {hasNote && <span title="Has a note" style={{ position: "absolute", top: 7, left: 8, fontSize: 10, color: C.purple, zIndex: 1 }}>📝</span>}
                        {hasTrades ? (
                          <>
                            <div style={{ position: "absolute", top: 8, right: 10, fontSize: 11, color: C.textDim, fontWeight: 600 }}>{c.d}</div>
                            <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 3 }}>
                              <div className="mono" style={{ fontSize: 15, fontWeight: 800, color: pnl >= 0 ? C.accent : C.red }}>
                                {pnl >= 0 ? "+" : "-"}${Math.abs(pnl).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                              </div>
                              <div style={{ fontSize: 11, color: C.textMuted }}>{dt.length} trade{dt.length !== 1 ? "s" : ""}</div>
                              {winPct !== null && <div style={{ fontSize: 11, fontWeight: 700, color: winPct >= 60 ? C.accent : C.red }}>{winPct}%</div>}
                            </div>
                          </>
                        ) : (
                          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                            <span style={{ fontSize: 17, fontWeight: 700, color: isToday ? "#8b5cf6" : C.textMuted }}>{c.d}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Week summary sidebar */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ height: 34 }} /> {/* spacer for day headers */}
            {weekRows.map((row, ri) => {
              const ws = weekStats(row);
              const hasAny = ws.count > 0;
              const hasNote = !!getWeekNote(row);
              const positive = ws.netPnl > 0, negative = ws.netPnl < 0;
              return (
                <div key={ri}
                  onClick={() => setPopup({ kind: "week", row, weekIndex: ri })}
                  style={{
                    minHeight: CELL_H, borderRadius: 12, padding: "12px 14px", cursor: "pointer", position: "relative",
                    background: !hasAny ? C.surfaceHigh : positive ? `${C.accent}14` : negative ? `${C.red}14` : C.surfaceHigh,
                    border: `1px solid ${!hasAny ? C.border : positive ? C.accent + "55" : negative ? C.red + "55" : C.border}`,
                    display: "flex", flexDirection: "column", justifyContent: "space-between", boxSizing: "border-box", overflow: "hidden",
                  }}>
                  {hasNote && <span title="Has a note" style={{ position: "absolute", top: 7, right: 8, fontSize: 10, color: C.purple }}>📝</span>}
                  <div style={{ overflow: "hidden" }}>
                    <div style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, marginBottom: 5 }}>Week {ri + 1}</div>
                    <div className="mono" style={{ fontSize: 17, fontWeight: 800, color: !hasAny ? C.textMuted : positive ? C.accent : negative ? C.red : C.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {hasAny ? (positive ? "+" : "-") + "$" + Math.abs(ws.netPnl).toLocaleString(undefined, { maximumFractionDigits: 0 }) : "$0"}
                    </div>
                  </div>
                  <div style={{ display: "inline-block", background: "#8b5cf61f", color: "#a78bfa", border: "1px solid #8b5cf63a", borderRadius: 7, padding: "4px 8px", fontSize: 10, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%", width: "fit-content", marginTop: 6, boxSizing: "border-box" }}>
                    {ws.days} day{ws.days !== 1 ? "s" : ""} · {ws.count} trade{ws.count !== 1 ? "s" : ""}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Side panel — anchored to this calendar card (not the page), so it only overlays the calendar section */}
      {popup && (() => {
        const isDay = popup.kind === "day";
        const dt = isDay
          ? tradesForDate(popup.dateObj)
          : popup.row.filter(c => c.inMonth).flatMap(c => tradesForDate(c.dateObj)).sort((a, b) => new Date(a.date) - new Date(b.date));
        const s = calcStats(dt);
        const wins = dt.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && t.pnl > 0)).length;
        const losses = dt.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && t.pnl < 0)).length;
        const panelTitle = isDay
          ? popup.dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })
          : `Week ${popup.weekIndex + 1} · ${popup.row[0].dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${popup.row[6].dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
        const pnlPositive = s.netPnl >= 0;
        return (
          <div className="fade-in" style={{
            position: "absolute", top: 0, right: 0, bottom: 0, width: 310, maxWidth: "90%", zIndex: 300,
            background: C.modalBg,
            borderLeft: `1px solid ${C.border}`,
            display: "flex", flexDirection: "column",
            boxShadow: "-12px 0 48px #000a",
            overflowY: "auto",
          }}>
            {/* Header */}
            <div style={{ padding: "22px 20px 14px", borderBottom: `1px solid ${C.border}`, flexShrink: 0, position: "sticky", top: 0, background: C.modalBg, zIndex: 1 }}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: C.text, lineHeight: 1.3 }}>{panelTitle}</div>
                  <div style={{ fontSize: 12, color: C.textMuted, marginTop: 3 }}>{dt.length} trade{dt.length !== 1 ? "s" : ""}</div>
                </div>
                <button onClick={() => setPopup(null)} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.textMuted, width: 30, height: 30, fontSize: 18, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>×</button>
              </div>
            </div>

            {/* P&L hero card */}
            <div style={{ padding: "16px 18px 12px", borderBottom: `1px solid ${C.border}`, flexShrink: 0 }}>
              <div style={{
                background: pnlPositive ? `${C.accent}18` : `${C.red}18`,
                border: `1px solid ${pnlPositive ? C.accent + "50" : C.red + "50"}`,
                borderRadius: 14, padding: "16px 18px",
              }}>
                <div style={{ fontSize: 10, color: pnlPositive ? C.accent : C.red, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 8 }}>
                  {isDay ? "Daily P&L" : "Weekly P&L"}
                </div>
                <div className="mono" style={{ fontSize: 30, fontWeight: 800, color: pnlPositive ? C.accent : C.red, letterSpacing: -1, marginBottom: 8 }}>
                  {pnlPositive ? "+" : "−"}${Math.abs(s.netPnl).toFixed(2)}
                </div>
                <div style={{ display: "flex", gap: 16, fontSize: 13 }}>
                  <span style={{ color: C.accent, fontWeight: 700 }}>{wins} win{wins !== 1 ? "s" : ""}</span>
                  <span style={{ color: C.red, fontWeight: 700 }}>{losses} loss{losses !== 1 ? "es" : ""}</span>
                </div>
              </div>
            </div>

            {/* Notes — jot down what happened this day/week so you can look back later */}
            <div style={{ padding: "16px 18px", borderBottom: `1px solid ${C.border}`, flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                <span style={{ fontSize: 13 }}>📝</span>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{isDay ? "Day Notes" : "Week Notes"}</span>
              </div>
              <JournalFieldTextarea
                value={isDay ? getDayNote(popup.dateObj) : getWeekNote(popup.row)}
                onSave={v => {
                  if (isDay) dispatch({ type: "SET_JOURNAL_FIELD", date: toKey(popup.dateObj), field: "calendarNote", value: v });
                  else dispatch({ type: "SET_WEEKLY_NOTE", key: `weekOf:${toKey(popup.row[0].dateObj)}`, note: v });
                }}
                placeholder={isDay ? "What happened today? Mistakes, wins, lessons…" : "What stood out this week? Patterns, lessons, plans for next week…"}
                rows={3}
              />
            </div>

            {/* Trades list */}
            <div style={{ flex: 1, padding: "14px 18px 10px" }}>
              <div style={{ fontSize: 10, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 12 }}>Trades</div>
              {dt.length === 0 && (
                <div style={{ textAlign: "center", padding: "40px 0", color: C.textDim, fontSize: 13 }}>No trades logged.</div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {dt.map(t => {
                  const col = outcomeColor(t.outcome, t.pnl);
                  const isHover = hoverTradeId === t.id;
                  return (
                    <div key={t.id}
                      onClick={() => { setPopup(null); onSelectTrade(t.id); }}
                      onMouseEnter={() => setHoverTradeId(t.id)}
                      onMouseLeave={() => setHoverTradeId(null)}
                      style={{ background: isHover ? C.surfaceHigh + "cc" : C.surfaceHigh, border: `1px solid ${isHover ? C.accent + "66" : C.border}`, borderRadius: 12, padding: "13px 14px", cursor: "pointer", transition: "border-color 0.15s, background 0.15s" }}>
                      {/* Symbol + direction + pnl */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <span style={{ fontWeight: 800, fontSize: 15 }}>{t.symbol}</span>
                        <span style={{ background: (t.direction === "Long" ? C.accent : C.red) + "22", color: t.direction === "Long" ? C.accent : C.red, border: `1px solid ${(t.direction === "Long" ? C.accent : C.red)}44`, borderRadius: 6, padding: "2px 8px", fontSize: 10, fontWeight: 700, letterSpacing: 0.5 }}>
                          {t.direction.toUpperCase()}
                        </span>
                        <div style={{ flex: 1 }} />
                        {isHover ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "3px 10px", fontWeight: 700, fontSize: 11.5 }}>👁 See details</span>
                        ) : (
                          <>
                            <span className="mono" style={{ fontWeight: 800, fontSize: 14, color: col }}>{fmt$(t.pnl)}</span>
                            <span style={{ fontSize: 12, color: col }}>✓</span>
                          </>
                        )}
                      </div>
                      {/* Setup + session badges */}
                      {(t.setup || t.session) && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: t.notes ? 9 : 0 }}>
                          {t.setup && <span style={{ background: C.accentDim, color: C.accent, border: `1px solid ${C.accent}33`, borderRadius: 6, padding: "2px 9px", fontSize: 11, fontWeight: 600 }}>{t.setup}</span>}
                          {t.session && <span style={{ background: C.blueDim, color: C.blue, border: `1px solid ${C.blue}33`, borderRadius: 6, padding: "2px 9px", fontSize: 11, fontWeight: 600 }}>{t.session}</span>}
                        </div>
                      )}
                      {/* Notes snippet */}
                      {t.notes && (
                        <div style={{ fontSize: 12, color: C.textMuted, lineHeight: 1.55, borderTop: `1px solid ${C.border}`, paddingTop: 8, marginTop: 4 }}>
                          {t.notes.length > 90 ? t.notes.slice(0, 90) + "…" : t.notes}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Footer */}
            <div style={{ padding: "12px 18px 20px", borderTop: `1px solid ${C.border}`, flexShrink: 0, position: "sticky", bottom: 0, background: C.modalBg }}>
              <button
                onClick={() => { setPopup(null); setPage && setPage("journal"); }}
                style={{ width: "100%", background: `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)`, border: "none", borderRadius: 10, color: "#000", fontWeight: 700, fontSize: 14, padding: "13px 0", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontFamily: "inherit", letterSpacing: 0.3 }}>
                <span style={{ fontSize: 15 }}>✓</span> View on Trades page
              </button>
            </div>
          </div>
        );
      })()}
    </Card>
  );
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
function Dashboard({ state, dispatch, setPage }) {
  const { trades, accounts, activeAccount } = state;
  const [calendarViewTradeId, setCalendarViewTradeId] = useState(null);
  const [filter, setFilter] = useState("all");
  const [customRange, setCustomRange] = useState({ from: "", to: "" });
  const [rangeOpen, setRangeOpen] = useState(false);
  const [hoverRecentId, setHoverRecentId] = useState(null);

  if (calendarViewTradeId) {
    const trade = trades.find(t => t.id === calendarViewTradeId);
    if (trade) return <TradeDetail trade={trade} state={state} dispatch={dispatch} onBack={() => setCalendarViewTradeId(null)} onSelectTrade={id => setCalendarViewTradeId(id)} setPage={setPage} />;
  }
  const now = new Date();
  const filtered = trades.filter(t => {
    const accOk = activeAccount === "all" || t.account === activeAccount;
    if (!accOk) return false;
    if (filter === "7d") return (now - new Date(t.date)) / 86400000 <= 7;
    if (filter === "30d") return (now - new Date(t.date)) / 86400000 <= 30;
    if (filter === "90d") return (now - new Date(t.date)) / 86400000 <= 90;
    if (filter === "custom" && customRange.from && customRange.to) {
      const d = t.date.slice(0, 10);
      return d >= customRange.from && d <= customRange.to;
    }
    return true;
  });
  const stats = calcStats(filtered);
  const sorted = [...trades].sort((a, b) => new Date(b.date) - new Date(a.date));
  let streak = 0; for (const t of sorted) { if (t.outcome === "Win" || t.pnl > 0) streak++; else break; }
  const accName = activeAccount === "all" ? "All Accounts" : accounts.find(a => a.id === activeAccount)?.name;
  const accountTrades = trades.filter(t => activeAccount === "all" || t.account === activeAccount);

  // ── extra derived metrics for the redesigned dashboard ──
  const avgTrade = filtered.length ? stats.netPnl / filtered.length : 0;
  const dayPnlMap = {};
  filtered.forEach(t => { const k = t.date.slice(0, 10); dayPnlMap[k] = (dayPnlMap[k] || 0) + (t.pnl - (parseFloat(t.fees) || 0)); });
  const tradingDayCount = Object.keys(dayPnlMap).length;
  const winningDayCount = Object.values(dayPnlMap).filter(v => v > 0).length;
  const dayWinPct = tradingDayCount ? (winningDayCount / tradingDayCount) * 100 : 0;
  const avgWLRatio = stats.avgLoss ? stats.avgWin / stats.avgLoss : stats.avgWin > 0 ? 99 : 0;

  const lowNormalRisk = filtered.filter(t => t.risk !== "High Risk").length;
  const riskScore = filtered.length ? (lowNormalRisk / filtered.length) * 100 : 0;
  const plannedExits = filtered.filter(t => t.exitBehavior === "Planned").length;
  const exitsWithData = filtered.filter(t => t.exitBehavior).length;
  const disciplineScore = exitsWithData ? (plannedExits / exitsWithData) * 100 : 0;
  const detached = filtered.filter(t => t.postTradeState === "Detached").length;
  const stateWithData = filtered.filter(t => t.postTradeState).length;
  const resilienceScore = stateWithData ? (detached / stateWithData) * 100 : 0;
  const pfScore = Math.min(100, (stats.profitFactor >= 99 ? 100 : stats.profitFactor) * 20);
  const masteryAxes = [
    { label: "Win Rate", value: stats.winRate },
    { label: "Profit Factor", value: pfScore },
    { label: "Risk", value: riskScore },
    { label: "Discipline", value: disciplineScore },
    { label: "Resilience", value: resilienceScore },
  ];
  const masteryScore = Math.round(masteryAxes.reduce((a, x) => a + x.value, 0) / masteryAxes.length);

  // Daily net P&L bars, last 14 trading days in range
  const dailyBars = Object.entries(dayPnlMap)
    .map(([k, v]) => ({ key: k, label: new Date(k).toLocaleDateString("en-US", { month: "short", day: "numeric" }), value: v }))
    .sort((a, b) => a.key.localeCompare(b.key)).slice(-14);

  // ── Behavioral glow-card metrics (mirrors Edge Score page logic, scoped to this range) ──
  const edgeScored = filtered.map(t => edgeScoreForTrade(t)).filter(v => v != null);
  const avgEdge = edgeScored.length ? edgeScored.reduce((a, b) => a + b, 0) / edgeScored.length : 0;
  const edgeZoneInfo = edgeZone(avgEdge);

  const moodChrono = [...filtered].filter(t => t.mood).sort((a, b) => new Date(a.date) - new Date(b.date));
  let moodShifts = 0;
  for (let i = 1; i < moodChrono.length; i++) if (moodChrono[i].mood !== moodChrono[i - 1].mood) moodShifts++;
  const moodShiftRate = moodChrono.length > 1 ? (moodShifts / (moodChrono.length - 1)) * 100 : 0;
  const stabilityScore = Math.round(100 - moodShiftRate);
  const stabilityTier = stabilityScore >= 80 ? { label: "Elite Stability", color: C.accent }
    : stabilityScore >= 60 ? { label: "Stable", color: C.accent }
    : stabilityScore >= 35 ? { label: "Developing Stability", color: C.yellow }
    : { label: "Reactive", color: C.red };

  const exitLogged = filtered.filter(t => t.exitBehavior);
  const plannedExitPct = exitLogged.length ? (exitLogged.filter(t => t.exitBehavior === "Planned").length / exitLogged.length) * 100 : 0;
  const lateLossPct = exitLogged.length ? (exitLogged.filter(t => t.exitBehavior === "Late" && t.pnl < 0).length / exitLogged.length) * 100 : 0;

  const moodMode = modeOf(filtered.filter(t => t.mood).map(t => t.mood));
  const moodLoggedCount = filtered.filter(t => t.mood).length;
  const moodModePct = moodMode && moodLoggedCount ? (moodMode.count / moodLoggedCount) * 100 : 0;

  return (
    <div className="fade-in" style={{ padding: 28, overflowY: "auto", height: "100%", display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 14 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 28, color: C.accent, lineHeight: 1 }}>✓</span>
            <h1 style={{ fontSize: 32, fontWeight: 800, letterSpacing: -1, color: C.accent }}>Dashboard</h1>
          </div>
          <div style={{ fontSize: 15, color: C.textMuted, marginTop: 4 }}>Your trading performance at a glance</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5 }}>
          {[["7d", "7D"], ["30d", "30D"], ["90d", "90D"], ["all", "All"]].map(([v, l]) => {
            const active = filter === v;
            return (
              <button key={v} onClick={() => { setFilter(v); setRangeOpen(false); }} style={{
                padding: "9px 18px", borderRadius: 999, fontSize: 13, fontWeight: 700, cursor: "pointer",
                border: "none",
                background: active ? C.accent : "transparent",
                color: active ? "#000" : C.textMuted,
              }}>{l}</button>
            );
          })}
          <div style={{ position: "relative" }}>
            <button onClick={() => setRangeOpen(o => !o)} style={{
              display: "flex", alignItems: "center", gap: 8, padding: "9px 18px", borderRadius: 999, fontSize: 13, fontWeight: 700, cursor: "pointer", border: "none",
              background: filter === "custom" ? C.accent : "transparent",
              color: filter === "custom" ? "#000" : C.textMuted, whiteSpace: "nowrap",
            }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="3" /><path d="M3 10h18" /><path d="M8 2v4" /><path d="M16 2v4" /></svg>
              {filter === "custom" && customRange.from && customRange.to ? `${customRange.from} – ${customRange.to}` : "Date range"}
            </button>
            {rangeOpen && (
              <>
                <div onClick={() => setRangeOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 39 }} />
                <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 8px)", right: 0, zIndex: 40, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 16, boxShadow: "0 12px 30px #000a", minWidth: 260 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <Inp label="From" type="date" value={customRange.from} onChange={v => setCustomRange(r => ({ ...r, from: v }))} />
                    <Inp label="To" type="date" value={customRange.to} onChange={v => setCustomRange(r => ({ ...r, to: v }))} />
                    <Btn small onClick={() => { if (customRange.from && customRange.to) { setFilter("custom"); setRangeOpen(false); } }} style={{ justifyContent: "center", marginTop: 4 }}>Apply</Btn>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
        <Btn variant="tealOutline" onClick={() => openAddTrade(state, dispatch)} style={{ padding: "11px 24px", fontSize: 14 }}>+ Add Trade</Btn>
      </div>
      {/* Account filter chips */}
      {activeAccount === "all" && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {accounts.map(a => {
            const aStats = calcStats(trades.filter(t => t.account === a.id));
            return (
              <div key={a.id} onClick={() => dispatch({ type: "SET_ACTIVE_ACCOUNT", id: a.id })} style={{ background: a.color + "15", border: `1px solid ${a.color}44`, borderRadius: 10, padding: "8px 14px", cursor: "pointer", display: "flex", gap: 12, alignItems: "center" }}>
                <div style={{ width: 7, height: 7, borderRadius: "50%", background: a.color }} />
                <span style={{ fontSize: 13, fontWeight: 600, color: a.color }}>{a.name}</span>
                <span className="mono" style={{ fontSize: 13, color: aStats.netPnl >= 0 ? C.accent : C.red, fontWeight: 700 }}>{fmt$(aStats.netPnl)}</span>
                <Badge color={C.textMuted}>{a.type}</Badge>
              </div>
            );
          })}
        </div>
      )}

      {/* Hero row — big featured Net P&L card + Win/Loss breakdown, asymmetric 1.6:1 split */}
      <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 16, alignItems: "stretch" }}>
        <Card style={{ background: `linear-gradient(135deg, ${(stats.netPnl >= 0 ? C.accent : C.red)}12, transparent 65%)`, border: `1px solid ${(stats.netPnl >= 0 ? C.accent : C.red)}40`, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between" }}>
            <div style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5 }}>Net P&amp;L · {filtered.length} trades</div>
            <Badge color={streak >= 3 ? C.accent : C.textMuted}>{streak > 0 ? `🔥 ${streak} win streak` : "No active streak"}</Badge>
          </div>
          <div className="mono" style={{ fontSize: 54, fontWeight: 800, color: stats.netPnl >= 0 ? C.accent : C.red, letterSpacing: -2, margin: "10px 0" }}>{fmt$(stats.netPnl)}</div>
          <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
            <div><div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Win Rate</div><div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 3 }}>{stats.winRate.toFixed(1)}%</div></div>
            <div><div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Profit Factor</div><div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 3 }}>{stats.profitFactor >= 99 ? "∞" : stats.profitFactor.toFixed(2)}</div></div>
            <div><div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Expectancy</div><div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 3 }}>{fmt$(stats.expectancy)}</div></div>
            <div><div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Avg Trade</div><div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 3, color: avgTrade >= 0 ? C.accent : C.red }}>{fmt$(avgTrade)}</div></div>
          </div>
        </Card>
        <Card>
          <SectionLabel>Win / Loss</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ width: 72, minWidth: 72, flexShrink: 0 }}><DonutChart segments={[{ label: "Wins", value: stats.wins, color: C.accent }, { label: "Losses", value: stats.losses, color: C.red }]} size={72} thickness={12} showLegend={false} /></div>
            <div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 800 }}><span style={{ color: C.accent }}>{stats.wins}</span> <span style={{ color: C.textDim, fontWeight: 600, fontSize: 11 }}>Wins</span></div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 800 }}><span style={{ color: C.red }}>{stats.losses}</span> <span style={{ color: C.textDim, fontWeight: 600, fontSize: 11 }}>Losses</span></div>
              <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: C.textMuted }}>{stats.be} BE</div>
            </div>
          </div>
          <div style={{ marginTop: 16, height: 6, borderRadius: 3, overflow: "hidden", display: "flex", background: C.border }}>
            <div style={{ width: `${Math.min(100, (stats.avgWin / (stats.avgWin + stats.avgLoss || 1)) * 100)}%`, background: C.accent }} />
            <div style={{ flex: 1, background: C.red }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.textDim, marginTop: 6 }}><span>Avg win {fmt$(stats.avgWin)}</span><span>Avg loss {fmt$(-stats.avgLoss)}</span></div>
        </Card>
      </div>

      {/* Ticker strip — compact horizontally-scrolling secondary metrics instead of a stacked grid row */}
      <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 2 }}>
        {[
          { label: "Total Trades", value: filtered.length },
          { label: "Day Win %", value: `${dayWinPct.toFixed(1)}%` },
          { label: "Avg Winner", value: fmt$(stats.avgWin), color: C.accent },
          { label: "Avg Loser", value: fmt$(stats.avgLoss), color: C.red },
          { label: "Total Pips", value: `${stats.totalPips >= 0 ? "+" : ""}${stats.totalPips.toFixed(1)}`, color: stats.totalPips >= 0 ? C.accent : C.red },
          { label: "Avg W/L Ratio", value: avgWLRatio >= 99 ? "∞" : avgWLRatio.toFixed(2) },
        ].map((s, i) => (
          <div key={i} style={{ flexShrink: 0, minWidth: 148, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, padding: "12px 16px" }}>
            <div style={{ fontSize: 10.5, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>{s.label}</div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 4, color: s.color || C.text }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Behavioral insights */}
      <div>
        <SectionLabel>Behavioral Insights</SectionLabel>
        <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
          <GlowStatCard icon="badge" glow={edgeZoneInfo.color} title="Behavioral Edge™" value={`${avgEdge.toFixed(2)} / 10`} subtitle={edgeZoneInfo.label} />
          <GlowStatCard icon="pulse" glow={stabilityTier.color} title="Emotional Stability" value={`${stabilityScore}%`} subtitle={`${stabilityTier.label} · Shift Rate: ${moodShiftRate.toFixed(0)}%`} />
          <GlowStatCard icon="target" glow={plannedExitPct >= 60 ? C.accent : C.yellow} title="Exit Discipline" value={`${plannedExitPct.toFixed(0)}%`} subtitle={`Late-Loss Rate: ${lateLossPct.toFixed(0)}%`} />
          <GlowStatCard icon="brain" glow={moodMode ? moodColor(moodMode.value) : C.accent} title="Dominant Emotion" value={moodMode ? moodMode.value : "—"} subtitle={moodMode ? `Used in ${moodMode.count} trades (${moodModePct.toFixed(0)}%)` : "No moods logged yet"} />
        </div>
      </div>

      {/* Charts (2/3) + Mastery score sidebar (1/3) — split layout instead of a uniform 3-up row */}
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 16, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <SectionLabel>Equity Curve</SectionLabel>
            <EquityCurveChart trades={accountTrades} height={230} />
          </Card>
          <Card>
            <SectionLabel>Net Daily P&amp;L</SectionLabel>
            <GridBarChart data={dailyBars} height={200} />
          </Card>
        </div>
        <Card style={{ textAlign: "center" }}>
          <SectionLabel>Trading Mastery Score</SectionLabel>
          <RadarChart axes={masteryAxes} size={210} />
          <div style={{ marginTop: -4 }}>
            <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase" }}>Your Score</div>
            <div className="mono" style={{ fontSize: 30, fontWeight: 800, color: masteryScore >= 70 ? C.accent : masteryScore >= 45 ? C.yellow : C.red }}>{masteryScore}</div>
          </div>
        </Card>
      </div>

      {/* Calendar Section */}
      <div>
        <SectionLabel>Calendar</SectionLabel>
        <DashboardCalendarSection state={state} dispatch={dispatch} onSelectTrade={setCalendarViewTradeId} setPage={setPage} />
      </div>

      <Card style={{ padding: 0 }}>
        <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.border}`, fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Recent Trades</div>
        {filtered.slice(0, 10).map(t => (
          <div key={t.id} onClick={() => setCalendarViewTradeId(t.id)}
            onMouseEnter={() => setHoverRecentId(t.id)}
            onMouseLeave={() => setHoverRecentId(null)}
            style={{ display: "flex", alignItems: "center", padding: "11px 20px", borderTop: hoverRecentId === t.id ? `1px solid ${C.accent}` : "1px solid transparent", borderBottom: hoverRecentId === t.id ? `1px solid ${C.accent}` : `1px solid ${C.border}20`, gap: 14, cursor: "pointer", transition: "background 0.12s, border-color 0.12s", background: hoverRecentId === t.id ? C.surfaceHigh : "transparent" }}>
            <div style={{ width: 3, height: 36, background: outcomeColor(t.outcome, t.pnl), borderRadius: 2 }} />
            <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
            <div style={{ flex: 1 }}><span style={{ fontWeight: 700, fontSize: 15 }}>{t.symbol}</span><span style={{ marginLeft: 8, fontSize: 12, color: C.textMuted }}>{t.setup} · {t.session}</span></div>
            {hoverRecentId === t.id ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
            ) : (
              <>
                {t.pips !== undefined && t.pips !== 0 && <span style={{ fontSize: 12, color: t.pips > 0 ? C.accent : C.red }}>{t.pips > 0 ? "+" : ""}{t.pips} pips</span>}
                <Badge color={outcomeColor(t.outcome, t.pnl)}>{t.outcome}</Badge>
                <div className="mono" style={{ fontWeight: 700, fontSize: 16, color: outcomeColor(t.outcome, t.pnl), minWidth: 90, textAlign: "right" }}>{fmtPnlMode(t)}</div>
              </>
            )}
          </div>
        ))}
        {filtered.length === 0 && <div style={{ padding: 32, textAlign: "center", color: C.textDim }}>No trades yet. Click "+ Add Trade" to get started.</div>}
      </Card>
    </div>
  );
}

// ─── JOURNAL ──────────────────────────────────────────────────────────────────
// ─── deterministic badge color for arbitrary string values ──────────────────
function hashColor(str, palette = [C.blue, "#2dd4bf", C.yellow, "#9b6bff", "#ff8844", C.red, C.accent]) {
  if (!str) return C.textMuted;
  let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}
const moodColor = (m) => m === "Focus" || m === "Focused" || m === "Confident" || m === "Patient" ? C.accent : m === "Fear" ? C.yellow : m === "Anxious" || m === "Anger" ? C.red : m === "Greedy" || m === "Greed" || m === "Impulsive" ? C.accent2 : hashColor(m);

// Hover-card copy for the default emotion set. Custom emotions added in
// Settings fall back to a generic blurb below.
const EMOTION_META = {
  Focus: { description: "Calm, present, and process-driven execution.", examples: ["Following your plan", "Waiting for A+ setups", "Clear, unhurried decisions", "Present-moment awareness"] },
  Fear: { description: "Hesitation or anxiety that clouds execution.", examples: ["Cutting winners early", "Hesitating on entries", "Second-guessing your plan", "Freezing during volatility"] },
  Greed: { description: "Outcome-driven urgency and overextension.", examples: ["Chasing price", "Overholding winners", "Ignoring signals", "Emotional excitement"] },
  Anger: { description: "Reactive and impulsive trading state.", examples: ["Forced trades", "Escalating size after loss", "Emotional revenge behavior", "Frustration-based entries"] },
};
const emotionMeta = (m) => EMOTION_META[m] || { description: "Custom emotion — logged per-trade for your own reference.", examples: [] };

// ─── Post-Trade Emotion — how the trader felt AFTER the trade closed, as ──
// opposed to `mood` (the pre-trade / primary emotion above). Fixed list
// (not user-customizable like `emotions`) since it's meant to stay simple
// and comparable across trades.
const POST_EMOTIONS = ["Happy", "Satisfied", "Neutral", "Dissatisfied", "Sad", "Frustrated"];
const postEmotionColor = (m) => m === "Happy" || m === "Satisfied" ? C.accent : m === "Neutral" ? C.textMuted : m === "Dissatisfied" ? C.yellow : m === "Sad" || m === "Frustrated" ? C.red : hashColor(m);
const exitBehaviorColor = (eb, outcome) => eb === "Planned" ? C.accent : eb === "Late" ? C.red : eb === "Early" ? C.yellow : C.textMuted;
const postTradeStateColor = (s) => s === "Detached" ? C.accent : s === "Attached" ? C.red : s === "Neutral" ? C.yellow : C.textMuted;
const POSITIVE_MOODS = ["Focus", "Focused", "Confident", "Patient"];
const NEGATIVE_MOODS = ["Fear", "Anger", "Greed", "Anxious", "Greedy", "Impulsive"];

function Journal({ state, dispatch, setPage }) {
  const { trades, activeAccount, strategies } = state;
  const [search, setSearch] = useState(""), [filterDir, setFilterDir] = useState("All"), [filterOutcome, setFilterOutcome] = useState("All"), [selected, setSelected] = useState(null);
  const [sortField, setSortField] = useState("date"), [sortDir, setSortDir] = useState("desc"), [hoverId, setHoverId] = useState(null);
  const [deleteConfirmTrade, setDeleteConfirmTrade] = useState(null);
  const visible = trades.filter(t => {
    const accOk = activeAccount === "all" || t.account === activeAccount;
    const q = search.toLowerCase();
    const matchQ = !q || t.symbol.toLowerCase().includes(q) || t.setup?.toLowerCase().includes(q) || t.notes?.toLowerCase().includes(q);
    return accOk && matchQ && (filterDir === "All" || t.direction === filterDir) && (filterOutcome === "All" || t.outcome === filterOutcome || (filterOutcome === "Win" && t.pnl > 0 && !t.outcome) || (filterOutcome === "Loss" && t.pnl < 0 && !t.outcome));
  });
  const sorted = [...visible].sort((a, b) => {
    let av, bv;
    if (sortField === "date") { av = new Date(a.date); bv = new Date(b.date); }
    else if (sortField === "pnl") { av = a.pnl; bv = b.pnl; }
    else if (sortField === "pips") { av = a.pips || 0; bv = b.pips || 0; }
    else { av = (a[sortField] || "").toString().toLowerCase(); bv = (b[sortField] || "").toString().toLowerCase(); }
    if (av < bv) return sortDir === "asc" ? -1 : 1;
    if (av > bv) return sortDir === "asc" ? 1 : -1;
    return 0;
  });
  const toggleSort = (field) => { if (sortField === field) setSortDir(d => d === "asc" ? "desc" : "asc"); else { setSortField(field); setSortDir("desc"); } };
  const sortArrow = (field) => sortField === field ? (sortDir === "asc" ? " ↑" : " ↓") : " ⇅";

  if (selected) { const trade = trades.find(t => t.id === selected); return trade ? <TradeDetail trade={trade} state={state} dispatch={dispatch} onBack={() => setSelected(null)} onSelectTrade={id => setSelected(id)} setPage={setPage} /> : null; }

  const th = (label, field) => (
    <th onClick={field ? () => toggleSort(field) : undefined} style={{ position: "sticky", top: 0, background: C.surface, padding: "12px 14px", textAlign: "left", fontSize: 12, fontWeight: 700, color: field && sortField === field ? C.accent : C.textMuted, cursor: field ? "pointer" : "default", whiteSpace: "nowrap", userSelect: "none", borderBottom: `1px solid ${C.border}` }}>
      {label}{field && <span style={{ fontSize: 10, opacity: 0.7 }}>{sortArrow(field)}</span>}
    </th>
  );
  const td = (children, extra = {}) => <td style={{ padding: "11px 14px", fontSize: 13, whiteSpace: "nowrap", ...extra }}>{children}</td>;

  const visStats = calcStats(visible);

  return (
    <div className="fade-in" style={{ height: "100%", overflow: "hidden", padding: 28, display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 14, flexShrink: 0 }}>
        <div>
          <h1 style={{ fontSize: 28, fontWeight: 800, letterSpacing: -1, color: C.accent, margin: 0 }}>Trades</h1>
          <div style={{ fontSize: 13, color: C.textMuted, marginTop: 4 }}>{visible.length} trades · <span style={{ color: visStats.netPnl >= 0 ? C.accent : C.red, fontWeight: 700 }}>{visStats.netPnl >= 0 ? "+" : ""}${visStats.netPnl.toFixed(2)}</span> · {visStats.totalPips >= 0 ? "+" : ""}{visStats.totalPips.toFixed(1)} pips</div>
        </div>
        <Btn small variant="gradient2" onClick={() => isPlus(state) ? (setPage && setPage("import")) : dispatch({ type: "OPEN_MODAL", modal: "upgrade" })}>Import Trades {!isPlus(state) && <PlusBadge small />}</Btn>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", flexShrink: 0, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
        <div style={{ position: "relative" }}>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…" style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 999, color: C.text, padding: "8px 14px 8px 34px", fontSize: 13, outline: "none", width: 200 }} />
          <span style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", color: C.textDim }}>⌕</span>
        </div>
        <div style={{ width: 1, alignSelf: "stretch", background: C.border }} />
        {["All", "Long", "Short"].map(d => <Btn key={d} small variant={filterDir === d ? "success" : "ghost"} onClick={() => setFilterDir(d)}>{d}</Btn>)}
        <div style={{ width: 1, alignSelf: "stretch", background: C.border }} />
        {["All", "Win", "Loss", "BE"].map(o => <Btn key={o} small variant={filterOutcome === o ? (o === "Win" ? "success" : o === "Loss" ? "danger" : o === "BE" ? "warn" : "ghost") : "ghost"} onClick={() => setFilterOutcome(o)}>{o === "BE" ? "Breakeven" : o}</Btn>)}
      </div>
      {visible.length === 0 && <div style={{ textAlign: "center", padding: 60, color: C.textDim }}>No trades found.</div>}
      {visible.length > 0 && (
        <Card style={{ padding: 0, overflow: "hidden", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ overflow: "auto", flex: 1, minHeight: 0 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {th("Date", "date")}
                  {th("Symbol", "symbol")}
                  {th("Direction", "direction")}
                  {th("Setup", "setup")}
                  {th("Time Frame")}
                  {th("Session")}
                  {th("Risk")}
                  {th("Pre-Emotion")}
                  {th("Post-Emotion")}
                  {th("Target RR")}
                  {th("Exit Behavior")}
                  {th("P&L", "pnl")}
                  {th("Pips", "pips")}
                  {th("Screenshot")}
                  {th("Notes")}
                  {th("Actions")}
                </tr>
              </thead>
              <tbody>
                {sorted.map((t, i) => {
                  const strat = strategies.find(s => s.name === t.setup);
                  const exitLabel = t.exitBehavior ? `${t.exitBehavior}${t.exitBehavior === "Late" && (t.outcome === "Loss" || t.pnl < 0) ? " (Loss)" : ""}` : "—";
                  return (
                    <tr key={t.id} onClick={() => setSelected(t.id)} onMouseEnter={() => setHoverId(t.id)} onMouseLeave={() => setHoverId(null)}
                      style={{ cursor: "pointer", background: hoverId === t.id ? C.surfaceHigh : i % 2 ? C.bg + "60" : "transparent", borderTop: hoverId === t.id ? `1px solid ${C.accent}` : "1px solid transparent", borderBottom: hoverId === t.id ? `1px solid ${C.accent}` : `1px solid ${C.border}30`, transition: "background 0.12s, border-color 0.12s" }}>
                      {td(hoverId === t.id
                        ? <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
                        : fmtDate(t.date))}
                      {td(<b>{t.symbol}</b>)}
                      {td(<Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction === "Long" ? "✓ LONG" : "✓ SHORT"}</Badge>)}
                      {td(t.setup ? <Badge color={strat?.color || hashColor(t.setup)}>{t.setup}</Badge> : "—")}
                      {td(t.timeframe ? <Badge color={timeframeColor(t.timeframe)}>{t.timeframe}</Badge> : "—")}
                      {td(t.session ? <Badge color={hashColor(t.session)}>{t.session}</Badge> : "—")}
                      {td(t.risk ? <Badge color={riskColor(t.risk)}>{t.risk}</Badge> : "—")}
                      {td(t.mood ? <Badge color={moodColor(t.mood)}>{t.mood}</Badge> : "—")}
                      {td(t.postEmotion ? <Badge color={postEmotionColor(t.postEmotion)}>{t.postEmotion}</Badge> : "—")}
                      {td(t.targetRR ? <Badge color={rrColor(t.targetRR)}>{t.targetRR}</Badge> : "—")}
                      {td(t.exitBehavior ? <Badge color={exitBehaviorColor(t.exitBehavior)}>{exitLabel}</Badge> : "—")}
                      {td(<span className="mono" style={{ fontWeight: 700, color: outcomeColor(t.outcome, t.pnl) }}>{fmtPnlMode(t)}</span>)}
                      {td(t.pips !== undefined && t.pips !== 0 ? <span className="mono" style={{ fontWeight: 700, color: t.pips > 0 ? C.accent : C.red }}>{t.pips > 0 ? "+" : ""}{t.pips}</span> : <span style={{ color: C.textDim }}>—</span>)}
                      {td(t.screenshots?.length > 0 ? <span style={{ color: C.blue }}>📷 {t.screenshots.length}</span> : <span style={{ color: C.textDim }}>—</span>)}
                      {td(t.notes ? <Badge color="#9b6bff">📄 Open</Badge> : <span style={{ color: C.textDim }}>—</span>)}
                      {td(
                        <div style={{ display: "flex", gap: 6 }} onClick={e => e.stopPropagation()}>
                          <button onClick={() => dispatch({ type: "OPEN_MODAL", modal: { type: "add_trade", trade: t } })} style={{ width: 28, height: 28, borderRadius: 7, border: "none", background: C.blueDim, color: C.blue, cursor: "pointer", fontSize: 12 }}>✏️</button>
                          <CopyToAccountMenu trade={t} state={state} dispatch={dispatch} iconOnly />
                          <button onClick={() => setDeleteConfirmTrade(t)} style={{ width: 28, height: 28, borderRadius: 7, border: "none", background: C.redDim, color: C.red, cursor: "pointer", fontSize: 12 }}>🗑️</button>
                        </div>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {deleteConfirmTrade && (
        <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setDeleteConfirmTrade(null)}>
          <div className="fade-in" onClick={e => e.stopPropagation()} style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 24, width: "100%", maxWidth: 380 }}>
            <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 10 }}>Delete this trade?</div>
            <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 20, lineHeight: 1.6 }}>
              Delete <b>{deleteConfirmTrade.symbol}</b> from {fmtDate(deleteConfirmTrade.date)}? This cannot be undone.
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <Btn small variant="danger" onClick={() => { dispatch({ type: "DELETE_TRADE", id: deleteConfirmTrade.id }); setDeleteConfirmTrade(null); }} style={{ flex: 1, justifyContent: "center" }}>Yes, Delete</Btn>
              <Btn small variant="ghost" onClick={() => setDeleteConfirmTrade(null)} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── IMPORT TRADES ────────────────────────────────────────────────────────────
// Generic broker/CSV parser shared by every import source below. Broker-
// specific column names (TopStepX, Tradovate, TradingView, etc.) mostly
// agree on the same handful of concepts (date, symbol, side, pnl…), so one
// forgiving header-matching parser covers the vast majority of exports.
// "Custom CSV Format" and "Any Broker (AI)" both route through this same
// function — the difference is just messaging on the card.
function parseGenericCSV(text, accountId) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length);
  if (lines.length < 2) return [];
  const splitRow = line => (line.match(/(".*?"|[^,]+)/g) || []).map(v => v.replace(/^"|"$/g, "").trim());
  const headers = splitRow(lines[0]).map(h => h.toLowerCase());
  const find = (row, ...keys) => { for (const k of keys) if (row[k] !== undefined && row[k] !== "") return row[k]; return ""; };
  const trades = lines.slice(1).map((line, i) => {
    const vals = splitRow(line);
    const row = {};
    headers.forEach((h, j) => row[h] = vals[j] ?? "");
    const pnl = parseFloat(find(row, "pnl", "p&l", "profit", "net p&l", "net pnl").toString().replace(/[^0-9.\-]/g, "")) || 0;
    const sideRaw = find(row, "direction", "side", "type").toLowerCase();
    const dateRaw = find(row, "date", "opened", "open time", "entry date", "entry time");
    return {
      id: `t_import_${Date.now()}_${i}`,
      date: new Date(dateRaw || Date.now()).toISOString(),
      symbol: find(row, "symbol", "ticker", "instrument", "contract") || "?",
      direction: /short|sell/.test(sideRaw) ? "Short" : "Long",
      outcome: find(row, "outcome", "result") || (pnl >= 0 ? "Win" : "Loss"),
      entry: parseFloat(find(row, "entry", "entry price", "buy price")) || 0,
      exit: parseFloat(find(row, "exit", "exit price", "sell price")) || 0,
      size: parseInt(find(row, "size", "qty", "quantity", "contracts", "lots")) || 1,
      pnl,
      pips: parseFloat(find(row, "pips")) || 0,
      setup: find(row, "setup", "strategy"),
      session: find(row, "session"),
      mood: find(row, "mood", "emotion") || "Neutral",
      timeframe: find(row, "timeframe"),
      fees: parseFloat(find(row, "fees", "commission", "commissions")) || 0,
      notes: find(row, "notes", "comment", "comments"),
      account: accountId,
      screenshots: [], tags: [],
    };
  }).filter(t => t.symbol && t.symbol !== "?");
  return trades;
}

// ─── TRADOVATE CSV PARSER ─────────────────────────────────────────────────
// Tradovate's "Performance" export lists one row per matched buy/sell fill
// pair: symbol, buyFillId, sellFillId, qty, buyPrice, sellPrice, pnl,
// boughtTimestamp, soldTimestamp, duration. Two quirks this parser handles
// that the generic column-matching parser above can't:
//  1) pnl is printed in accounting format — "$18.00" for a gain, "$(86.00)"
//     for a loss — so a wrapping "(...)" means negative, not just a minus sign.
//  2) When one order fills in pieces against multiple opposing orders,
//     Tradovate prints a separate row per fill-pair, but they're really one
//     trade. Those split rows always share either their bought timestamp or
//     their sold timestamp (down to the second) with each other, so we group
//     rows on that basis for the same symbol, summing size/pnl and
//     volume-weighting the average buy/sell price across the group.
function parseTradovateCSV(text, accountId) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length);
  if (lines.length < 2) return [];
  const splitRow = line => (line.match(/(".*?"|[^,]+)/g) || []).map(v => v.replace(/^"|"$/g, "").trim());
  const headers = splitRow(lines[0]).map(h => h.toLowerCase());
  const idx = name => headers.indexOf(name.toLowerCase());

  const parseMoney = (str) => {
    if (!str) return 0;
    let s = str.trim();
    let neg = false;
    if (/^\$?\(.*\)$/.test(s)) { neg = true; s = s.replace(/^\$?\(/, "").replace(/\)$/, ""); }
    s = s.replace(/[$,]/g, "");
    const n = parseFloat(s) || 0;
    return neg ? -Math.abs(n) : n;
  };
  const parseTS = (str) => {
    const m = (str || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/);
    if (!m) return new Date(str || Date.now());
    const mo = +m[1], da = +m[2], yr = +m[3], h = +m[4], mi = +m[5], se = +m[6];
    return new Date(yr, mo - 1, da, h, mi, se);
  };

  const iSymbol = idx("symbol"), iQty = idx("qty"), iBuyPx = idx("buyprice"), iSellPx = idx("sellprice"),
        iPnl = idx("pnl"), iBought = idx("boughttimestamp"), iSold = idx("soldtimestamp");

  const rows = lines.slice(1).map(line => {
    const v = splitRow(line);
    const bought = parseTS(v[iBought]);
    const sold = parseTS(v[iSold]);
    // Whichever side (buy or sell) happened first is the entry — if you
    // bought before you sold, you went Long; if you sold before you
    // bought back, you went Short.
    const isLong = bought.getTime() <= sold.getTime();
    return {
      symbol: v[iSymbol] || "?",
      qty: parseInt(v[iQty]) || 1,
      buyPrice: parseFloat(v[iBuyPx]) || 0,
      sellPrice: parseFloat(v[iSellPx]) || 0,
      pnl: parseMoney(v[iPnl]),
      bought, sold,
      direction: isLong ? "Long" : "Short",
      open: isLong ? bought : sold,
      close: isLong ? sold : bought,
    };
  }).filter(r => r.symbol && r.symbol !== "?");

  // Union rows into trade groups: two rows belong together if they share a
  // symbol + bought timestamp, or a symbol + sold timestamp.
  const keyToGroup = new Map();
  const groupOf = [];
  let nextId = 0;
  rows.forEach((r, i) => {
    const bKey = `B|${r.symbol}|${r.bought.getTime()}`;
    const sKey = `S|${r.symbol}|${r.sold.getTime()}`;
    let gid = keyToGroup.has(bKey) ? keyToGroup.get(bKey) : keyToGroup.has(sKey) ? keyToGroup.get(sKey) : nextId++;
    keyToGroup.set(bKey, gid);
    keyToGroup.set(sKey, gid);
    groupOf[i] = gid;
  });
  const groups = new Map();
  rows.forEach((r, i) => {
    const gid = groupOf[i];
    if (!groups.has(gid)) groups.set(gid, []);
    groups.get(gid).push(r);
  });

  const pad = n => String(n).padStart(2, "0");
  const trades = [...groups.values()].map((grp, i) => {
    const symbol = grp[0].symbol;
    const direction = grp[0].direction;
    const qty = grp.reduce((s, r) => s + r.qty, 0) || 1;
    const pnl = +grp.reduce((s, r) => s + r.pnl, 0).toFixed(2);
    const buyAvg = grp.reduce((s, r) => s + r.buyPrice * r.qty, 0) / qty;
    const sellAvg = grp.reduce((s, r) => s + r.sellPrice * r.qty, 0) / qty;
    const openDate = new Date(Math.min(...grp.map(r => r.open.getTime())));
    const closeDate = new Date(Math.max(...grp.map(r => r.close.getTime())));
    return {
      id: `t_import_${Date.now()}_${i}`,
      date: openDate.toISOString(),
      symbol,
      direction,
      outcome: pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "BE",
      entry: +(direction === "Long" ? buyAvg : sellAvg).toFixed(4),
      exit: +(direction === "Long" ? sellAvg : buyAvg).toFixed(4),
      size: qty,
      pnl,
      pips: 0,
      setup: "", session: getTradingSession(openDate).label, mood: "", timeframe: "",
      openTime: `${pad(openDate.getHours())}:${pad(openDate.getMinutes())}`,
      closeTime: `${pad(closeDate.getHours())}:${pad(closeDate.getMinutes())}`,
      fees: 0,
      notes: "",
      account: accountId,
      screenshots: [], tags: [],
    };
  });
  return trades;
}

// ─── TRADINGVIEW CSV PARSER ────────────────────────────────────────────────
// TradingView's "Trade History" export (from the Strategy Tester / Paper
// Trading account panel) lists one row per fill leg, two+ legs per trade:
// an "Entry long"/"Entry short" row and one or more "Exit long"/"Exit short"
// rows, all sharing the same "Trade number". Unlike Tradovate, TradingView
// already prints the fully-realized values (Net PnL USD, Commission USD,
// Cumulative PnL) on every leg of a closed trade — the same number repeated
// on the entry row and the exit row(s) — rather than a per-leg partial
// amount, so the correct total is read from a single leg, not summed across
// legs. Column names: Symbol, Trade number, Type, Date and time, Order ID,
// Signal, Price, Size (qty), Size (value), Net PnL USD, Return %,
// Commission USD, Cumulative PnL USD, Cumulative PnL %.
function parseTradingViewCSV(text, accountId) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length);
  if (lines.length < 2) return [];
  const splitRow = line => (line.match(/(".*?"|[^,]+)/g) || []).map(v => v.replace(/^"|"$/g, "").trim());
  const headers = splitRow(lines[0]).map(h => h.trim());
  const idx = name => headers.findIndex(h => h.toLowerCase() === name.toLowerCase());

  const iSymbol = idx("Symbol"), iTradeNum = idx("Trade number"), iType = idx("Type"),
        iDate = idx("Date and time"), iPrice = idx("Price"), iQty = idx("Size (qty)"),
        iPnl = idx("Net PnL USD"), iCommission = idx("Commission USD");

  const rows = lines.slice(1).map(line => {
    const v = splitRow(line);
    return {
      symbol: v[iSymbol] || "",
      tradeNum: v[iTradeNum] || "",
      type: (v[iType] || "").trim(),
      date: new Date(v[iDate]),
      price: parseFloat(v[iPrice]) || 0,
      qty: parseFloat(v[iQty]) || 0,
      pnl: parseFloat(v[iPnl]) || 0,
      commission: parseFloat(v[iCommission]) || 0,
    };
  }).filter(r => r.tradeNum && r.symbol && !isNaN(r.date.getTime()));

  const groups = new Map();
  rows.forEach(r => {
    if (!groups.has(r.tradeNum)) groups.set(r.tradeNum, []);
    groups.get(r.tradeNum).push(r);
  });

  // Strips the exchange prefix TradingView adds, e.g. "COMEX_MINI:MGCZ2026" -> "MGCZ2026".
  const cleanSymbol = (s) => (s.includes(":") ? s.split(":").slice(1).join(":") : s);
  const pad = n => String(n).padStart(2, "0");

  const trades = [];
  groups.forEach((groupRows, tradeNum) => {
    const sorted = [...groupRows].sort((a, b) => a.date - b.date);
    const entries = sorted.filter(r => /entry/i.test(r.type));
    const exits = sorted.filter(r => /exit/i.test(r.type));
    if (!entries.length || !exits.length) return; // still-open position — nothing to import yet

    const direction = /short/i.test(entries[0].type) ? "Short" : "Long";
    const entryQtySum = entries.reduce((s, r) => s + r.qty, 0) || 1;
    const exitQtySum = exits.reduce((s, r) => s + r.qty, 0) || entryQtySum;
    const entryPrice = entries.reduce((s, r) => s + r.price * r.qty, 0) / entryQtySum;
    const exitPrice = exits.reduce((s, r) => s + r.price * r.qty, 0) / (exitQtySum || 1);

    // The final (most recent) leg carries the trade's fully-realized totals.
    const lastLeg = sorted[sorted.length - 1];
    const pnl = lastLeg.pnl;
    const fees = lastLeg.commission;

    const openDate = entries[0].date;
    const closeDate = exits[exits.length - 1].date;

    trades.push({
      id: `t_import_${Date.now()}_${tradeNum}`,
      date: openDate.toISOString(),
      symbol: cleanSymbol(entries[0].symbol),
      direction,
      outcome: pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "BE",
      entry: +entryPrice.toFixed(4),
      exit: +exitPrice.toFixed(4),
      size: Math.round(entryQtySum),
      pnl: +pnl.toFixed(2),
      pips: 0,
      setup: "", session: getTradingSession(openDate).label, mood: "", timeframe: "",
      openTime: `${pad(openDate.getHours())}:${pad(openDate.getMinutes())}`,
      closeTime: `${pad(closeDate.getHours())}:${pad(closeDate.getMinutes())}`,
      fees: +fees.toFixed(2),
      notes: "",
      account: accountId,
      screenshots: [], tags: [],
    });
  });

  return trades.sort((a, b) => new Date(b.date) - new Date(a.date));
}

const IMPORT_SOURCES = [
  { id: "any", name: "Any Broker (AI)", badge: "AI-POWERED", badgeColor: C.purple, icon: "✨", iconBg: C.purpleDim, iconColor: C.purple,
    desc: "Upload from any broker or prop firm. Our importer auto-detects your columns and builds your journal.",
    note: "No templates. No manual formatting. Works with any CSV export.",
    tags: [{ label: "Universal Mapping", color: C.purple }, { label: "All Markets", color: C.blue }, { label: "Any Prop Firm", color: C.purple }] },
  { id: "topstepx", name: "TopStepX CSV", icon: "TX", iconBg: "#00000022", iconColor: C.text,
    desc: "Import trades directly from TopStepX platform exports.",
    tags: [{ label: "Auto-mapping", color: C.accent }, { label: "Duplicate Detection", color: C.accent }] },
  { id: "tradovate", name: "Tradovate CSV", icon: "TV", iconImg: tradovateLogoUrl, iconBg: C.blueDim, iconColor: C.blue,
    desc: "Import trades from Tradovate Performance Reports.",
    note: "Automatically merges split fills executed on the same order into one trade, and tags each trade with the session it was traded in based on its time.",
    tags: [{ label: "Auto-mapping", color: C.blue }, { label: "P&L included", color: C.blue }, { label: "Merges Split Fills", color: C.blue }, { label: "Auto Session Detection", color: C.blue }] },
  { id: "tradingview", name: "TradingView CSV", badge: "AI-POWERED", badgeColor: C.purple, icon: "▲", iconImg: tradingviewLogoUrl, iconBg: "#00000022", iconColor: C.text,
    desc: "Import trades from TradingView. Reconstructs accurate trades with real P&L.",
    tags: [{ label: "AI Trade Pairing", color: C.purple }, { label: "All Markets", color: C.blue }] },
  { id: "tradesea", name: "Tradesea CSV", icon: "◆", iconBg: C.blueDim, iconColor: C.blue,
    desc: "Import Lucid Prop Firm / Tradesea order exports with automatic order pairing.",
    tags: [{ label: "Order Pairing", color: C.blue }, { label: "Futures P&L", color: C.blue }] },
  { id: "quantower", name: "Quantower CSV", icon: "Q", iconBg: C.blueDim, iconColor: C.blue,
    desc: "Import Quantower Trades panel exports with default or all selected columns.",
    tags: [{ label: "Default Fields", color: C.blue }, { label: "All Fields", color: C.blue }, { label: "Futures P&L", color: C.blue }] },
  { id: "mt5", name: "MetaTrader 5 XML", icon: "MT5", iconBg: "#00000022", iconColor: C.text,
    desc: "Import MT5 History reports exported as Open XML with FIFO trade reconstruction.",
    tags: [{ label: "FIFO Matching", color: C.accent }, { label: "Deal ID Deduping", color: C.accent }, { label: "Forex / CFD", color: C.accent }] },
  { id: "ctrader", name: "cTrader XLSX/CSV", icon: "cT", iconBg: C.redDim, iconColor: C.red,
    desc: "Import Forex trade statements exported from cTrader History.",
    tags: [{ label: "Partial Exits", color: C.red }, { label: "XLSX/CSV", color: C.red }, { label: "Forex Statements", color: C.red }, { label: "Duplicate Check", color: C.red }] },
  { id: "tradezella", name: "TradeZella CSV", icon: "Z", iconBg: C.purpleDim, iconColor: C.purple,
    desc: "Import trades directly from TradeZella exports. Smart column detection — works even with filtered views.",
    note: "Automatically splits multiple setups per trade & creates Playbooks.",
    tags: [{ label: "Smart Auto-Mapping", color: C.purple }, { label: "Multi-Setup Support", color: C.purple }] },
  { id: "custom", name: "Custom CSV Format", icon: "📄", iconBg: C.blueDim, iconColor: C.blue,
    desc: "Use your own CSV file format — we'll match common column names automatically.",
    tags: [{ label: "Flexible format", color: C.blue }] },
].map(s => (s.id === "tradovate" || s.id === "tradingview") ? s : { ...s, disabled: true });

function ImportSourceCard({ src, onFile, busy }) {
  const fileRef = useRef();
  const disabled = !!src.disabled;
  return (
    <Card style={{ padding: 22, position: "relative", display: "flex", flexDirection: "column", gap: 14, opacity: disabled ? 0.5 : 1 }}>
      {src.badge && !disabled && <div style={{ position: "absolute", top: 16, right: 16, background: src.badgeColor, color: "#fff", fontSize: 9, fontWeight: 800, padding: "3px 10px", borderRadius: 20, letterSpacing: 0.5, display: "flex", alignItems: "center", gap: 4 }}>✦ {src.badge}</div>}
      {disabled && <div style={{ position: "absolute", top: 16, right: 16, background: C.surfaceHigh, color: C.textMuted, fontSize: 9, fontWeight: 800, padding: "3px 10px", borderRadius: 20, letterSpacing: 0.5 }}>COMING SOON</div>}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ width: 50, height: 50, borderRadius: 12, background: src.iconBg || C.surfaceHigh, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, fontWeight: 800, color: src.iconColor || C.text, border: `1px solid ${C.border}`, overflow: "hidden" }}>
          {src.iconImg ? <img src={src.iconImg} alt={src.name} style={{ width: "100%", height: "100%", objectFit: "contain", padding: 8, boxSizing: "border-box" }} /> : src.icon}
        </div>
        <button onClick={() => !disabled && !busy && fileRef.current?.click()} disabled={disabled || busy} style={{ width: 34, height: 34, borderRadius: 9, border: "none", background: C.surfaceHigh, color: disabled ? C.textDim : (src.iconColor || C.accent), cursor: disabled ? "not-allowed" : (busy ? "wait" : "pointer"), display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, flexShrink: 0 }}>{busy === src.id ? "…" : "→"}</button>
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>{src.name}</div>
        <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.5 }}>{src.desc}</div>
        {src.note && <div style={{ fontSize: 11.5, color: C.textDim, marginTop: 8, lineHeight: 1.5 }}>{src.note}</div>}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {src.tags?.map(t => <Badge key={t.label} color={t.color}>{t.label}</Badge>)}
      </div>
      {!disabled && <input ref={fileRef} type="file" accept=".csv,.xlsx,.xml,.txt" style={{ display: "none" }} onChange={e => { onFile(e.target.files[0], src); e.target.value = ""; }} />}
    </Card>
  );
}

function ImportReview({ review, accounts, onCancel, onConfirm }) {
  const { source, trades } = review;
  const [accountId, setAccountId] = useState(accounts[0]?.id || "");
  const [selected, setSelected] = useState(() => new Set(trades.map(t => t.id)));
  const allSelected = selected.size === trades.length;
  const toggle = (id) => setSelected(s => { const next = new Set(s); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(trades.map(t => t.id)));
  const selectedTrades = trades.filter(t => selected.has(t.id));
  const netPnl = selectedTrades.reduce((s, t) => s + (t.pnl - (parseFloat(t.fees) || 0)), 0);

  return (
    <div className="fade-in" style={{ maxWidth: 1000, margin: "0 auto", width: "100%", display: "flex", flexDirection: "column", gap: 18 }}>
      <Card style={{ padding: "16px 20px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14 }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontWeight: 800, fontSize: 15 }}>Review import from {source.name}</div>
          <div style={{ fontSize: 12, color: C.textMuted, marginTop: 3 }}>{trades.length} trade{trades.length !== 1 ? "s" : ""} found · {selectedTrades.length} selected · net {fmt$(netPnl)}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, color: C.textMuted }}>Import into</span>
          <select value={accountId} onChange={e => setAccountId(e.target.value)} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "8px 12px", fontSize: 13, outline: "none" }}>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      </Card>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: `1px solid ${C.border}` }}>
          <input type="checkbox" checked={allSelected} onChange={toggleAll} style={{ width: 16, height: 16 }} />
          <span style={{ fontSize: 12, color: C.textMuted, fontWeight: 700 }}>{allSelected ? "Deselect all" : "Select all"}</span>
        </div>
        <div style={{ maxHeight: 420, overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ width: 36 }}></th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>Date</th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>Symbol</th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>Direction</th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>Session</th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>Size</th>
                <th style={{ textAlign: "left", padding: "8px 12px", fontSize: 11, color: C.textMuted, fontWeight: 700 }}>P&L</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t, i) => (
                <tr key={t.id} style={{ borderBottom: `1px solid ${C.border}30`, background: i % 2 ? C.bg + "60" : "transparent" }}>
                  <td style={{ padding: "8px 12px" }}><input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} style={{ width: 16, height: 16 }} /></td>
                  <td style={{ padding: "8px 12px", fontSize: 13 }}>{fmtDate(t.date)} {t.openTime}</td>
                  <td style={{ padding: "8px 12px", fontSize: 13, fontWeight: 700 }}>{t.symbol}</td>
                  <td style={{ padding: "8px 12px" }}><Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction === "Long" ? "✓ LONG" : "✓ SHORT"}</Badge></td>
                  <td style={{ padding: "8px 12px" }}>{t.session ? <Badge color={hashColor(t.session)}>{t.session}</Badge> : "—"}</td>
                  <td style={{ padding: "8px 12px", fontSize: 13 }}>{t.size}</td>
                  <td style={{ padding: "8px 12px", fontSize: 13, fontWeight: 700, color: t.pnl > 0 ? C.accent : t.pnl < 0 ? C.red : C.textMuted }}>{fmt$(t.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <Btn variant="ghost" onClick={onCancel}>Cancel</Btn>
        <Btn variant="gradient" onClick={() => onConfirm(selectedTrades, accountId)} disabled={!selectedTrades.length || !accountId}>
          Import {selectedTrades.length} Trade{selectedTrades.length !== 1 ? "s" : ""}
        </Btn>
      </div>
    </div>
  );
}

function ImportTrades({ state, dispatch, setPage }) {
  const { accounts } = state;
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(null);
  const [review, setReview] = useState(null); // { source, trades } — parsed trades awaiting account + selection
  const notify = (msg) => { setToast(msg); setTimeout(() => setToast(""), 3800); };

  const handleFile = (file, src) => {
    if (!file) return;
    setBusy(src.id);
    const reader = new FileReader();
    reader.onload = e => {
      setBusy(null);
      try {
        const trades = src.id === "tradovate"
          ? parseTradovateCSV(e.target.result, "")
          : src.id === "tradingview"
          ? parseTradingViewCSV(e.target.result, "")
          : parseGenericCSV(e.target.result, "");
        if (!trades.length) { notify(`Couldn't find any trades in that file. Double-check it's a ${src.name} export.`); return; }
        setReview({ source: src, trades });
      } catch {
        notify("Something went wrong reading that file. Try the Custom CSV Format option.");
      }
    };
    reader.onerror = () => { setBusy(null); notify("Couldn't read that file."); };
    reader.readAsText(file);
  };

  const confirmImport = (selectedTrades, accountId) => {
    selectedTrades.forEach(t => dispatch({ type: "ADD_TRADE", trade: { ...t, account: accountId } }));
    const src = review.source;
    setReview(null);
    notify(`✓ Imported ${selectedTrades.length} trade${selectedTrades.length !== 1 ? "s" : ""} from ${src.name}.`);
    setTimeout(() => setPage && setPage("journal"), 1000);
  };

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28, display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ textAlign: "center", maxWidth: 640, margin: "0 auto" }}>
        <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: -1, marginBottom: 8, color: C.accent }}>Import Your Trades</h1>
        <div style={{ fontSize: 14, color: C.textMuted }}>{review ? "Pick which trades to bring in and where they go" : "Choose your import method and upload your trading data"}</div>
      </div>

      {review ? (
        <ImportReview review={review} accounts={accounts} onCancel={() => setReview(null)} onConfirm={confirmImport} />
      ) : (
        <>
          <div style={{ maxWidth: 1200, margin: "0 auto", width: "100%", background: C.yellowDim, border: `1px solid ${C.yellow}40`, borderRadius: 12, padding: "14px 18px", fontSize: 13, color: C.yellow, display: "flex", alignItems: "center", gap: 10 }}>
            ⚠ After upload, you'll be able to choose which trades to import and which account to import them into.
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 18, maxWidth: 1200, margin: "0 auto", width: "100%" }}>
            {IMPORT_SOURCES.map(src => <ImportSourceCard key={src.id} src={src} onFile={handleFile} busy={busy} />)}
          </div>
        </>
      )}

      {toast && <div className="fade-in" style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 20px", fontSize: 13, fontWeight: 600, color: C.text, boxShadow: "0 8px 24px #0008", zIndex: 400, maxWidth: "90vw", textAlign: "center" }}>{toast}</div>}
    </div>
  );
}

// ─── MY RECORD (Green Days vs Red Days — Lifetime / This Year / This Month) ─
// Groups trades by calendar day and buckets each trading day as "green"
// (net P&L > 0), "red" (net P&L < 0), or breakeven (net P&L === 0, shown as
// a small badge rather than its own box). Trade-level counts (wins/losses/BE)
// and pips gained/lost are computed straight from calcStats so they always
// agree with the rest of the app's win/loss logic.
function buildDayPnlMap(trades) {
  const map = {};
  trades.forEach(t => { const k = t.date.slice(0, 10); map[k] = (map[k] || 0) + t.pnl; });
  return map;
}
function countGreenRedDays(dayMap) {
  let green = 0, red = 0, flat = 0;
  Object.values(dayMap).forEach(v => { if (v > 0) green++; else if (v < 0) red++; else flat++; });
  return { green, red, flat, total: green + red + flat };
}
function pipsBreakdown(trades) {
  let gained = 0, lost = 0;
  trades.forEach(t => { const p = t.pips || 0; if (p > 0) gained += p; else if (p < 0) lost += Math.abs(p); });
  return { gained, lost };
}
function buildRecordStats(pool) {
  const days = countGreenRedDays(buildDayPnlMap(pool));
  const cs = calcStats(pool);
  const pips = pipsBreakdown(pool);
  return { ...days, wins: cs.wins, losses: cs.losses, be: cs.be, pipsGained: pips.gained, pipsLost: pips.lost };
}

function RecordStatBox({ label, value, color }) {
  return (
    <div style={{ background: `${color}14`, border: `1px solid ${color}44`, borderRadius: 14, padding: "16px 18px", minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span style={{ width: 9, height: 9, borderRadius: "50%", background: color, flexShrink: 0 }} />
        <span style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      </div>
      <div className="mono" style={{ fontSize: 24, fontWeight: 800, color, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{value}</div>
    </div>
  );
}

function RecordRow({ title, sub, stats }) {
  const total = stats.green + stats.red;
  const greenPct = total ? (stats.green / total) * 100 : 0;
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
        <div>
          <div style={{ fontWeight: 800, fontSize: 16 }}>{title}</div>
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>{sub}</div>
        </div>
        {stats.flat > 0 && <Badge color={C.yellow}>{stats.flat} breakeven day{stats.flat !== 1 ? "s" : ""}</Badge>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12 }}>
        <RecordStatBox label="Green Days" value={stats.green} color={C.accent} />
        <RecordStatBox label="Red Days" value={stats.red} color={C.red} />
        <RecordStatBox label="Winning Trades" value={stats.wins} color={C.accent} />
        <RecordStatBox label="Losing Trades" value={stats.losses} color={C.red} />
        <RecordStatBox label="Break Even Trades" value={stats.be} color={C.yellow} />
        <RecordStatBox label="Total Pips Gained" value={`+${stats.pipsGained.toFixed(1)}`} color={C.accent} />
        <RecordStatBox label="Total Pips Lost" value={`-${stats.pipsLost.toFixed(1)}`} color={C.red} />
      </div>
      {total > 0 ? (
        <div style={{ marginTop: 14 }}>
          <div style={{ height: 8, borderRadius: 4, overflow: "hidden", display: "flex", background: C.border }}>
            <div style={{ width: `${greenPct}%`, background: C.accent }} />
            <div style={{ flex: 1, background: C.red }} />
          </div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 6 }}>{greenPct.toFixed(0)}% green days · {total} trading day{total !== 1 ? "s" : ""}</div>
        </div>
      ) : (
        <div style={{ fontSize: 12, color: C.textDim, marginTop: 14 }}>No trades logged in this period yet.</div>
      )}
    </Card>
  );
}

function MyRecord({ state }) {
  const { trades, activeAccount } = state;
  const pool = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const now = new Date();
  const year = now.getFullYear(), month = now.getMonth();
  const [tab, setTab] = useState("lifetime");

  const lifetimeStats = buildRecordStats(pool);

  const yearPool = pool.filter(t => new Date(t.date).getFullYear() === year);
  const yearStats = buildRecordStats(yearPool);

  const monthPool = pool.filter(t => { const d = new Date(t.date); return d.getFullYear() === year && d.getMonth() === month; });
  const monthStats = buildRecordStats(monthPool);

  const periods = [
    { id: "lifetime", label: "Lifetime", title: "Lifetime", sub: "All trades logged", stats: lifetimeStats },
    { id: "year", label: `${year}`, title: `${year}`, sub: "This year", stats: yearStats },
    { id: "month", label: "This Month", title: now.toLocaleDateString("en-US", { month: "long", year: "numeric" }), sub: "This month", stats: monthStats },
  ];
  const active = periods.find(p => p.id === tab) || periods[0];

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="My Record" subtitle="Your green day vs. red day track record — lifetime, this year, and this month." />
      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, marginBottom: 18, maxWidth: 460 }}>
        {periods.map(p => (
          <button key={p.id} onClick={() => setTab(p.id)} style={{ flex: 1, padding: "9px 12px", borderRadius: 999, border: "none", fontSize: 13, fontWeight: 700, cursor: "pointer", background: tab === p.id ? C.accent : "transparent", color: tab === p.id ? "#000" : C.textMuted }}>{p.label}</button>
        ))}
      </div>
      <RecordRow title={active.title} sub={active.sub} stats={active.stats} />
    </div>
  );
}

// ─── MY NOTES (Journal: Graces & Goals / Daily Notes / Past Entries) ────────
const INSPIRE_QUOTES = [
  { q: "Assume the feeling of your wish fulfilled.", a: "Neville Goddard" },
  { q: "Whatever the mind can conceive and believe, it can achieve.", a: "Napoleon Hill" },
  { q: "Discipline is the bridge between goals and accomplishment.", a: "Jim Rohn" },
  { q: "The market is a device for transferring money from the impatient to the patient.", a: "Warren Buffett" },
  { q: "Risk comes from not knowing what you're doing.", a: "Warren Buffett" },
  { q: "Plans are worthless, but planning is everything.", a: "Dwight D. Eisenhower" },
  { q: "You don't have to be great to start, but you have to start to be great.", a: "Zig Ziglar" },
  { q: "We are what we repeatedly do. Excellence, then, is not an act, but a habit.", a: "Aristotle" },
  { q: "Discipline is choosing between what you want now and what you want most.", a: "Abraham Lincoln" },
  { q: "It's not that I'm so smart, it's just that I stay with problems longer.", a: "Albert Einstein" },
  { q: "Motivation gets you going, but discipline keeps you growing.", a: "John C. Maxwell" },
  { q: "The successful warrior is the average man, with laser-like focus.", a: "Bruce Lee" },
  { q: "Consistency is what transforms average into excellence.", a: "Tony Robbins" },
  { q: "You don't rise to the level of your goals, you fall to the level of your systems.", a: "James Clear" },
  { q: "Small daily improvements are the key to staggering long-term results.", a: "James Clear" },
  { q: "Focus on being productive instead of busy.", a: "Tim Ferriss" },
  { q: "The mind is everything. What you think you become.", a: "Buddha" },
  { q: "Self-control is strength. Right thought is mastery. Calmness is power.", a: "James Allen" },
  { q: "Character is the ability to carry out a good resolution long after the mood has left you.", a: "Cavett Robert" },
  { q: "Winners are not people who never fail, but people who never quit.", a: "Unknown" },
  { q: "Your habits will determine your future.", a: "Jack Canfield" },
  { q: "Success is the sum of small efforts, repeated day in and day out.", a: "Robert Collier" },
  { q: "Concentrate all your thoughts upon the work at hand.", a: "Alexander Graham Bell" },
  { q: "The pain of discipline weighs ounces, the pain of regret weighs tons.", a: "Jim Rohn" },
  { q: "What you do every day matters more than what you do once in a while.", a: "Gretchen Rubin" },
  { q: "A river cuts through rock not because of its power, but because of its persistence.", a: "Jim Watkins" },
  { q: "Patience, persistence and perspiration make an unbeatable combination for success.", a: "Napoleon Hill" },
  { q: "Do not wait to strike till the iron is hot, but make it hot by striking.", a: "William B. Sprague" },
  { q: "The chains of habit are too weak to be felt until they are too strong to be broken.", a: "Samuel Johnson" },
  { q: "Slow and steady wins the race.", a: "Aesop" },
];
const INSPIRE_VERSES = [
  { v: "And He will provide for him from where he does not expect. And whoever relies upon Allah - then He is sufficient for him. Indeed, Allah will accomplish His purpose. Allah has already set for everything a [decreed] extent.", r: "65:3 Quran" },
  { v: "ALLAH Is Enough For Me.", r: "9:129 Quran", link: "https://myislam.org/surah-taubah/ayat-129/" },
]
// Short daily Quran ayat — one is picked deterministically per calendar day
// (via pickForDate/hashDateSeed, same mechanism used for the quote/verse of
// the day), so it stays the same all day and rotates automatically right
// after midnight.
const QURAN_AYATS = [
  { v: "Indeed, with hardship [there is] ease.", r: "Surah Ash-Sharh 94:6" },
  { v: "So remember Me; I will remember you.", r: "Surah Al-Baqarah 2:152" },
  { v: "And whoever relies upon Allah — then He is sufficient for him.", r: "Surah At-Talaq 65:3" },
  { v: "Verily, in the remembrance of Allah do hearts find rest.", r: "Surah Ar-Ra'd 13:28" },
  { v: "Allah does not burden a soul beyond that it can bear.", r: "Surah Al-Baqarah 2:286" },
  { v: "Indeed, Allah is with the patient.", r: "Surah Al-Baqarah 2:153" },
  { v: "And He is with you wherever you are.", r: "Surah Al-Hadid 57:4" },
  { v: "Your Lord has not forsaken you, nor has He detested you.", r: "Surah Ad-Duha 93:3" },
  { v: "My Lord, expand for me my breast [with assurance].", r: "Surah Ta-Ha 20:25" },
  { v: "And say, My Lord, increase me in knowledge.", r: "Surah Ta-Ha 20:114" },
  { v: "Allah is the best of planners.", r: "Surah Al-Anfal 8:30" },
  { v: "Do not lose hope, nor be sad.", r: "Surah Aal-e-Imran 3:139" },
];
function dateKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
// Deterministic "random" pick seeded by the calendar date — same all day, changes right after midnight.
function hashDateSeed(str) { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0; return h; }
function pickForDate(list, dayKey, salt = "") { return list[hashDateSeed(dayKey + salt) % list.length]; }


function JournalFieldTextarea({ value, onSave, placeholder, rows = 4 }) {
  const [v, setV] = useState(value || "");
  useEffect(() => { setV(value || ""); }, [value]);
  return (
    <textarea value={v} onChange={e => setV(e.target.value)} onBlur={() => { if (v !== (value || "")) onSave(v); }}
      placeholder={placeholder} rows={rows}
      style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, color: C.text, padding: 14, fontSize: 14, resize: "vertical", outline: "none", fontFamily: "inherit", lineHeight: 1.6 }} />
  );
}

// Small single-line input, used for the Checklist's Trade Card fields
// (short values like Instrument, Stop, Target — not paragraphs).
function JournalFieldInput({ value, onSave, placeholder }) {
  const [v, setV] = useState(value || "");
  useEffect(() => { setV(value || ""); }, [value]);
  return (
    <input value={v} onChange={e => setV(e.target.value)} onBlur={() => { if (v !== (value || "")) onSave(v); }}
      placeholder={placeholder}
      style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, color: C.text, padding: "10px 14px", fontSize: 13.5, outline: "none", fontFamily: "inherit", boxSizing: "border-box" }} />
  );
}

function MyNotes({ state, dispatch }) {
  const journalNotes = state.journalNotes || {};
  const [tab, setTab] = useState("graces");
  const [month, setMonth] = useState(new Date());
  const [search, setSearch] = useState("");
  const [popupDate, setPopupDate] = useState(null);
  const [savedFlash, setSavedFlash] = useState("");
  const mentorFileRef = useRef();

  const today = new Date();
  const todayKey = dateKey(today);
  const quote = pickForDate(INSPIRE_QUOTES, todayKey, "q");
  const verse = pickForDate(INSPIRE_VERSES, todayKey, "v");
  const ayat = pickForDate(QURAN_AYATS, todayKey, "ayat");

  const todayEntry = journalNotes[todayKey] || {};
  const graces = todayEntry.graces && todayEntry.graces.length === 5 ? todayEntry.graces : ["", "", "", "", ""];

  const saveField = (field, value) => {
    dispatch({ type: "SET_JOURNAL_FIELD", date: todayKey, field, value });
    setSavedFlash(new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }));
  };
  const saveGrace = (i, value) => { const next = [...graces]; next[i] = value; saveField("graces", next); };
  const handleMentorScreenshot = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => saveField("mentorScreenshot", e.target.result);
    reader.readAsDataURL(file);
  };

  // ── Past Entries calendar grid ──
  const year = month.getFullYear(), mo = month.getMonth();
  const first = new Date(year, mo, 1), daysInMonth = new Date(year, mo + 1, 0).getDate();
  const leading = first.getDay();
  const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;
  const prevMonthDays = new Date(year, mo, 0).getDate();
  const cells = [];
  for (let i = 0; i < leading; i++) cells.push({ d: prevMonthDays - leading + 1 + i, inMonth: false, dateObj: new Date(year, mo - 1, prevMonthDays - leading + 1 + i) });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ d, inMonth: true, dateObj: new Date(year, mo, d) });
  let nextD = 1;
  while (cells.length < totalCells) { cells.push({ d: nextD, inMonth: false, dateObj: new Date(year, mo + 1, nextD) }); nextD++; }

  const hasEntry = (k) => {
    const e = journalNotes[k];
    if (!e) return false;
    return !!(e.quickNotes || e.selfReview || e.mentorNotes || e.mainGoal || e.feelingResults || (e.graces && e.graces.some(Boolean)));
  };
  const matchesSearch = (k) => {
    if (!search.trim()) return true;
    const e = journalNotes[k]; if (!e) return false;
    const q = search.toLowerCase();
    const hay = [e.quickNotes, e.selfReview, e.mentorNotes, e.mainGoal, e.feelingResults, ...(e.graces || [])].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q);
  };

  const popupEntry = popupDate ? (journalNotes[dateKey(popupDate)] || {}) : null;

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ display: "inline-flex", width: 44, height: 44, borderRadius: 12, background: C.accentDim, alignItems: "center", justifyContent: "center", marginBottom: 10 }}><NavIcon name="mynotes" size={20} color={C.accent} /></div>
        <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: -1, color: C.accent, margin: 0 }}>My Notes</h1>
        <div style={{ fontSize: 13, color: C.textMuted, fontStyle: "italic", marginTop: 4 }}>"For as a man thinks in his heart, so is he"</div>
      </div>

      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        {[["graces", "🚩 Graces and Goals"], ["daily", "📄 Daily Notes"], ["past", "📅 Past Entries"]].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ flex: 1, padding: "10px 12px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700,
            background: tab === id ? `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)` : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>

      {tab === "graces" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 780, margin: "0 auto", width: "100%" }}>
          <Card style={{ textAlign: "center", padding: 28 }}>
            <div style={{ fontSize: 28, marginBottom: 10 }}>✨</div>
            <div style={{ fontSize: 20, fontWeight: 800 }}>{today.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</div>
            <div style={{ fontSize: 14, color: C.textMuted, fontStyle: "italic", marginTop: 14 }}>"{verse.v}"</div>
            {verse.link ? (
              <a href={verse.link} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, color: C.accent, marginTop: 4, display: "inline-block", textDecoration: "underline" }}>{verse.r}</a>
            ) : (
              <div style={{ fontSize: 12, color: C.textDim, marginTop: 4 }}>{verse.r}</div>
            )}
            <div style={{ height: 1, background: C.border, margin: "18px auto", width: "60%" }} />
            <div style={{ fontSize: 14, color: C.textMuted, fontStyle: "italic" }}>"{quote.q}"</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 4 }}>— {quote.a}</div>
          </Card>

          <Card style={{ textAlign: "center", padding: 24 }}>
            <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1.5, textTransform: "uppercase", marginBottom: 10 }}>☪ Ayat of the Day</div>
            <div style={{ fontSize: 15, color: C.text, fontStyle: "italic", lineHeight: 1.6 }}>"{ayat.v}"</div>
            <div style={{ fontSize: 12, color: C.accent, marginTop: 8, fontWeight: 600 }}>— {ayat.r}</div>
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
              <span style={{ fontSize: 18 }}>💗</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>5 Daily Graces</div><div style={{ fontSize: 12, color: C.textDim }}>What are you grateful for today?</div></div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
              {graces.map((g, i) => (
                <div key={i}>
                  <div style={{ fontSize: 12, color: C.textDim, marginBottom: 5 }}>{i + 1}.</div>
                  <JournalFieldTextarea value={g} onSave={v => saveGrace(i, v)} placeholder="I am grateful for…" rows={2} />
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 18 }}>🎯</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>Main Goal</div><div style={{ fontSize: 12, color: C.textDim }}>What's your primary focus in life?</div></div>
            </div>
            <JournalFieldTextarea value={todayEntry.mainGoal} onSave={v => saveField("mainGoal", v)} placeholder="My main goal is…" rows={3} />
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 18 }}>✨</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>Feeling the Results</div><div style={{ fontSize: 12, color: C.textDim }}>How will you feel when your goal is achieved?</div></div>
            </div>
            <JournalFieldTextarea value={todayEntry.feelingResults} onSave={v => saveField("feelingResults", v)} placeholder="I'm so happy and grateful right now that I can see myself…" rows={3} />
          </Card>

          <div style={{ textAlign: "center", fontSize: 13, color: C.textDim, fontStyle: "italic", padding: "6px 0 20px" }}>"See it, believe it, achieve it"</div>
        </div>
      )}

      {tab === "daily" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 780, margin: "0 auto", width: "100%" }}>
          <Card style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700 }}>📅 Today: {today.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</div>
            {savedFlash && <Badge color={C.accent}>✓ Saved {savedFlash}</Badge>}
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
              <span style={{ fontSize: 18 }}>📄</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>Quick Notes</div><div style={{ fontSize: 12, color: C.textDim }}>Capture ideas and insights quickly</div></div>
            </div>
            <div style={{ marginTop: 12 }}><JournalFieldTextarea value={todayEntry.quickNotes} onSave={v => saveField("quickNotes", v)} placeholder="Write your quick thoughts, observations, or reminders here…" rows={5} /></div>
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
              <span style={{ fontSize: 18 }}>🧠</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>Advanced Self Review</div><div style={{ fontSize: 12, color: C.textDim }}>In-depth analysis of your progress</div></div>
            </div>
            <div style={{ marginTop: 12 }}><JournalFieldTextarea value={todayEntry.selfReview} onSave={v => saveField("selfReview", v)} placeholder="Reflect deeply on your performance, patterns, and growth areas…" rows={5} /></div>
          </Card>

          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
              <span style={{ fontSize: 18 }}>👥</span>
              <div><div style={{ fontWeight: 700, fontSize: 16 }}>Mentor Notes</div><div style={{ fontSize: 12, color: C.textDim }}>Guidance and wisdom from others</div></div>
            </div>
            <div style={{ marginTop: 12 }}><JournalFieldTextarea value={todayEntry.mentorNotes} onSave={v => saveField("mentorNotes", v)} placeholder="Record insights, advice, or feedback from mentors and coaches…" rows={5} /></div>
            <div style={{ marginTop: 14 }}>
              <SectionLabel>Add Screenshot (optional)</SectionLabel>
              {todayEntry.mentorScreenshot ? (
                <div style={{ position: "relative", width: 180 }}>
                  <img src={todayEntry.mentorScreenshot} alt="" style={{ width: "100%", borderRadius: 8, border: `1px solid ${C.border}` }} />
                  <button onClick={() => saveField("mentorScreenshot", null)} style={{ position: "absolute", top: 6, right: 6, background: "#000b", border: "none", borderRadius: "50%", color: C.red, width: 22, height: 22, cursor: "pointer" }}>×</button>
                </div>
              ) : (
                <div onClick={() => mentorFileRef.current?.click()} style={{ border: `2px dashed ${C.border}`, borderRadius: 10, padding: "26px 20px", textAlign: "center", cursor: "pointer", color: C.textDim, fontSize: 13 }}>⬆ Click to upload</div>
              )}
              <input ref={mentorFileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => handleMentorScreenshot(e.target.files[0])} />
            </div>
          </Card>
        </div>
      )}

      {tab === "past" && (
        <div style={{ maxWidth: 900, margin: "0 auto", width: "100%", display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
              <span style={{ fontSize: 16 }}>📅</span>
              <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>{month.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</h2>
              <button onClick={() => setMonth(new Date(year, mo - 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer" }}>‹</button>
              <button onClick={() => setMonth(new Date(year, mo + 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer" }}>›</button>
            </div>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search past entries by keyword" style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 13, outline: "none", marginBottom: 16 }} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, marginBottom: 6 }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => <div key={d} style={{ textAlign: "center", fontSize: 12, color: C.textMuted, fontWeight: 700, padding: "6px 0" }}>{d}</div>)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
              {cells.map((c, i) => {
                const k = dateKey(c.dateObj);
                const entryExists = hasEntry(k) && c.inMonth;
                const isMatch = entryExists && matchesSearch(k);
                const isToday = c.dateObj.toDateString() === today.toDateString();
                return (
                  <div key={i} onClick={() => entryExists && isMatch && setPopupDate(c.dateObj)}
                    style={{ aspectRatio: "1", borderRadius: 10, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4,
                      cursor: entryExists && isMatch ? "pointer" : "default", opacity: c.inMonth ? (search.trim() && entryExists && !isMatch ? 0.3 : 1) : 0.25,
                      background: entryExists ? C.accentDim : "transparent", border: isToday ? `2px solid ${C.purple}` : entryExists ? `1px solid ${C.accent}55` : `1px solid ${C.border}` }}>
                    <span style={{ fontSize: 14, fontWeight: isToday ? 800 : 600, color: isToday ? C.purple : C.text }}>{c.d}</span>
                    {entryExists && <div style={{ width: 5, height: 5, borderRadius: "50%", background: C.accent }} />}
                  </div>
                );
              })}
            </div>
            <div style={{ textAlign: "center", fontSize: 12, color: C.textDim, marginTop: 14 }}>Click on highlighted days to view your journal entries</div>
          </Card>
        </div>
      )}

      {popupDate && popupEntry && (() => {
        const k = dateKey(popupDate);
        const del = (field) => dispatch({ type: "DELETE_JOURNAL_FIELD", date: k, field });
        return (
          <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && setPopupDate(null)}>
            <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 26, width: "100%", maxWidth: 560, maxHeight: "85vh", overflowY: "auto" }}>
              <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
                <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>{popupDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</h2>
                <button onClick={() => setPopupDate(null)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
              </div>
              <Btn variant="danger" small style={{ marginBottom: 16 }} onClick={() => { dispatch({ type: "DELETE_JOURNAL_DAY", date: k }); setPopupDate(null); }}>🗑 Delete Entire Day</Btn>

              {(popupEntry.graces && popupEntry.graces.some(Boolean)) && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
                    <div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>💗 Daily Gratitude</div>
                    <button onClick={() => del("graces")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button>
                  </div>
                  <ol style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
                    {popupEntry.graces.filter(Boolean).map((g, i) => <li key={i} style={{ fontSize: 13, color: C.accent }}>{g}</li>)}
                  </ol>
                </div>
              )}
              {popupEntry.mainGoal && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>🎯 Main Goal</div><button onClick={() => del("mainGoal")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button></div>
                  <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>{popupEntry.mainGoal}</div>
                </div>
              )}
              {popupEntry.feelingResults && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>✨ Feeling the Results</div><button onClick={() => del("feelingResults")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button></div>
                  <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>{popupEntry.feelingResults}</div>
                </div>
              )}
              {(popupEntry.quickNotes || popupEntry.selfReview || popupEntry.mentorNotes) && <div style={{ margin: "6px 0 14px" }}><Badge color={C.blue}>Notes</Badge></div>}
              {popupEntry.quickNotes && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>📄 Quick Notes</div><button onClick={() => del("quickNotes")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button></div>
                  <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>{popupEntry.quickNotes}</div>
                </div>
              )}
              {popupEntry.selfReview && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>🧠 Advanced Self Review</div><button onClick={() => del("selfReview")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button></div>
                  <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>{popupEntry.selfReview}</div>
                </div>
              )}
              {popupEntry.mentorNotes && (
                <div style={{ background: C.bg, borderRadius: 12, padding: 16, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}>👥 Mentor Notes</div><button onClick={() => del("mentorNotes")} style={{ background: "none", border: "none", color: C.red, cursor: "pointer" }}>🗑</button></div>
                  <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6, marginBottom: popupEntry.mentorScreenshot ? 10 : 0 }}>{popupEntry.mentorNotes}</div>
                  {popupEntry.mentorScreenshot && <img src={popupEntry.mentorScreenshot} alt="" style={{ width: "100%", borderRadius: 8, border: `1px solid ${C.border}` }} />}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// ─── CHECKLIST PAGE (from the "August Trading Lessons" rulebook) ────────────
// Stored per-day in state.checklistEntries[date] = [entry, entry, ...] — an
// ARRAY, since a trading day can have several trades, each with its own
// checklist. Each entry: { id, tradeId (optional link into state.trades),
// answers: {questionId: value}, card: {field: string}, decision: "take"|"wait"|"" }.
const AUGUST_RULES = [
  { t: "Control greed and oversizing.", d: "A good setup does not justify taking excessive size." },
  { t: "Do not chase a missed trade.", d: "If the entry is gone, let it go. Wait for the next opportunity." },
  { t: "Patience creates better positions.", d: "I do not need to force a trade." },
  { t: "Follow the initial plan and zones.", d: "Abandoning my plan turns good ideas into impulsive losses." },
  { t: "Manage risk before sizing up.", d: "Calculate the stop-loss and risk first — then size, never the reverse." },
  { t: "Size up only on true A+ setups.", d: "Reserved for the clearest setups with no meaningful conflicts." },
  { t: "Keep targets logical.", d: "Aim for a sensible 1:1 with a small but logical stop-loss." },
  { t: "Do not revenge-trade after a stop-out.", d: "Lock out the account if necessary to prevent overtrading." },
  { t: "Respect the higher-timeframe move.", d: "Have the patience to hold rather than taking profit too early." },
  { t: "On Wednesday, be prepared for the bigger move.", d: "Consider holding partials with the full stop rather than closing early." },
  { t: "Trade my own plan and collect data.", d: "Impulse trades only at the smallest size, to build data/confidence." },
  { t: "Take 80% partials and let the rest run.", d: "Secure the trade, and let a small position capture more of the move." },
  { t: "Wait for confirmation/closure.", d: "Waiting for confirmation makes the trade work in my favor more often." },
  { t: "Wait for the next playbook setup.", d: "After a loss: not revenge, not random entries, not oversized." },
  { t: "Place stops below zones, not just candles.", d: "The stop belongs around the invalidation zone." },
  { t: "Do not trade gut feeling.", d: "If I can't explain setup, risk, invalidation, and reason — I don't trade it." },
];
// Each question is either "yesno" (a definite Yes/No the plan requires) or
// "text" (an open answer — including room to write out how you're feeling).
const CHECKLIST_GROUPS = [
  { id: "setup", label: "Setup", icon: "🧭", color: C.blue, items: [
    { id: "s1", type: "yesno", text: "Is this a valid playbook setup — not a random opportunity?" },
    { id: "s2", type: "text", text: "What's the relevant zone/level, and why should price react there?" },
    { id: "s3", type: "yesno", text: "Am I following my initial plan, and not changing it because of an impulse move?" },
    { id: "s4", type: "yesno", text: "Do I have the required confirmation/closure before entry?" },
  ]},
  { id: "risk", label: "Risk & Size", icon: "⚖️", color: C.yellow, items: [
    { id: "r1", type: "yesno", text: "Have I defined my invalidation and stop-loss before choosing position size?" },
    { id: "r2", type: "yesno", text: "Is the stop placed around the zone/invalidation — not simply behind a candle?" },
    { id: "r3", type: "yesno", text: "Is the position size within my planned risk?" },
    { id: "r4", type: "yesno", text: "Am I sizing up only because this is a true A+ setup — not because I feel greedy or overconfident?" },
  ]},
  { id: "mental", label: "Mental State", icon: "🧠", color: C.purple, items: [
    { id: "m1", type: "yesno", text: "Am I calm, patient, and following process?" },
    { id: "m2", type: "yesno", text: "Am I trying to recover a previous loss?" },
    { id: "m3", type: "yesno", text: "Am I chasing a missed move?" },
    { id: "m4", type: "yesno", text: "Am I trading on gut feeling without enough evidence?" },
    { id: "m5", type: "text", text: "How am I actually feeling right now? (write it out — anything on your mind)" },
  ]},
  { id: "mgmt", label: "Trade Management", icon: "🛠", color: C.accent2, items: [
    { id: "g1", type: "yesno", text: "Is there an HTF move that means I should give the trade room to develop?" },
    { id: "g2", type: "text", text: "Where will I take my 80% partial, and what happens to the rest?" },
    { id: "g3", type: "yesno", text: "Have I accepted that I may miss a move without chasing it?" },
  ]},
  { id: "commit", label: "Final Commitment", icon: "🤝", color: C.accent, items: [
    { id: "c1", type: "yesno", text: "Can I explain the setup, risk, invalidation, and reason for entry — without saying \"I just feel it\"?" },
    { id: "c2", type: "yesno", text: "Am I willing to accept the loss before I enter?" },
    { id: "c3", type: "text", text: "Anything else worth noting about this trade or how you're approaching it?" },
  ]},
];
const CHECKLIST_CARD_FIELDS = [
  { id: "instrument", label: "Instrument" },
  { id: "setupPlaybook", label: "Setup / Playbook" },
  { id: "htf", label: "HTF Direction / Context" },
  { id: "entryZone", label: "Entry Zone" },
  { id: "confirmation", label: "Confirmation" },
  { id: "stop", label: "Stop / Invalidation" },
  { id: "riskSize", label: "Risk / Position Size" },
  { id: "target", label: "Target / 80% Partial" },
  { id: "whyAPlus", label: "Why this is A+", full: true },
];
const CHECKLIST_ALL_ITEMS = CHECKLIST_GROUPS.flatMap(g => g.items);
function checklistCompletion(entry) {
  const answers = entry?.answers || {};
  const answered = CHECKLIST_ALL_ITEMS.filter(it => {
    const v = answers[it.id];
    return it.type === "yesno" ? (v === "Yes" || v === "No") : !!(v && String(v).trim());
  }).length;
  return { answered, total: CHECKLIST_ALL_ITEMS.length };
}
function hasChecklistEntry(entry) {
  if (!entry) return false;
  const { answered } = checklistCompletion(entry);
  const anyCard = entry.card && Object.values(entry.card).some(v => v && String(v).trim());
  return !!(answered || anyCard || entry.decision || entry.tradeId);
}
// Reverse lookup used by TradeDetail: given a tradeId, find every checklist
// entry (across all days) that was linked to it, most recent first.
function findChecklistEntriesForTrade(checklistEntries, tradeId) {
  if (!tradeId) return [];
  const out = [];
  Object.entries(checklistEntries || {}).forEach(([date, dayVal]) => {
    const arr = Array.isArray(dayVal) ? dayVal : (dayVal ? [dayVal] : []);
    arr.forEach(e => { if (e.tradeId === tradeId) out.push({ date, entry: e }); });
  });
  out.sort((a, b) => new Date(b.date) - new Date(a.date));
  return out;
}
// Normalizes whatever is stored for a day into an array of entries — always
// an array going forward, but tolerant of nothing being there yet.
function getDayEntries(checklistEntries, key) {
  const raw = checklistEntries?.[key];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}
function newChecklistEntry(tradeId = null) {
  return { id: `ce${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, tradeId, answers: {}, card: {}, decision: "" };
}

// Small trash button that, on click, drops open a compact confirm panel
// directly beneath itself (not a centered modal) — "Delete? Yes / Cancel"
// right where you clicked, inside the same entry card.
function DeleteEntryButton({ onConfirm, label = "Delete this entry?" }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <button onClick={() => setOpen(o => !o)} title="Delete this entry" style={{ background: "none", border: "none", color: C.red, fontSize: 16, cursor: "pointer", padding: "4px 6px" }}>🗑</button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 149 }} />
          <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, width: 190, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: 12, boxShadow: "0 12px 30px #000a", zIndex: 150 }}>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 10, lineHeight: 1.5 }}>{label} This cannot be undone.</div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn small variant="danger" onClick={() => { onConfirm(); setOpen(false); }} style={{ flex: 1, justifyContent: "center", padding: "6px 0" }}>Delete</Btn>
              <Btn small variant="ghost" onClick={() => setOpen(false)} style={{ flex: 1, justifyContent: "center", padding: "6px 0" }}>Cancel</Btn>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ChecklistYesNo({ value, onChange }) {
  return (
    <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
      <button onClick={() => onChange(value === "Yes" ? "" : "Yes")} style={{
        padding: "7px 16px", borderRadius: 8, fontSize: 12.5, fontWeight: 800, cursor: "pointer",
        border: `1.5px solid ${value === "Yes" ? C.accent : C.border}`,
        background: value === "Yes" ? C.accent : C.surfaceHigh, color: value === "Yes" ? "#001018" : C.textMuted,
      }}>Yes</button>
      <button onClick={() => onChange(value === "No" ? "" : "No")} style={{
        padding: "7px 16px", borderRadius: 8, fontSize: 12.5, fontWeight: 800, cursor: "pointer",
        border: `1.5px solid ${value === "No" ? C.red : C.border}`,
        background: value === "No" ? C.red : C.surfaceHigh, color: value === "No" ? "#fff" : C.textMuted,
      }}>No</button>
    </div>
  );
}

// Compact chip showing a linked trade's key facts, used both collapsed
// (in the entry header) and in the Past Entries popup. Tapping it opens the
// full TradeDetail overlay so you're instantly reminded which trade this
// whole checklist was for.
function LinkedTradeChip({ trade, onView, onUnlink }) {
  if (!trade) return null;
  const fees = parseFloat(trade.fees) || 0;
  const net = trade.pnl - fees;
  const col = outcomeColor(trade.outcome, net);
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 8, background: col + "14", border: `1px solid ${col}55`, borderRadius: 999, padding: "5px 6px 5px 12px" }}>
      <span style={{ fontSize: 12, fontWeight: 800, color: col }}>{trade.symbol}</span>
      <span style={{ fontSize: 11.5, color: C.textMuted }}>{trade.direction}</span>
      <span style={{ fontSize: 11.5, color: C.textDim }}>{fmtDate(trade.date)}</span>
      <span style={{ fontSize: 12, fontWeight: 800, color: col }}>{fmt$(net)}</span>
      {onView && (
        <button onClick={onView} title="Open this trade" style={{ background: col + "22", border: "none", borderRadius: 999, color: col, fontSize: 11, fontWeight: 800, padding: "4px 10px", cursor: "pointer" }}>View Trade →</button>
      )}
      {onUnlink && (
        <button onClick={onUnlink} title="Unlink trade" style={{ background: "none", border: "none", color: C.textDim, fontSize: 14, cursor: "pointer", padding: "0 2px" }}>×</button>
      )}
    </div>
  );
}

// Search + list picker for linking a checklist entry to one of your logged
// trades. Defaults to showing the most recent trades first; typing narrows
// by symbol/setup/direction so it's fast even with a long trade history.
function TradeLinkPicker({ trades, onPick, onClose }) {
  const [q, setQ] = useState("");
  const sorted = [...trades].sort((a, b) => new Date(b.date) - new Date(a.date));
  const filtered = q.trim()
    ? sorted.filter(t => [t.symbol, t.setup, t.direction, t.outcome].filter(Boolean).join(" ").toLowerCase().includes(q.toLowerCase()))
    : sorted;
  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 149 }} />
      <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, width: 300, maxWidth: "90vw", background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 10, boxShadow: "0 16px 40px #000a", zIndex: 150 }}>
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search by symbol, setup, direction…"
          style={{ width: "100%", boxSizing: "border-box", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "9px 11px", fontSize: 12.5, outline: "none", fontFamily: "inherit", marginBottom: 8 }} />
        <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
          {filtered.length === 0 && <div style={{ fontSize: 12.5, color: C.textDim, padding: "10px 4px", textAlign: "center" }}>No trades match.</div>}
          {filtered.slice(0, 40).map(t => {
            const fees = parseFloat(t.fees) || 0, net = t.pnl - fees, col = outcomeColor(t.outcome, net);
            return (
              <div key={t.id} onClick={() => onPick(t.id)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 8px", borderRadius: 8, cursor: "pointer" }}
                onMouseEnter={e => e.currentTarget.style.background = C.surfaceHigh} onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                <span style={{ width: 7, height: 7, borderRadius: "50%", background: col, flexShrink: 0 }} />
                <span style={{ fontSize: 12.5, fontWeight: 700, flexShrink: 0 }}>{t.symbol}</span>
                <span style={{ fontSize: 11, color: C.textDim, flexShrink: 0 }}>{t.direction}</span>
                <span style={{ fontSize: 11, color: C.textDim, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.setup || ""}</span>
                <span style={{ fontSize: 11, color: C.textDim, flexShrink: 0 }}>{fmtDate(t.date)}</span>
                <span style={{ fontSize: 12, fontWeight: 800, color: col, flexShrink: 0 }}>{fmt$(net)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

// One trade's checklist for the day — editable when it's today, read-only
// summary style reused for both the live "Today" tab and, in a slightly
// different shell, the Past Entries popup.
function ChecklistEntryEditor({ entry, index, trades, onChange, onDelete, onViewTrade, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const [pickerOpen, setPickerOpen] = useState(false);
  const answers = entry.answers || {};
  const card = entry.card || {};
  const decision = entry.decision || "";
  const linkedTrade = entry.tradeId ? trades.find(t => t.id === entry.tradeId) : null;

  const setAnswer = (id, value) => onChange({ answers: { ...answers, [id]: value } });
  const setCard = (id, value) => onChange({ card: { ...card, [id]: value } });
  const setDecision = (val) => onChange({ decision: decision === val ? "" : val });
  const setTradeId = (id) => { onChange({ tradeId: id }); setPickerOpen(false); };

  const { answered, total } = checklistCompletion(entry);

  return (
    <Card style={{ padding: 0, overflow: "visible" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "16px 20px", flexWrap: "wrap" }}>
        <div onClick={() => setOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", flex: 1, minWidth: 200 }}>
          <span style={{ color: C.textDim, fontSize: 13 }}>{open ? "▾" : "▸"}</span>
          <div style={{ fontWeight: 800, fontSize: 14 }}>Entry #{index + 1}</div>
          <Badge color={answered === total ? C.accent : C.yellow}>{answered}/{total}</Badge>
          {decision === "take" && <Badge color={C.accent}>✓ Took Trade</Badge>}
          {decision === "wait" && <Badge color={C.red}>⏸ Waited</Badge>}
        </div>
        <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 8 }}>
          {linkedTrade ? (
            <LinkedTradeChip trade={linkedTrade} onView={() => onViewTrade(linkedTrade.id)} onUnlink={() => setTradeId(null)} />
          ) : (
            <button onClick={() => setPickerOpen(o => !o)} style={{ background: C.surfaceHigh, border: `1.5px dashed ${C.border}`, borderRadius: 999, color: C.textMuted, fontSize: 12, fontWeight: 700, padding: "7px 14px", cursor: "pointer" }}>🔗 Link a Trade</button>
          )}
          {pickerOpen && <TradeLinkPicker trades={trades} onPick={setTradeId} onClose={() => setPickerOpen(false)} />}
          <DeleteEntryButton onConfirm={onDelete} label={`Delete Entry #${index + 1}?`} />
        </div>
      </div>

      {open && (
        <div style={{ padding: "0 20px 22px", display: "flex", flexDirection: "column", gap: 16 }}>
          {CHECKLIST_GROUPS.map(group => (
            <div key={group.id} style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <span style={{ fontSize: 16 }}>{group.icon}</span>
                <div style={{ fontWeight: 800, fontSize: 14, color: group.color }}>{group.label}</div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {group.items.map(item => (
                  <div key={item.id}>
                    {item.type === "yesno" ? (
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14 }}>
                        <span style={{ fontSize: 13.5, lineHeight: 1.5, color: C.text, flex: 1 }}>{item.text}</span>
                        <ChecklistYesNo value={answers[item.id] || ""} onChange={v => setAnswer(item.id, v)} />
                      </div>
                    ) : (
                      <div>
                        <div style={{ fontSize: 13.5, lineHeight: 1.5, color: C.text, marginBottom: 8 }}>{item.text}</div>
                        <JournalFieldTextarea value={answers[item.id]} onSave={v => setAnswer(item.id, v)} placeholder="Write your answer…" rows={3} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12, padding: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <span style={{ fontSize: 16 }}>🗂</span>
              <div><div style={{ fontWeight: 800, fontSize: 14 }}>Trade Card</div><div style={{ fontSize: 12, color: C.textDim }}>Fill this out before entering. If the answers are weak, wait.</div></div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
              {CHECKLIST_CARD_FIELDS.map(f => (
                <div key={f.id} style={{ gridColumn: f.full ? "1 / -1" : "auto" }}>
                  <div style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>{f.label}</div>
                  <JournalFieldInput value={card[f.id]} onSave={v => setCard(f.id, v)} placeholder={f.label} />
                </div>
              ))}
            </div>
            <div style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>Emotional State</div>
            <JournalFieldInput value={card.emotionalState} onSave={v => setCard("emotionalState", v)} placeholder="Calm / Anxious / Excited / Frustrated…" />

            <div style={{ marginTop: 18, marginBottom: 6, fontSize: 13, fontWeight: 700 }}>Final Decision</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <button onClick={() => setDecision("take")} style={segBtnStyle(decision === "take", C.accent, "#001018")}>✓ Take Trade</button>
              <button onClick={() => setDecision("wait")} style={segBtnStyle(decision === "wait", C.red, "#fff")}>⏸ Wait / No Trade</button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function ChecklistPage({ state, dispatch }) {
  const checklistEntries = state.checklistEntries || {};
  const [tab, setTab] = useState("today");
  const [month, setMonth] = useState(new Date());
  const [search, setSearch] = useState("");
  const [popupDate, setPopupDate] = useState(null);
  const [viewTradeId, setViewTradeId] = useState(null);
  const [rulesOpen, setRulesOpen] = useState(false);

  const today = new Date();
  const todayKey = dateKey(today);
  const todayEntries = getDayEntries(checklistEntries, todayKey);

  const patchEntry = (id, patch) => dispatch({ type: "UPDATE_CHECKLIST_ENTRY", date: todayKey, id, data: patch });
  const addEntry = () => dispatch({ type: "ADD_CHECKLIST_ENTRY", date: todayKey, entry: newChecklistEntry() });
  const deleteEntry = (date, id) => dispatch({ type: "DELETE_CHECKLIST_ENTRY", date, id });

  // If viewing a linked trade, show the full trade detail in place of the
  // page — same "overlay" pattern the Dashboard/Journal calendars use — so
  // opening a trade from a checklist entry instantly reminds you which
  // trade the whole checklist was written for.
  if (viewTradeId) {
    const trade = state.trades.find(t => t.id === viewTradeId);
    if (trade) return <TradeDetail trade={trade} state={state} dispatch={dispatch} onBack={() => setViewTradeId(null)} onSelectTrade={id => setViewTradeId(id)} />;
    setViewTradeId(null);
  }

  // ── Past Entries calendar grid ──
  const year = month.getFullYear(), mo = month.getMonth();
  const first = new Date(year, mo, 1), daysInMonth = new Date(year, mo + 1, 0).getDate();
  const leading = first.getDay();
  const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;
  const prevMonthDays = new Date(year, mo, 0).getDate();
  const cells = [];
  for (let i = 0; i < leading; i++) cells.push({ d: prevMonthDays - leading + 1 + i, inMonth: false, dateObj: new Date(year, mo - 1, prevMonthDays - leading + 1 + i) });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ d, inMonth: true, dateObj: new Date(year, mo, d) });
  let nextD = 1;
  while (cells.length < totalCells) { cells.push({ d: nextD, inMonth: false, dateObj: new Date(year, mo + 1, nextD) }); nextD++; }

  const dayHasAnyEntry = (k) => getDayEntries(checklistEntries, k).some(hasChecklistEntry);
  const matchesSearch = (k) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return getDayEntries(checklistEntries, k).some(e => {
      const trade = e.tradeId ? state.trades.find(t => t.id === e.tradeId) : null;
      const textAnswers = CHECKLIST_ALL_ITEMS.filter(it => it.type === "text").map(it => e.answers?.[it.id]);
      const hay = [...textAnswers, ...Object.values(e.card || {}), trade?.symbol, trade?.setup].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  };

  const popupEntries = popupDate ? getDayEntries(checklistEntries, dateKey(popupDate)).filter(hasChecklistEntry) : [];

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ display: "inline-flex", width: 44, height: 44, borderRadius: 12, background: C.accentDim, alignItems: "center", justifyContent: "center", marginBottom: 10 }}><NavIcon name="checklist" size={20} color={C.accent} /></div>
        <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: -1, color: C.accent, margin: 0 }}>Checklist</h1>
        <div style={{ fontSize: 13, color: C.textMuted, fontStyle: "italic", marginTop: 4 }}>"Process first. Risk second. Trade last."</div>
      </div>

      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, maxWidth: 420, margin: "0 auto", width: "100%" }}>
        {[["today", "☑️ Today's Checklist"], ["past", "📅 Past Entries"]].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ flex: 1, padding: "10px 12px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700,
            background: tab === id ? `linear-gradient(90deg, ${C.accent}, ${C.accent2}, #FFFFFF)` : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>

      {tab === "today" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 780, margin: "0 auto", width: "100%" }}>
          <Card style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", flexWrap: "wrap", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700 }}>📅 Today: {today.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</div>
            <Btn small onClick={addEntry}>+ New Trade Checklist</Btn>
          </Card>

          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div onClick={() => setRulesOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 12, padding: "16px 20px", cursor: "pointer" }}>
              <span style={{ fontSize: 18 }}>📖</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 15 }}>The 16 Rules — August Trading Lessons</div>
                <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Read before every trade — especially after a loss.</div>
              </div>
              <span style={{ color: C.textDim, fontSize: 13 }}>{rulesOpen ? "▴" : "▾"}</span>
            </div>
            {rulesOpen && (
              <div style={{ padding: "0 20px 20px", display: "flex", flexDirection: "column", gap: 10 }}>
                {AUGUST_RULES.map((r, i) => (
                  <div key={i} style={{ fontSize: 13, lineHeight: 1.5, paddingLeft: 14, borderLeft: `2px solid ${C.border}` }}>
                    <span style={{ fontWeight: 700, color: C.accent }}>{i + 1}. {r.t}</span>
                    <div style={{ color: C.textMuted, marginTop: 2 }}>{r.d}</div>
                  </div>
                ))}
                <div style={{ textAlign: "center", fontSize: 12.5, color: C.textDim, fontStyle: "italic", marginTop: 4 }}>"I do not need to catch every move. I need to execute my plan correctly."</div>
              </div>
            )}
          </Card>

          {todayEntries.length === 0 ? (
            <Card style={{ textAlign: "center", padding: 30 }}>
              <div style={{ fontSize: 26, marginBottom: 10 }}>☑️</div>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>No checklist started for today yet</div>
              <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 18 }}>Start one for your next trade — you can add another later if you take more than one trade today.</div>
              <Btn onClick={addEntry}>+ Start Checklist Entry</Btn>
            </Card>
          ) : (
            todayEntries.map((entry, i) => (
              <ChecklistEntryEditor key={entry.id} entry={entry} index={i} trades={state.trades}
                onChange={patch => patchEntry(entry.id, patch)} onDelete={() => deleteEntry(todayKey, entry.id)}
                onViewTrade={setViewTradeId} defaultOpen={todayEntries.length === 1} />
            ))
          )}
        </div>
      )}

      {tab === "past" && (
        <div style={{ maxWidth: 900, margin: "0 auto", width: "100%", display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
              <span style={{ fontSize: 16 }}>📅</span>
              <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>{month.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</h2>
              <button onClick={() => setMonth(new Date(year, mo - 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer" }}>‹</button>
              <button onClick={() => setMonth(new Date(year, mo + 1, 1))} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, width: 30, height: 30, cursor: "pointer" }}>›</button>
            </div>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search past checklists by keyword, symbol, or setup" style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 13, outline: "none", marginBottom: 16 }} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, marginBottom: 6 }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => <div key={d} style={{ textAlign: "center", fontSize: 12, color: C.textMuted, fontWeight: 700, padding: "6px 0" }}>{d}</div>)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
              {cells.map((c, i) => {
                const k = dateKey(c.dateObj);
                const dayEntries = c.inMonth ? getDayEntries(checklistEntries, k).filter(hasChecklistEntry) : [];
                const entryExists = dayEntries.length > 0;
                const isMatch = entryExists && matchesSearch(k);
                const isToday = c.dateObj.toDateString() === today.toDateString();
                return (
                  <div key={i} onClick={() => entryExists && isMatch && setPopupDate(c.dateObj)}
                    style={{ aspectRatio: "1", borderRadius: 10, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, position: "relative",
                      cursor: entryExists && isMatch ? "pointer" : "default", opacity: c.inMonth ? (search.trim() && entryExists && !isMatch ? 0.3 : 1) : 0.25,
                      background: entryExists ? C.accentDim : "transparent", border: isToday ? `2px solid ${C.purple}` : entryExists ? `1px solid ${C.accent}55` : `1px solid ${C.border}` }}>
                    <span style={{ fontSize: 14, fontWeight: isToday ? 800 : 600, color: isToday ? C.purple : C.text }}>{c.d}</span>
                    {entryExists && (
                      dayEntries.length > 1
                        ? <div style={{ fontSize: 9, fontWeight: 800, color: C.accent, background: C.accent + "22", borderRadius: 999, padding: "1px 6px" }}>{dayEntries.length}</div>
                        : <div style={{ width: 5, height: 5, borderRadius: "50%", background: C.accent }} />
                    )}
                  </div>
                );
              })}
            </div>
            <div style={{ textAlign: "center", fontSize: 12, color: C.textDim, marginTop: 14 }}>Click a highlighted day — days with more than one trade show the count</div>
          </Card>
        </div>
      )}

      {popupDate && popupEntries.length > 0 && (
        <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && setPopupDate(null)}>
          <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 26, width: "100%", maxWidth: 700, maxHeight: "88vh", overflowY: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
              <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>{popupDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</h2>
              <button onClick={() => setPopupDate(null)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
            </div>
            <div style={{ fontSize: 12.5, color: C.textDim, marginBottom: 18 }}>{popupEntries.length} checklist entr{popupEntries.length !== 1 ? "ies" : "y"} this day — expand each to review.</div>

            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {popupEntries.map((entry, i) => (
                <PastChecklistEntryView key={entry.id} entry={entry} index={i} trades={state.trades}
                  onViewTrade={id => { setPopupDate(null); setViewTradeId(id); }}
                  onDelete={() => deleteEntry(dateKey(popupDate), entry.id)}
                  defaultOpen={popupEntries.length === 1} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Read-only(ish) view of one past entry inside the Past Entries popup —
// same accordion pattern as the live editor, but rendering answers as text
// instead of editable controls, plus a delete-this-entry option.
// Read-only rendering of one entry's answers + trade card — shared by the
// Past Entries popup and the "linked checklist" card shown on TradeDetail.
function ChecklistAnswersReadout({ entry }) {
  const filledCardFields = CHECKLIST_CARD_FIELDS.filter(f => entry.card?.[f.id]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {CHECKLIST_GROUPS.map(group => {
        const answeredItems = group.items.filter(it => {
          const v = entry.answers?.[it.id];
          return it.type === "yesno" ? (v === "Yes" || v === "No") : !!(v && String(v).trim());
        });
        if (!answeredItems.length) return null;
        return (
          <div key={group.id}>
            <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>{group.icon} {group.label}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 4 }}>
              {answeredItems.map(it => (
                <div key={it.id}>
                  <div style={{ fontSize: 12, color: C.textDim, marginBottom: 3 }}>{it.text}</div>
                  {it.type === "yesno" ? (
                    <Badge color={entry.answers[it.id] === "Yes" ? C.accent : C.red}>{entry.answers[it.id]}</Badge>
                  ) : (
                    <div style={{ fontSize: 12.5, color: C.textMuted, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{entry.answers[it.id]}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {filledCardFields.length > 0 && (
        <div>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>🗂 Trade Card</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5, paddingLeft: 4 }}>
            {filledCardFields.map(f => (
              <div key={f.id} style={{ fontSize: 12 }}><span style={{ color: C.textDim }}>{f.label}: </span><span style={{ color: C.textMuted }}>{entry.card[f.id]}</span></div>
            ))}
            {entry.card?.emotionalState && <div style={{ fontSize: 12 }}><span style={{ color: C.textDim }}>Emotional State: </span><span style={{ color: C.textMuted }}>{entry.card.emotionalState}</span></div>}
          </div>
        </div>
      )}
    </div>
  );
}

function PastChecklistEntryView({ entry, index, trades, onViewTrade, onDelete, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const { answered, total } = checklistCompletion(entry);
  const decisionLabel = entry.decision === "take" ? "✓ Took the Trade" : entry.decision === "wait" ? "⏸ Waited / No Trade" : "";
  const linkedTrade = entry.tradeId ? trades.find(t => t.id === entry.tradeId) : null;

  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", flexWrap: "wrap" }}>
        <div onClick={() => setOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", flex: 1, minWidth: 160 }}>
          <span style={{ color: C.textDim, fontSize: 13 }}>{open ? "▾" : "▸"}</span>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>Entry #{index + 1}</div>
          <Badge color={answered === total ? C.accent : C.yellow}>{answered}/{total}</Badge>
          {decisionLabel && <Badge color={entry.decision === "take" ? C.accent : C.red}>{decisionLabel}</Badge>}
        </div>
        {linkedTrade && <LinkedTradeChip trade={linkedTrade} onView={() => onViewTrade(linkedTrade.id)} />}
        <DeleteEntryButton onConfirm={onDelete} label={`Delete Entry #${index + 1}?`} />
      </div>
      {open && <div style={{ padding: "0 16px 16px" }}><ChecklistAnswersReadout entry={entry} /></div>}
    </div>
  );
}

// Shown on TradeDetail: every checklist entry that links to this specific
// trade, so opening a trade instantly reminds you what you answered before
// taking it.
function TradeLinkedChecklistView({ date, entry, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const { answered, total } = checklistCompletion(entry);
  const decisionLabel = entry.decision === "take" ? "✓ Took the Trade" : entry.decision === "wait" ? "⏸ Waited / No Trade" : "";
  const dateLabel = new Date(date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden" }}>
      <div onClick={() => setOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", cursor: "pointer", flexWrap: "wrap" }}>
        <span style={{ color: C.textDim, fontSize: 13 }}>{open ? "▾" : "▸"}</span>
        <div style={{ fontWeight: 700, fontSize: 13.5, flex: 1, minWidth: 140 }}>📅 {dateLabel}</div>
        <Badge color={answered === total ? C.accent : C.yellow}>{answered}/{total} answered</Badge>
        {decisionLabel && <Badge color={entry.decision === "take" ? C.accent : C.red}>{decisionLabel}</Badge>}
      </div>
      {open && <div style={{ padding: "0 16px 16px" }}><ChecklistAnswersReadout entry={entry} /></div>}
    </div>
  );
}

// ─── helpers for TradeDetail ──────────────────────────────────────────────────
function holdMinutes(t) {
  if (!t.openTime || !t.closeTime) return null;
  const [oh, om] = t.openTime.split(":").map(Number), [ch, cm] = t.closeTime.split(":").map(Number);
  let mins = (ch * 60 + cm) - (oh * 60 + om);
  if (mins < 0) mins += 24 * 60;
  return mins;
}
function fmtMin(m) { if (m == null) return "—"; const h = Math.floor(m / 60), r = m % 60; return h ? `${h}h ${r}m` : `${r}m`; }

function contextBucket(trades, field, value) {
  const ts = trades.filter(t => t[field] === value);
  if (!ts.length) return null;
  const s = calcStats(ts);
  return { count: ts.length, winRate: s.winRate, avgPnl: ts.reduce((a, t) => a + t.pnl, 0) / ts.length, netPnl: s.netPnl };
}

// ─── TRADE DETAIL ────────────────────────────────────────────────────────────
function TradeDetail({ trade, state, dispatch, onBack, onSelectTrade, setPage }) {
  const { trades, activeAccount } = state;
  const hasStructuredNotes = !!(trade.noteIdea || trade.noteEmotion || trade.noteResult);
  const [noteIdea, setNoteIdea] = useState(trade.noteIdea || (!hasStructuredNotes ? trade.notes || "" : ""));
  const [noteEmotion, setNoteEmotion] = useState(trade.noteEmotion || "");
  const [noteResult, setNoteResult] = useState(trade.noteResult || "");
  const [editNotes, setEditNotes] = useState(false);
  const [shareStep, setShareStep] = useState(null); // null | "choose" | "frame" | "link" | "result"
  const [sharePngUrl, setSharePngUrl] = useState(null);
  const closeShare = () => { setShareStep(null); if (sharePngUrl) { URL.revokeObjectURL(sharePngUrl); setSharePngUrl(null); } };
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [hoverSimilarId, setHoverSimilarId] = useState(null);
  const [checklistPopupOpen, setChecklistPopupOpen] = useState(false);
  const saveNotes = () => {
    const combinedNotes = [
      noteIdea && `💡 Trade Idea / Plan\n${noteIdea}`,
      noteEmotion && `❤️ Feelings & Emotions\n${noteEmotion}`,
      noteResult && `📝 Result & Takeaways\n${noteResult}`,
    ].filter(Boolean).join("\n\n");
    dispatch({ type: "UPDATE_TRADE", id: trade.id, data: { noteIdea, noteEmotion, noteResult, notes: combinedNotes } });
    setEditNotes(false);
  };
  const col = outcomeColor(trade.outcome, trade.pnl);
  const pool = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const poolStats = calcStats(pool);
  const mins = holdMinutes(trade);
  const avgMins = (() => { const withMins = pool.map(holdMinutes).filter(m => m != null); return withMins.length ? withMins.reduce((a, b) => a + b, 0) / withMins.length : null; })();
  const beatPct = pool.length > 1 ? Math.round((pool.filter(t => t.pnl < trade.pnl).length / (pool.length - 1)) * 100) : 0;
  const bestTrade = pool.length ? Math.max(...pool.map(t => t.pnl)) : 0;

  const strategy = state.strategies.find(s => s.name === trade.setup);
  const strategyTrades = pool.filter(t => t.setup === trade.setup);
  const strategyStats = calcStats(strategyTrades);

  const tfCtx = contextBucket(pool, "timeframe", trade.timeframe);
  const sessCtx = contextBucket(pool, "session", trade.session);
  const trendCtx = contextBucket(pool, "trendBias", trade.trendBias);

  const moodGroups = groupBreakdown(pool, "mood").sort((a, b) => b.count - a.count).slice(0, 5);

  const similar = pool.filter(t => t.id !== trade.id && (t.setup === trade.setup || t.symbol === trade.symbol)).sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 5);

  // Trade Quality heuristic (transparent, derived from real fields you log)
  const exitScore = trade.exitBehavior === "Planned" ? 100 : trade.exitBehavior === "Late" ? 60 : trade.exitBehavior === "Early" ? 70 : 75;
  const mindsetScore = trade.mood === "Focus" || trade.mood === "Focused" || trade.mood === "Confident" || trade.mood === "Patient" ? 100 : trade.mood === "Neutral" ? 75 : 45;
  const detachScore = trade.postTradeState === "Detached" ? 100 : trade.postTradeState === "Neutral" ? 70 : 40;
  const riskScore = trade.risk === "Low Risk" ? 100 : trade.risk === "Normal Risk" ? 80 : 55;
  const quality = Math.round(exitScore * 0.35 + mindsetScore * 0.30 + detachScore * 0.20 + riskScore * 0.15);
  const qualityLabel = quality >= 90 ? "Excellent" : quality >= 75 ? "Good" : quality >= 55 ? "Fair" : "Needs Work";

  const fees = parseFloat(trade.fees) || 0;
  const grossPnl = trade.pnl;
  const netPnl = grossPnl - fees;
  const linkedChecklists = findChecklistEntriesForTrade(state.checklistEntries, trade.id);

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 24 }}>
      {lightboxIndex !== null && <ImageLightbox images={(trade.screenshots || []).map(s => s.url)} labels={(trade.screenshots || []).map(s => s.timeframe)} index={lightboxIndex} onClose={() => setLightboxIndex(null)} onNavigate={setLightboxIndex} />}
      {shareStep === "choose" && (
        <ShareChooserModal
          trade={trade}
          onClose={closeShare}
          onPickImage={() => setShareStep("frame")}
          onPickLink={() => setShareStep("link")}
        />
      )}
      {shareStep === "frame" && (
        <FrameChartModal
          trade={trade}
          onCancel={() => setShareStep("choose")}
          onConfirm={async (frame) => {
            const blob = await renderShareCardPNG(trade, frame.screenshotUrl, frame);
            if (sharePngUrl) URL.revokeObjectURL(sharePngUrl);
            setSharePngUrl(URL.createObjectURL(blob));
            setShareStep("result");
          }}
        />
      )}
      {shareStep === "result" && sharePngUrl && (
        <ShareCardResultModal trade={trade} pngUrl={sharePngUrl} onBack={() => setShareStep("frame")} onClose={closeShare} />
      )}
      {shareStep === "link" && (
        <ShareStepChrome icon={<LinkIcon />} iconColor={C.blue} title="Shareable Link" subtitle="Anyone with this link can view your trade — no account needed." onClose={closeShare} maxWidth={460}>
          <ShareLinkBox trade={trade} />
          <div style={{ marginTop: 16, padding: 14, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12 }}>
            <SectionLabel>Trade Summary</SectionLabel>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[["Symbol", trade.symbol], ["Direction", trade.direction], ["P&L", fmt$(trade.pnl)], ["Pips", trade.pips ? `${trade.pips > 0 ? "+" : ""}${trade.pips}` : "—"], ["Outcome", trade.outcome], ["Setup", trade.setup || "—"]].map(([k, v]) => (
                <div key={k}><span style={{ fontSize: 11, color: C.textDim }}>{k}: </span><span style={{ fontSize: 12, fontWeight: 600 }}>{v}</span></div>
              ))}
            </div>
          </div>
        </ShareStepChrome>
      )}

      {checklistPopupOpen && (
        <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && setChecklistPopupOpen(false)}>
          <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 26, width: "100%", maxWidth: 640, maxHeight: "85vh", overflowY: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
              <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1, display: "flex", alignItems: "center", gap: 8 }}>☑️ Pre-Trade Checklist</h2>
              <button onClick={() => setChecklistPopupOpen(false)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
            </div>
            <div style={{ fontSize: 12.5, color: C.textDim, marginBottom: 18 }}>{trade.symbol} · {trade.direction} · {fmtDate(trade.date)}</div>
            {linkedChecklists.length === 0 ? (
              <div style={{ textAlign: "center", padding: "26px 10px" }}>
                <div style={{ fontSize: 26, marginBottom: 10 }}>☑️</div>
                <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>No checklist linked to this trade</div>
                <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 18 }}>Go to the Checklist page and use "🔗 Link a Trade" on an entry to connect it here.</div>
                {setPage && <Btn onClick={() => { setChecklistPopupOpen(false); setPage("checklist"); }}>Go to Checklist →</Btn>}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {linkedChecklists.map(({ date, entry }) => (
                  <TradeLinkedChecklistView key={entry.id} date={date} entry={entry} defaultOpen={linkedChecklists.length === 1} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <Btn small variant="gradient" onClick={onBack}>← Back to Trades</Btn>
        <div style={{ flex: 1 }} />
        <Btn small variant="ghost" onClick={() => setShareStep("choose")}>🔗 Share</Btn>
        <Btn small variant="ghost" onClick={() => setChecklistPopupOpen(true)}>☑️ Checklist{linkedChecklists.length > 0 ? ` (${linkedChecklists.length})` : ""}</Btn>
        <Btn small variant="ghost" onClick={() => dispatch({ type: "OPEN_MODAL", modal: { type: "add_trade", trade } })}>✏️ Edit</Btn>
        <CopyToAccountMenu trade={trade} state={state} dispatch={dispatch} />
        <Btn small variant="danger" onClick={() => setShowDeleteConfirm(true)}>Delete</Btn>
      </div>

      {showDeleteConfirm && (
        <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setShowDeleteConfirm(false)}>
          <div className="fade-in" onClick={e => e.stopPropagation()} style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 24, width: "100%", maxWidth: 380 }}>
            <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 10 }}>Delete this trade?</div>
            <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 20, lineHeight: 1.6 }}>
              Delete <b>{trade.symbol}</b> from {fmtDate(trade.date)}? This cannot be undone.
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <Btn small variant="danger" onClick={() => { dispatch({ type: "DELETE_TRADE", id: trade.id }); onBack(); }} style={{ flex: 1, justifyContent: "center" }}>Yes, Delete</Btn>
              <Btn small variant="ghost" onClick={() => setShowDeleteConfirm(false)} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
            </div>
          </div>
        </div>
      )}

      {/* Stat strip */}
      <Card style={{ marginBottom: 16, padding: "16px 20px" }}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14 }}>{fmtDate(trade.date)} · {trade.symbol}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 14 }}>
          {[
            ["NET P&L", fmtPnlMode(trade, netPnl), netPnl >= 0 ? C.accent : C.red],
            ["SIDE", trade.direction.toUpperCase(), trade.direction === "Long" ? C.accent : C.red],
            ["LOTS", trade.size, C.text],
            ["PIPS", trade.pips ? `${trade.pips > 0 ? "+" : ""}${trade.pips}` : "—", trade.pips > 0 ? C.accent : trade.pips < 0 ? C.red : C.text],
            ["ENTRY", trade.entry ? `$${trade.entry.toLocaleString()}` : "—", C.text],
            ["EXIT", trade.exit ? `$${trade.exit.toLocaleString()}` : "—", C.text],
            ["OPEN TIME", trade.openTime || "—", C.text],
            ["CLOSE TIME", trade.closeTime || "—", C.text],
          ].map(([l, v, c]) => (
            <div key={l}>
              <div style={{ fontSize: 9, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 4 }}>{l}</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: c }}>{v}</div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 12, fontSize: 11, color: C.textDim }}>
          GROSS P&L <span style={{ color: grossPnl >= 0 ? C.accent : C.red, fontWeight: 700, fontFamily: "'Inter',sans-serif" }}>{fmtPnlMode(trade, grossPnl)}</span>
          {" · "}TOTAL CHARGES <span style={{ color: C.red, fontWeight: 700, fontFamily: "'Inter',sans-serif" }}>${fees.toFixed(2)}</span>
          {mins != null && <span> · HOLD TIME <span style={{ color: C.text, fontWeight: 700 }}>{fmtMin(mins)}</span></span>}
        </div>
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 16, alignItems: "start" }}>
        {/* LEFT COLUMN */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <div style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>Chart</div>
              <Btn small variant="ghost" onClick={() => dispatch({ type: "OPEN_MODAL", modal: { type: "add_trade", trade } })}>+ Add</Btn>
            </div>
            {trade.screenshots?.length > 0 ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
                {trade.screenshots.map((s, i) => (
                  <div key={s.id} style={{ position: "relative" }}>
                    <ShotImg s={s} alt={s.name}
                      style={{ width: "100%", borderRadius: 8, border: `1px solid ${C.border}`, display: "block", cursor: "zoom-in" }}
                      onClick={() => setLightboxIndex(i)} />
                    {s.linkUrl && <a href={s.linkUrl} target="_blank" rel="noopener noreferrer" title="Open on TradingView" onClick={e => e.stopPropagation()} style={{ position: "absolute", top: 6, right: 6, background: "#000b", color: "#fff", borderRadius: 6, fontSize: 10.5, fontWeight: 800, padding: "3px 8px", textDecoration: "none" }}>Open ↗</a>}
                    {s.timeframe && <div style={{ position: "absolute", bottom: 6, left: 6, background: "#000c", color: "#fff", fontSize: 10.5, fontWeight: 800, padding: "3px 8px", borderRadius: 6 }}>{s.timeframe}</div>}
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ border: `1px dashed ${C.border}`, borderRadius: 10, padding: "50px 20px", textAlign: "center" }}>
                <div style={{ fontSize: 26, marginBottom: 10, opacity: 0.5 }}>🖼️</div>
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>No chart screenshot for this trade</div>
                <div style={{ fontSize: 12, color: C.textDim }}>Add one by editing the trade</div>
              </div>
            )}
          </Card>

          {/* Behavior Insights */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14, display: "flex", alignItems: "center", gap: 7 }}>🧠 Behavior Insights</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
              <div style={{ background: C.bg, borderRadius: 10, padding: 12 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 8 }}>PRE-TRADE EMOTION</div>
                <Badge color={C.accent}>{trade.mood}</Badge>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 12 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 8 }}>POST-TRADE EMOTION</div>
                <Badge color={trade.postEmotion ? postEmotionColor(trade.postEmotion) : C.textMuted}>{trade.postEmotion || "—"}</Badge>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 12 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 8 }}>POST-TRADE STATE</div>
                <Badge color={trade.postTradeState === "Detached" ? C.accent : trade.postTradeState === "Attached" ? C.red : C.yellow}>{trade.postTradeState || "—"}</Badge>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 12 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 8 }}>EXIT BEHAVIOR</div>
                <Badge color={trade.exitBehavior === "Planned" ? C.accent : C.yellow}>{trade.exitBehavior || "—"}</Badge>
              </div>
            </div>
          </Card>

          {/* Trade Quality Score */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>Trade Quality Score</div>
            <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
              <ProgressRing pct={quality} size={96} color={quality >= 75 ? C.accent : quality >= 55 ? C.yellow : C.red} label={<div style={{ textAlign: "center" }}><div style={{ fontSize: 22, fontWeight: 800 }}>{quality}</div></div>} />
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
                {[["Exit Discipline", exitScore, 35], ["Mindset", mindsetScore, 30], ["Detachment", detachScore, 20], ["Risk Discipline", riskScore, 15]].map(([label, score, weight]) => (
                  <div key={label}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
                      <span style={{ color: C.textMuted }}>{label} <span style={{ color: C.textDim }}>· {weight}% of score</span></span>
                      <span style={{ fontWeight: 700 }}>{score}%</span>
                    </div>
                    <div style={{ height: 5, borderRadius: 3, background: C.border, overflow: "hidden" }}><div style={{ width: `${score}%`, height: "100%", background: score >= 75 ? C.accent : score >= 55 ? C.yellow : C.red }} /></div>
                  </div>
                ))}
              </div>
            </div>
            <div style={{ textAlign: "center", marginTop: 4, fontSize: 12, color: C.textDim }}>{qualityLabel}</div>
          </Card>

          {/* Trade Context */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14, display: "flex", alignItems: "center", gap: 7 }}>🕐 Trade Context</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
              {[["⏱", "TIME FRAME", trade.timeframe, tfCtx], ["🌐", "SESSION", trade.session, sessCtx], ["📈", "TREND ALIGNMENT", trade.trendBias, trendCtx]].map(([icon, label, value, ctx]) => (
                <div key={label} style={{ background: C.bg, borderRadius: 10, padding: 12 }}>
                  <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, marginBottom: 4 }}>{icon} {label}</div>
                  <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>{value || "—"}</div>
                  {ctx ? (
                    <>
                      <div style={{ fontSize: 11, color: C.textDim, marginBottom: 6 }}>Across {ctx.count} trades</div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 6 }}>
                        <span style={{ color: C.textMuted }}>Win Rate <b style={{ color: C.text }}>{ctx.winRate.toFixed(0)}%</b></span>
                        <span style={{ color: C.textMuted }}>Net <b style={{ color: ctx.netPnl >= 0 ? C.accent : C.red }}>{fmt$(ctx.netPnl)}</b></span>
                      </div>
                      <div style={{ height: 4, borderRadius: 2, background: C.border, overflow: "hidden" }}><div style={{ width: `${Math.min(100, ctx.winRate)}%`, height: "100%", background: C.accent }} /></div>
                    </>
                  ) : <div style={{ fontSize: 11, color: C.textDim }}>No comparison data yet</div>}
                </div>
              ))}
            </div>
          </Card>

          {/* Similar Trades */}
          {similar.length > 0 && (
            <Card>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 12, display: "flex", alignItems: "center", gap: 7 }}>🗂 Similar Trades</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {similar.map(t => (
                  <div key={t.id} onClick={() => onSelectTrade(t.id)}
                    onMouseEnter={() => setHoverSimilarId(t.id)} onMouseLeave={() => setHoverSimilarId(null)}
                    style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", background: hoverSimilarId === t.id ? C.surfaceHigh : C.bg, borderRadius: 9, cursor: "pointer", border: `1px solid ${hoverSimilarId === t.id ? C.accent : "transparent"}`, transition: "background 0.12s, border-color 0.12s" }}>
                    <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
                    <div style={{ flex: 1, fontSize: 13 }}><b>{t.symbol}</b> <span style={{ color: C.textMuted }}>· {fmtDate(t.date)} · {t.setup}</span></div>
                    {hoverSimilarId === t.id ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
                    ) : (
                      <div className="mono" style={{ fontWeight: 700, color: outcomeColor(t.outcome, t.pnl) }}>{fmt$(t.pnl)}</div>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>

        {/* RIGHT COLUMN */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 7 }}>📝 Notes</div>
              {!editNotes && <Btn small variant="ghost" onClick={() => setEditNotes(true)}>{hasStructuredNotes || trade.notes ? "Edit" : "+ Add"}</Btn>}
            </div>
            {editNotes ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6 }}>💡 Trade Idea / Plan</div>
                  <textarea value={noteIdea} onChange={e => setNoteIdea(e.target.value)} rows={3} style={{ background: C.surfaceHigh, border: `1px solid ${C.accent}`, borderRadius: 8, color: C.text, padding: 12, fontSize: 13, resize: "vertical", outline: "none", fontFamily: "inherit", width: "100%" }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6 }}>❤️ Feelings & Emotions</div>
                  <textarea value={noteEmotion} onChange={e => setNoteEmotion(e.target.value)} rows={3} style={{ background: C.surfaceHigh, border: `1px solid ${C.accent}`, borderRadius: 8, color: C.text, padding: 12, fontSize: 13, resize: "vertical", outline: "none", fontFamily: "inherit", width: "100%" }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 6 }}>📝 Result & Takeaways</div>
                  <textarea value={noteResult} onChange={e => setNoteResult(e.target.value)} rows={3} style={{ background: C.surfaceHigh, border: `1px solid ${C.accent}`, borderRadius: 8, color: C.text, padding: 12, fontSize: 13, resize: "vertical", outline: "none", fontFamily: "inherit", width: "100%" }} />
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <Btn small onClick={saveNotes}>Save</Btn>
                  <Btn small variant="ghost" onClick={() => { setNoteIdea(trade.noteIdea || (!hasStructuredNotes ? trade.notes || "" : "")); setNoteEmotion(trade.noteEmotion || ""); setNoteResult(trade.noteResult || ""); setEditNotes(false); }}>Cancel</Btn>
                </div>
              </div>
            ) : hasStructuredNotes ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {trade.noteIdea && <div><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>💡 Trade Idea / Plan</div><div style={{ fontSize: 13, color: C.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteIdea}</div></div>}
                {trade.noteEmotion && <div><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>❤️ Feelings & Emotions</div><div style={{ fontSize: 13, color: C.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteEmotion}</div></div>}
                {trade.noteResult && <div><div style={{ fontSize: 11, fontWeight: 700, color: C.textDim, marginBottom: 4 }}>📝 Result & Takeaways</div><div style={{ fontSize: 13, color: C.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.noteResult}</div></div>}
              </div>
            ) : trade.notes ? (
              <div style={{ fontSize: 13, color: C.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{trade.notes}</div>
            ) : <div style={{ fontSize: 13, color: C.textDim }}>Click + Add to start writing…</div>}
          </Card>

          {/* Playbook Setup */}
          <Card>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <div style={{ flex: 1, fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 7 }}>🏷 Playbook Setup</div>
            </div>
            {trade.setup ? (
              <>
                <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
                  <Badge color={strategy?.color || C.blue}>{trade.setup}</Badge>
                  <div style={{ flex: 1 }} />
                  <span style={{ fontSize: 11, color: C.textDim }}>{strategyTrades.length} trades</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
                  <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Win Rate</div><div className="mono" style={{ fontWeight: 700, fontSize: 14 }}>{strategyStats.winRate.toFixed(0)}%</div></div>
                  <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Net P&L</div><div className="mono" style={{ fontWeight: 700, fontSize: 14, color: strategyStats.netPnl >= 0 ? C.accent : C.red }}>{fmt$(strategyStats.netPnl)}</div></div>
                  <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Profit Factor</div><div className="mono" style={{ fontWeight: 700, fontSize: 14 }}>{strategyStats.profitFactor >= 99 ? "∞" : strategyStats.profitFactor.toFixed(2)}</div></div>
                </div>
                <Btn onClick={() => setPage && setPage("strategies")} style={{ width: "100%", justifyContent: "center" }}>See more in Playbook →</Btn>
              </>
            ) : <div style={{ fontSize: 12, color: C.textDim }}>No setup tagged for this trade.</div>}
          </Card>

          {/* vs Your Average */}
          <Card>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <div style={{ flex: 1, fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 7 }}>📊 vs. Your Average</div>
              <span style={{ fontSize: 11, color: C.textDim }}>{pool.length} trades</span>
            </div>
            <div style={{ background: C.bg, borderRadius: 10, padding: 12, marginBottom: 14 }}>
              <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 8 }}>🏆 This trade beat <b style={{ color: C.text }}>{beatPct}%</b> of your trades</div>
              <div style={{ height: 6, borderRadius: 3, background: C.border, overflow: "hidden" }}><div style={{ width: `${beatPct}%`, height: "100%", background: `linear-gradient(90deg, ${C.blue}, ${C.accent})` }} /></div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 10 }}>
              <span style={{ color: C.textMuted }}>Net P&L</span>
              <span><b style={{ color: col }}>{fmt$(netPnl)}</b> <span style={{ color: C.textDim, fontSize: 11 }}>avg {fmt$(poolStats.netPnl / (pool.length || 1))}</span></span>
            </div>
            {mins != null && avgMins != null && (
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 14 }}>
                <span style={{ color: C.textMuted }}>Hold Time</span>
                <span><b>{fmtMin(mins)}</b> <span style={{ color: C.textDim, fontSize: 11 }}>avg {fmtMin(Math.round(avgMins))}</span></span>
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Win Rate</div><div className="mono" style={{ fontWeight: 700, fontSize: 14 }}>{poolStats.winRate.toFixed(0)}%</div></div>
              <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Best Trade</div><div className="mono" style={{ fontWeight: 700, fontSize: 14, color: C.accent }}>{fmt$(bestTrade)}</div></div>
              <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Avg Win</div><div className="mono" style={{ fontWeight: 700, fontSize: 14, color: C.accent }}>{fmt$(poolStats.avgWin)}</div></div>
              <div style={{ background: C.bg, borderRadius: 8, padding: "8px 10px" }}><div style={{ fontSize: 9, color: C.textDim, marginBottom: 3, textTransform: "uppercase" }}>Avg Loss</div><div className="mono" style={{ fontWeight: 700, fontSize: 14, color: C.red }}>{fmt$(-poolStats.avgLoss)}</div></div>
            </div>
          </Card>

          {/* Performance by Emotion */}
          {moodGroups.length > 0 && (
            <Card>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 12, display: "flex", alignItems: "center", gap: 7 }}>🎭 Performance by Emotion</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {moodGroups.map(m => {
                  const mtrades = pool.filter(t => t.mood === m.label);
                  const mPnl = mtrades.reduce((a, t) => a + t.pnl, 0);
                  const isCurrent = m.label === trade.mood;
                  return (
                    <div key={m.label} style={{ background: isCurrent ? C.accentDim : C.bg, border: isCurrent ? `1px solid ${C.accent}55` : "1px solid transparent", borderRadius: 9, padding: 10 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>{m.label}</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: m.pct >= 50 ? C.accent : C.red }}>{m.pct}%</span>
                      </div>
                      <div style={{ height: 5, borderRadius: 3, background: C.border, overflow: "hidden", marginBottom: 5 }}><div style={{ width: `${m.pct}%`, height: "100%", background: m.pct >= 50 ? C.accent : C.red }} /></div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: C.textDim }}>
                        <span>{m.count} trades</span><span style={{ color: mPnl >= 0 ? C.accent : C.red }}>{fmt$(mPnl)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── PROGRESS RING ────────────────────────────────────────────────────────────
const ProgressRing = ({ pct, size = 64, color = C.accent, label }) => {
  const stroke = 6, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const dash = (Math.min(100, Math.max(0, pct)) / 100) * c;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={C.surfaceHigh} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeDasharray={`${dash} ${c - dash}`} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: size > 56 ? 15 : 12, fontWeight: 800, color: C.text }}>{label}</div>
    </div>
  );
};

// ─── BREAKDOWN GROUP (timeframe / session / risk / trend) ────────────────────
const BADGE_PALETTE = [C.blue, "#2dd4bf", C.yellow, "#9b6bff", C.red, C.accent];
function groupBreakdown(trades, field) {
  const groups = {};
  trades.forEach(t => { const k = t[field]; if (!k) return; (groups[k] = groups[k] || []).push(t); });
  return Object.entries(groups).map(([label, ts], i) => {
    const w = ts.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && t.pnl > 0)).length;
    const l = ts.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && t.pnl < 0)).length;
    const decided = w + l;
    return { label, w, l, pct: decided ? Math.round((w / decided) * 100) : 0, count: ts.length, color: BADGE_PALETTE[i % BADGE_PALETTE.length] };
  }).sort((a, b) => b.count - a.count);
}

const riskColor = (label) => label === "Low Risk" ? C.accent : label === "High Risk" ? C.red : C.yellow;

// ─── Target RR (planned risk:reward) ──────────────────────────────────────
// The R-multiple the trader was aiming for when they took the trade (set on
// entry, not derived from the outcome) — expressed as a plain number (0.6,
// 1, 2, 3…), not a "1:2" ratio. Kept as a fixed preset list — like `risk` —
// so trades group cleanly for analytics instead of fragmenting across
// free-typed decimals like "2" vs "2.0", with a "Custom…" escape hatch below
// for anything off the list.
const RR_TARGETS = ["0.5", "1", "1.5", "2", "2.5", "3", "4", "5"];
const rrColor = (label) => {
  const i = RR_TARGETS.indexOf(label);
  const palette = [C.textMuted, C.yellow, C.blue, "#2dd4bf", C.accent, "#9b6bff", "#ff8a3d", "#ff6b9d"];
  return palette[i] ?? hashColor(label);
};
const RR_CUSTOM_SENTINEL = "__custom_rr__";
// Target RR field: presets by default (so trades still group cleanly for
// analytics), but with a "Custom…" escape hatch for RR values that don't fit
// the fixed list — the typed value is stored in the same `targetRR` field, so
// everything downstream (badges, breakdowns, sorting) just treats it as an RR
// label it doesn't recognize (rrColor already falls back to hashColor there).
function RRTargetField({ value, onChange }) {
  const isCustomValue = !!value && !RR_TARGETS.includes(value);
  const [customMode, setCustomMode] = useState(isCustomValue);

  if (customMode) {
    return (
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>Target RR</span>
          <span style={{ background: C.accentDim, color: C.accent, fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 20, letterSpacing: 0.4 }}>NEW!</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            type="number"
            step="0.1"
            inputMode="decimal"
            value={value || ""}
            onChange={e => onChange(e.target.value)}
            placeholder="Type your RR (e.g. 0.6)"
            autoFocus
            style={{ ...modalInputStyle, flex: 1, minWidth: 0, fontWeight: 700, color: value ? rrColor(value) : C.textDim }}
          />
          <button
            type="button"
            onClick={() => { setCustomMode(false); onChange(""); }}
            style={{ flexShrink: 0, background: "none", border: `1.5px solid ${C.border}`, borderRadius: 10, color: C.textMuted, padding: "0 14px", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
          >
            Presets
          </button>
        </div>
      </div>
    );
  }

  return (
    <ModalSelect
      label="Target RR"
      badge="NEW!"
      value={value}
      onChange={v => (v === RR_CUSTOM_SENTINEL ? setCustomMode(true) : onChange(v))}
      options={[...RR_TARGETS, { value: RR_CUSTOM_SENTINEL, label: "Custom…" }]}
      valueColor={rrColor(value)}
      placeholder="RR you were targeting (e.g. 2)"
    />
  );
}

function BreakdownSection({ icon, title, items, colorFn }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, 3);
  if (!items.length) return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase" }}><span>{icon}</span>{title}</div>
        {items.length > 3 && <button onClick={() => setExpanded(e => !e)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 11, cursor: "pointer" }}>{expanded ? "Show less ‹" : "See more ›"}</button>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(shown.length, 3)}, 1fr)`, gap: 8 }}>
        {shown.map((it, i) => (
          <div key={i} style={{ background: C.surfaceHigh, borderRadius: 9, padding: "9px 10px", textAlign: "center" }}>
            <span style={{ display: "inline-block", background: (colorFn ? colorFn(it.label) : it.color) + "22", color: colorFn ? colorFn(it.label) : it.color, border: `1px solid ${(colorFn ? colorFn(it.label) : it.color)}55`, borderRadius: 6, padding: "2px 9px", fontSize: 11, fontWeight: 700, marginBottom: 6 }}>{it.label}</span>
            <div className="mono" style={{ fontSize: 15, fontWeight: 800, color: it.pct >= 50 ? C.accent : C.red }}>{it.pct}%</div>
            <div style={{ fontSize: 10, color: C.textDim }}>{it.w}W / {it.l}L</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── PLAYBOOK DETAIL MODAL HELPERS ────────────────────────────────────────────
// Groups a setup's trades by an arbitrary field (timeframe / session / risk)
// and computes full calcStats() per group, for the Playbook detail modal's
// per-dimension tabs.
function groupedStatsBreakdown(trades, field) {
  const groups = {};
  trades.forEach(t => { const k = t[field]; if (!k) return; (groups[k] = groups[k] || []).push(t); });
  const rows = Object.entries(groups).map(([label, ts]) => ({ label, trades: ts, stats: calcStats(ts) }));
  if (field === "targetRR") return rows.sort((a, b) => RR_TARGETS.indexOf(a.label) - RR_TARGETS.indexOf(b.label));
  return rows.sort((a, b) => b.trades.length - a.trades.length);
}

function PlaybookStatBlock({ stats, count }) {
  return (
    <>
      <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 12 }}>
        <StatCard label="Win Rate" value={`${stats.winRate.toFixed(1)}%`} color={stats.winRate >= 50 ? C.accent : C.text} />
        <StatCard label="Net P&L" value={fmt$(stats.netPnl)} color={stats.netPnl >= 0 ? C.accent : C.red} />
        <StatCard label="Profit Factor" value={stats.profitFactor >= 99 ? "∞" : stats.profitFactor.toFixed(2)} />
        <StatCard label="Total Trades" value={count} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
        <Card style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: C.accent, fontWeight: 700, fontSize: 13, marginBottom: 12 }}>↗ Winners</div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 8 }}><span style={{ color: C.textMuted }}>Count</span><b>{stats.wins}</b></div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span style={{ color: C.textMuted }}>Avg Win</span><b className="mono" style={{ color: C.accent }}>{fmt$(stats.avgWin)}</b></div>
        </Card>
        <Card style={{ padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: C.red, fontWeight: 700, fontSize: 13, marginBottom: 12 }}>↘ Losers</div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 8 }}><span style={{ color: C.textMuted }}>Count</span><b>{stats.losses}</b></div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span style={{ color: C.textMuted }}>Avg Loss</span><b className="mono" style={{ color: C.red }}>{fmt$(-stats.avgLoss)}</b></div>
        </Card>
      </div>
      <Card style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 13, color: C.textMuted, fontWeight: 600 }}>Expectancy</span>
        <span className="mono" style={{ fontSize: 18, fontWeight: 800, color: stats.expectancy >= 0 ? C.accent : C.red }}>{fmt$(stats.expectancy)}</span>
      </Card>
    </>
  );
}

function PlaybookGroupedTab({ trades, field }) {
  const groups = groupedStatsBreakdown(trades, field);
  if (!groups.length) return <div style={{ padding: "34px 0", textAlign: "center", color: C.textDim, fontSize: 13 }}>No trades with this field logged yet.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 26 }}>
      {groups.map(g => (
        <div key={g.label}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
            <Badge color={C.blue}>{g.label}</Badge>
            <span style={{ fontSize: 12, color: C.textDim }}>{g.trades.length} trade{g.trades.length !== 1 ? "s" : ""}</span>
          </div>
          <PlaybookStatBlock stats={g.stats} count={g.trades.length} />
        </div>
      ))}
    </div>
  );
}

// One editable rule/criteria list (Entry Criteria / Exit Criteria / Market
// Conditions) used inside the Playbook edit form.
function CriteriaListEditor({ label, color, items, onChange }) {
  const update = (i, v) => onChange(items.map((it, j) => j === i ? v : it));
  const remove = (i) => onChange(items.filter((_, j) => j !== i));
  const add = () => onChange([...items, ""]);
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
        <div style={{ flex: 1, fontSize: 13, fontWeight: 800, color }}>{label}</div>
        <button onClick={add} style={{ background: "none", border: "none", color, fontSize: 12.5, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}>+ Add Rule</button>
      </div>
      {items.length === 0 && <div style={{ fontSize: 12, color: C.textDim, marginBottom: 8 }}>No rules yet.</div>}
      {items.map((it, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <span style={{ color: C.textDim, fontSize: 13, cursor: "grab", flexShrink: 0 }}>⠿</span>
          <input value={it} onChange={e => update(i, e.target.value)} placeholder={`e.g. ${label.replace(/s$/, "")} rule…`}
            style={{ flex: 1, minWidth: 0, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "9px 12px", fontSize: 13, outline: "none" }} />
          <button onClick={() => remove(i)} style={{ background: C.redDim, border: "none", borderRadius: 7, color: C.red, width: 30, height: 30, cursor: "pointer", flexShrink: 0, fontSize: 14 }}>🗑</button>
        </div>
      ))}
    </div>
  );
}

// Edit form for a Playbook setup — name, description, screenshot, color,
// and the three criteria lists (Entry / Exit / Market Conditions).
function EditPlaybookForm({ s, dispatch, onDone, onCancel }) {
  const [form, setForm] = useState({
    name: s.name || "", description: s.description || "", color: s.color || ACCOUNT_COLORS[0],
    screenshot: s.screenshot || null,
    entryCriteria: s.entryCriteria && s.entryCriteria.length ? s.entryCriteria : (s.rules || []),
    exitCriteria: s.exitCriteria || [],
    marketConditions: s.marketConditions || [],
  });
  const fileRef = useRef();
  const set = k => v => setForm(f => ({ ...f, [k]: v }));
  const handleShot = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => set("screenshot")(e.target.result);
    reader.readAsDataURL(file);
  };
  const save = () => {
    if (!form.name.trim()) return;
    dispatch({
      type: "UPDATE_STRATEGY", id: s.id, data: {
        name: form.name.trim(), description: form.description, color: form.color, screenshot: form.screenshot,
        entryCriteria: form.entryCriteria.filter(Boolean), exitCriteria: form.exitCriteria.filter(Boolean), marketConditions: form.marketConditions.filter(Boolean),
        rules: form.entryCriteria.filter(Boolean),
      },
    });
    onDone();
  };
  return (
    <div>
      <div style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 14 }}>General Information</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 20 }}>
        <Inp label="Playbook Name" value={form.name} onChange={set("name")} placeholder="e.g. Breakout" />
        <div>
          <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Description / Label</label>
          <textarea value={form.description} onChange={e => set("description")(e.target.value)} rows={3} placeholder="What is this setup, and when does it apply?"
            style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 13.5, outline: "none", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Setup Screenshot (optional)</label>
          {form.screenshot ? (
            <div style={{ position: "relative", width: "100%", maxWidth: 320 }}>
              <img src={form.screenshot} alt="" style={{ width: "100%", borderRadius: 10, border: `1px solid ${C.border}`, display: "block" }} />
              <button onClick={() => set("screenshot")(null)} style={{ position: "absolute", top: 8, right: 8, background: "#000b", border: "none", borderRadius: "50%", color: "#fff", width: 24, height: 24, cursor: "pointer" }}>×</button>
            </div>
          ) : (
            <div onClick={() => fileRef.current?.click()} style={{ border: `2px dashed ${C.border}`, borderRadius: 10, padding: "28px 16px", textAlign: "center", cursor: "pointer", color: C.textDim, fontSize: 12.5, maxWidth: 320 }}>⬆ Click to upload a reference chart</div>
          )}
          <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => handleShot(e.target.files[0])} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 8 }}>Color</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {ACCOUNT_COLORS.map(col => <div key={col} onClick={() => set("color")(col)} style={{ width: 30, height: 30, borderRadius: 9, background: col, cursor: "pointer", border: form.color === col ? "3px solid #fff" : "3px solid transparent", boxShadow: form.color === col ? `0 0 0 1px ${col}` : "none" }} />)}
          </div>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
        <div style={{ flex: 1, fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2 }}>Trading Playbook Rules</div>
        <div style={{ fontSize: 11, color: C.textDim }}>List your rules, track and optimize your playbook</div>
      </div>
      <CriteriaListEditor label="Entry Criteria" color={C.accent} items={form.entryCriteria} onChange={set("entryCriteria")} />
      <CriteriaListEditor label="Exit Criteria" color={C.red} items={form.exitCriteria} onChange={set("exitCriteria")} />
      <CriteriaListEditor label="Market Conditions" color={C.blue} items={form.marketConditions} onChange={set("marketConditions")} />
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 10 }}>
        <Btn variant="ghost" onClick={onCancel}>Cancel</Btn>
        <Btn variant="success" onClick={save} disabled={!form.name.trim()}>Update Playbook</Btn>
      </div>
    </div>
  );
}

const PLAYBOOK_TABS = ["Performance", "Time Frames", "Sessions", "Risk", "Target RR", "Trend", "Rules", "Trades"];

function PlaybookDetailModal({ s, trades, state, dispatch, onClose }) {
  const [tab, setTab] = useState("Performance");
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const st = trades.filter(t => t.setup === s.name);
  const stats = calcStats(st);
  const color = s.color || C.accent;
  const entryCriteria = s.entryCriteria && s.entryCriteria.length ? s.entryCriteria : (s.rules || []);
  const exitCriteria = s.exitCriteria || [];
  const marketConditions = s.marketConditions || [];
  const trendBreakdown = buildFieldBreakdown(st, "trendBias", trendColor);
  const trendChartData = trendBreakdown.map(b => ({ label: b.label, value: b.net, count: b.w + b.l, winRate: b.winPct }));
  const sortedTrades = [...st].sort((a, b) => new Date(b.date) - new Date(a.date));

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 250, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, borderRadius: 18, padding: 26, width: "100%", maxWidth: 700, maxHeight: "92vh", overflowY: "auto", boxSizing: "border-box" }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 16 }}>
          <span style={{ width: 10, height: 10, borderRadius: "50%", background: color, marginTop: 8, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 20 }}>{s.name}</div>
            {s.description && <div style={{ fontSize: 12.5, color: C.textMuted, marginTop: 6, lineHeight: 1.6 }}>{s.description}</div>}
          </div>
          <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
            <button onClick={() => setEditing(e => !e)} title="Edit" style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: editing ? C.accent : C.textMuted, width: 34, height: 34, cursor: "pointer", fontSize: 14 }}>✏️</button>
            <button onClick={() => setConfirmDelete(true)} title="Delete" style={{ background: C.redDim, border: `1px solid ${C.red}44`, borderRadius: 9, color: C.red, width: 34, height: 34, cursor: "pointer", fontSize: 14 }}>🗑️</button>
            <button onClick={onClose} title="Close" style={{ background: C.accentDim, border: `1px solid ${C.accent}55`, borderRadius: 9, color: C.accent, width: 34, height: 34, cursor: "pointer", fontSize: 16 }}>×</button>
          </div>
        </div>

        {confirmDelete && (
          <div className="fade-in" style={{ background: C.redDim, border: `1px solid ${C.red}55`, borderRadius: 10, padding: 14, marginBottom: 16, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 13, color: C.text }}>Delete <b>{s.name}</b>? Trades already logged with this setup keep their tag, but it disappears from the Playbook.</div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn small variant="danger" onClick={() => { dispatch({ type: "DELETE_STRATEGY", id: s.id }); onClose(); }} style={{ flex: 1, justifyContent: "center" }}>Yes, Delete</Btn>
              <Btn small variant="ghost" onClick={() => setConfirmDelete(false)} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
            </div>
          </div>
        )}

        {editing ? (
          <EditPlaybookForm s={s} dispatch={dispatch} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />
        ) : (
          <>
            {/* Tabs */}
            <div style={{ display: "flex", gap: 4, overflowX: "auto", borderBottom: `1px solid ${C.border}`, marginBottom: 20, paddingBottom: 2 }}>
              {PLAYBOOK_TABS.map(t => (
                <button key={t} onClick={() => setTab(t)} style={{
                  background: "none", border: "none", cursor: "pointer", whiteSpace: "nowrap",
                  padding: "9px 12px", fontSize: 12.5, fontWeight: 700,
                  color: tab === t ? C.accent : C.textMuted,
                  borderBottom: tab === t ? `2px solid ${C.accent}` : "2px solid transparent", marginBottom: -2,
                }}>{t}{t === "Trades" ? ` (${st.length})` : ""}</button>
              ))}
            </div>

            {tab === "Performance" && <PlaybookStatBlock stats={stats} count={st.length} />}
            {tab === "Time Frames" && <PlaybookGroupedTab trades={st} field="timeframe" />}
            {tab === "Sessions" && <PlaybookGroupedTab trades={st} field="session" />}
            {tab === "Risk" && <PlaybookGroupedTab trades={st} field="risk" />}
            {tab === "Target RR" && <PlaybookGroupedTab trades={st} field="targetRR" />}

            {tab === "Trend" && (
              trendBreakdown.length === 0 ? <div style={{ padding: "34px 0", textAlign: "center", color: C.textDim, fontSize: 13 }}>No trend alignment data logged yet.</div> : (
                <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 18 }}>
                  <div>
                    <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 10, fontWeight: 700 }}>P&L by Trend Alignment</div>
                    <GridBarChart data={trendChartData} height={240} colorFn={d => trendColor(d.label)} />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 10, fontWeight: 700 }}>Breakdown</div>
                    <BreakdownTable items={trendBreakdown} />
                  </div>
                </div>
              )
            )}

            {tab === "Rules" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                {[["Entry Criteria", C.accent, entryCriteria], ["Exit Criteria", C.red, exitCriteria], ["Market Conditions", C.blue, marketConditions]].map(([label, col, items]) => (
                  <div key={label}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: col, marginBottom: 10 }}>{label}</div>
                    {items.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: C.textDim }}>No rules added yet.</div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {items.map((r, i) => (
                          <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 9, padding: "10px 14px" }}>
                            <span style={{ color: col, fontSize: 13, marginTop: 1, flexShrink: 0 }}>●</span>
                            <span style={{ fontSize: 13, color: C.text, lineHeight: 1.5 }}>{r}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {tab === "Trades" && (
              sortedTrades.length === 0 ? <div style={{ padding: "34px 0", textAlign: "center", color: C.textDim, fontSize: 13 }}>No trades logged with this setup yet.</div> : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {sortedTrades.map(t => (
                    <Card key={t.id} onClick={() => dispatch({ type: "OPEN_MODAL", modal: { type: "add_trade", trade: t } })} style={{ padding: 14 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                        <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction === "Long" ? "LONG" : "SHORT"}</Badge>
                        <span style={{ fontWeight: 800, fontSize: 14 }}>{t.symbol}</span>
                        <div style={{ flex: 1 }} />
                        <span className="mono" style={{ fontWeight: 800, fontSize: 15, color: outcomeColor(t.outcome, t.pnl) }}>{fmt$(t.pnl)}</span>
                        <span style={{ color: C.textDim, fontSize: 14 }}>›</span>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, fontSize: 12 }}>
                        <div><div style={{ color: C.textDim, marginBottom: 2 }}>Date</div><div style={{ color: C.textMuted }}>{fmtDate(t.date)}</div></div>
                        <div><div style={{ color: C.textDim, marginBottom: 2 }}>Entry</div><div style={{ color: C.textMuted }}>{t.entry ? `$${t.entry.toLocaleString()}` : "—"}</div></div>
                        <div><div style={{ color: C.textDim, marginBottom: 2 }}>Exit</div><div style={{ color: C.textMuted }}>{t.exit ? `$${t.exit.toLocaleString()}` : "—"}</div></div>
                      </div>
                    </Card>
                  ))}
                </div>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── STRATEGY CARD ────────────────────────────────────────────────────────────
function StrategyCard({ s, trades, dispatch, onOpen }) {
  const st = trades.filter(t => t.setup === s.name);
  const stats = calcStats(st);
  const winPct = Math.round(stats.winRate);
  const trendItems = groupBreakdown(st, "trendBias");
  const tfItems = groupBreakdown(st, "timeframe");
  const sessionItems = groupBreakdown(st, "session");
  const riskItems = groupBreakdown(st, "risk");
  const rrItems = groupBreakdown(st, "targetRR").sort((a, b) => RR_TARGETS.indexOf(a.label) - RR_TARGETS.indexOf(b.label));
  const color = s.color || C.accent;
  const [showShot, setShowShot] = useState(false);
  // Whole card opens the detail modal — except taps on an inner interactive
  // element (e.g. the "See more" toggle inside a BreakdownSection) or the
  // screenshot thumbnail, which opens the lightbox instead.
  const handleCardClick = (e) => { if (e.target.closest("button") || e.target.closest("[data-no-card-open]")) return; onOpen(s); };
  return (
    <>
    <Card onClick={handleCardClick} style={{ borderTop: `3px solid ${color}`, padding: 22, position: "relative" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
        <div style={{ width: 9, height: 9, borderRadius: "50%", background: color, marginRight: 9 }} />
        <div style={{ fontWeight: 800, fontSize: 17, flex: 1 }}>{s.name}</div>
        <Badge color={C.textMuted}>{st.length} trades</Badge>
      </div>
      {s.description && <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 16, lineHeight: 1.5 }}>{s.description}</div>}
      <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 18 }}>
        <ProgressRing pct={winPct} color={winPct >= 50 ? C.accent : C.red} label={`${winPct}%`} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, color: C.textMuted }}>Win rate <span style={{ color: C.text, fontWeight: 700 }}>{winPct.toFixed(1)}%</span></div>
          <div style={{ fontSize: 12, color: C.textMuted, marginTop: 3 }}>Net P&L <span style={{ color: stats.netPnl >= 0 ? C.accent : C.red, fontWeight: 700 }}>{fmt$(stats.netPnl)}</span></div>
        </div>
        {s.screenshot && (
          <div data-no-card-open onClick={e => { e.stopPropagation(); setShowShot(true); }}
            style={{ width: 96, height: 62, borderRadius: 10, overflow: "hidden", border: `1px solid ${C.border}`, flexShrink: 0, background: C.bg, cursor: "zoom-in" }}>
            <img src={s.screenshot} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
          </div>
        )}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.1fr", gap: 10, marginBottom: 18, alignItems: "start" }}>
        <div>
          <div style={{ fontSize: 11, color: C.textDim, marginBottom: 4 }}>Profit Factor</div>
          <div className="mono" style={{ fontSize: 17, fontWeight: 800 }}>{stats.profitFactor >= 99 ? "∞" : stats.profitFactor.toFixed(2)}</div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 10, marginBottom: 4 }}>Expectancy</div>
          <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: stats.expectancy >= 0 ? C.accent : C.red }}>{fmt$(stats.expectancy)}</div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: C.textDim, marginBottom: 4 }}>Avg Winner</div>
          <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: C.accent }}>{fmt$(stats.avgWin)}</div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 10, marginBottom: 4 }}>Avg Loser</div>
          <div className="mono" style={{ fontSize: 15, fontWeight: 700, color: C.red }}>{fmt$(-stats.avgLoss)}</div>
        </div>
        <div style={{ background: C.surfaceHigh, borderRadius: 9, padding: "9px 10px" }}>
          <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase", marginBottom: 6 }}>Trend Bias</div>
          {trendItems.length === 0 && <div style={{ fontSize: 11, color: C.textDim }}>No data yet</div>}
          {trendItems.map((it, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 5, color: C.textMuted }}><span style={{ width: 6, height: 6, borderRadius: "50%", background: it.label === "With Trend" ? C.accent : C.red, display: "inline-block" }} />{it.label}</span>
              <span style={{ fontWeight: 700 }}>{it.pct}%</span>
            </div>
          ))}
        </div>
      </div>
      <BreakdownSection icon="🕐" title="Time Frame Entry" items={tfItems} />
      <BreakdownSection icon="🌐" title="Trading Session" items={sessionItems} />
      <BreakdownSection icon="⚠" title="Risk Meter" items={riskItems} colorFn={riskColor} />
      <BreakdownSection icon="🎯" title="Target RR" items={rrItems} colorFn={rrColor} />
    </Card>
    {showShot && s.screenshot && <ImageLightbox images={[s.screenshot]} index={0} onClose={() => setShowShot(false)} onNavigate={() => {}} title={`${s.name} — Setup Screenshot`} />}
    </>
  );
}

// ─── STRATEGIES ──────────────────────────────────────────────────────────────
function Strategies({ state, dispatch }) {
  const { strategies, trades } = state;
  const [adding, setAdding] = useState(false), [form, setForm] = useState({ name: "", description: "", color: ACCOUNT_COLORS[0], rules: [""] });
  const atCap = !canAddSetup(state);
  const save = () => { if (!form.name || atCap) return; dispatch({ type: "ADD_STRATEGY", strategy: { id: `s${Date.now()}`, ...form, rules: form.rules.filter(Boolean) } }); setForm({ name: "", description: "", color: ACCOUNT_COLORS[0], rules: [""] }); setAdding(false); };
  const openAdd = () => atCap ? dispatch({ type: "OPEN_MODAL", modal: "upgrade" }) : setAdding(a => !a);
  const openDetail = (s) => dispatch({ type: "OPEN_MODAL", modal: { type: "playbook_detail", id: s.id } });
  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Playbook" subtitle="Your documented setups — rules, checklists, and performance per strategy." actions={
        <>
          {atCap && <Badge color={C.purple}>{strategies.length}/{FREE_LIMITS.maxSetups} setups (Journal Basic)</Badge>}
          <Btn small onClick={openAdd}>+ New Setup {atCap && <PlusBadge small />}</Btn>
        </>
      } />
      {atCap && <InlineUpgradeLock dispatch={dispatch} text={`You've reached the Journal Basic limit of ${FREE_LIMITS.maxSetups} Playbook setups. Upgrade to Journal Plus for unlimited setups.`} />}
      {adding && !atCap && (
        <Card style={{ border: `1px solid ${C.accent}55`, marginBottom: 18 }}>
          <h3 style={{ marginBottom: 14, fontSize: 16, fontWeight: 700 }}>New Setup</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Inp label="Name" value={form.name} onChange={v => setForm(f => ({ ...f, name: v }))} placeholder="e.g. Breakout" />
            <Inp label="Description" value={form.description} onChange={v => setForm(f => ({ ...f, description: v }))} placeholder="Brief description of this setup" />
            <div>
              <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Color</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {ACCOUNT_COLORS.map(col => <div key={col} onClick={() => setForm(f => ({ ...f, color: col }))} style={{ width: 24, height: 24, borderRadius: "50%", background: col, cursor: "pointer", border: form.color === col ? `3px solid #fff` : "3px solid transparent" }} />)}
              </div>
            </div>
            <div>
              <SectionLabel>Rules / Checklist</SectionLabel>
              {form.rules.map((r, i) => (
                <div key={i} style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                  <input value={r} onChange={e => { const rules = [...form.rules]; rules[i] = e.target.value; setForm(f => ({ ...f, rules })); }} placeholder={`Rule ${i + 1}`} style={{ flex: 1, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 7, color: C.text, padding: "8px 12px", fontSize: 13, outline: "none" }} />
                  {form.rules.length > 1 && <button onClick={() => setForm(f => ({ ...f, rules: f.rules.filter((_, j) => j !== i) }))} style={{ background: C.redDim, border: "none", borderRadius: 7, color: C.red, padding: "0 10px", cursor: "pointer" }}>×</button>}
                </div>
              ))}
              <Btn small variant="ghost" onClick={() => setForm(f => ({ ...f, rules: [...f.rules, ""] }))}>+ Add Rule</Btn>
            </div>
            <div style={{ display: "flex", gap: 8 }}><Btn small onClick={save}>Save Setup</Btn><Btn small variant="ghost" onClick={() => setAdding(false)}>Cancel</Btn></div>
          </div>
        </Card>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 18 }}>
        {strategies.map(s => <StrategyCard key={s.id} s={s} trades={trades} dispatch={dispatch} onOpen={openDetail} />)}
        <Card onClick={openAdd} style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 200, cursor: "pointer", borderStyle: "dashed" }}>
          <div style={{ fontSize: 28, color: C.textDim, marginBottom: 6 }}>{atCap ? "🔒" : "+"}</div><div style={{ color: C.textMuted, fontSize: 14, display: "flex", alignItems: "center", gap: 6 }}>New Setup {atCap && <PlusBadge small />}</div>
        </Card>
      </div>
    </div>
  );
}

// ─── CALENDAR ────────────────────────────────────────────────────────────────
function Calendar({ state, dispatch, setPage }) {
  const { trades, activeAccount } = state;
  const [current, setCurrent] = useState(new Date());
  const [popup, setPopup] = useState(null); // { kind: 'day'|'week', day, weekDays }
  const [viewTradeId, setViewTradeId] = useState(null);
  const [hoverId, setHoverId] = useState(null);
  const year = current.getFullYear(), month = current.getMonth();
  const first = new Date(year, month, 1), daysInMonth = new Date(year, month + 1, 0).getDate();

  // Build a full 7-col grid including leading/trailing days from adjacent months for a clean card grid
  const leading = first.getDay();
  const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;
  const prevMonthDays = new Date(year, month, 0).getDate();
  const cells = [];
  for (let i = 0; i < leading; i++) cells.push({ d: prevMonthDays - leading + 1 + i, inMonth: false, dateObj: new Date(year, month - 1, prevMonthDays - leading + 1 + i) });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ d, inMonth: true, dateObj: new Date(year, month, d) });
  let nextD = 1;
  while (cells.length < totalCells) { cells.push({ d: nextD, inMonth: false, dateObj: new Date(year, month + 1, nextD) }); nextD++; }

  const accTrades = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const toKey = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  const tradesForDate = dt => accTrades.filter(t => t.date.startsWith(toKey(dt)));
  const monthTrades = accTrades.filter(t => { const dd = new Date(t.date); return dd.getMonth() === month && dd.getFullYear() === year; });
  const mStats = calcStats(monthTrades);
  const tradingDays = new Set(monthTrades.map(t => t.date.slice(0, 10))).size;

  // Group cells into week rows
  const weekRows = [];
  for (let i = 0; i < cells.length; i += 7) weekRows.push(cells.slice(i, i + 7));

  const weekStats = (row) => {
    const wTrades = row.filter(c => c.inMonth).flatMap(c => tradesForDate(c.dateObj));
    const s = calcStats(wTrades);
    const activeDays = new Set(wTrades.map(t => t.date.slice(0, 10))).size;
    return { ...s, days: activeDays, count: wTrades.length, row };
  };

  const recentTrades = [...accTrades].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 5);

  const CELL_H = 130;
  const dayCardStyle = (pnl, hasTrades, isToday) => ({
    height: CELL_H, borderRadius: 16, padding: "14px", cursor: "pointer", position: "relative", overflow: "hidden", boxSizing: "border-box",
    background: !hasTrades ? C.surfaceHigh : pnl >= 0 ? `${C.accent}1c` : `${C.red}1c`,
    border: isToday ? `2px solid #8b5cf6` : hasTrades ? `1px solid ${pnl >= 0 ? C.accent + "70" : C.red + "70"}` : `1px solid ${C.border}`,
    transition: "transform 0.1s, border-color 0.1s", display: "flex", flexDirection: "column",
  });

  const openTrade = (id) => { setPopup(null); setViewTradeId(id); };

  if (viewTradeId) {
    const trade = trades.find(t => t.id === viewTradeId);
    if (trade) {
      return (
        <TradeDetail trade={trade} state={state} dispatch={dispatch}
          onBack={() => setViewTradeId(null)}
          onSelectTrade={id => setViewTradeId(id)}
          setPage={setPage} />
      );
    }
    setViewTradeId(null);
  }

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28, display: "flex", flexDirection: "column", gap: 22 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <Btn small variant="ghost" onClick={() => setCurrent(new Date(year, month - 1, 1))}>‹</Btn>
        <h1 style={{ fontSize: 22, fontWeight: 800, letterSpacing: -1 }}>{current.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</h1>
        <Btn small variant="ghost" onClick={() => setCurrent(new Date(year, month + 1, 1))}>›</Btn>
        <Btn small variant="ghost" onClick={() => setCurrent(new Date())}>Today</Btn>
        <div style={{ flex: 1 }} />
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: C.textMuted, flexWrap: "wrap" }}>
          <span>Monthly stats:</span>
          <span className="mono" style={{ color: mStats.netPnl >= 0 ? C.accent : C.red, fontWeight: 800, fontSize: 15 }}>{fmt$(mStats.netPnl)}</span>
          <Badge color={C.blue}>{tradingDays} days · {monthTrades.length} trades</Badge>
        </div>
      </div>

      {/* Calendar grid (7 days) + week summary sidebar */}
      <div className="calendar-scroll" style={{ overflowX: "auto" }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 200px", gap: 16, alignItems: "start", minWidth: 760 }}>
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 10, marginBottom: 10 }}>
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => (
              <div key={d} style={{ textAlign: "center", fontSize: 13, color: C.text, fontWeight: 700, padding: "12px 0", background: C.surfaceHigh, borderRadius: 12 }}>{d}</div>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {weekRows.map((row, ri) => (
              <div key={ri} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 10 }}>
                {row.map((c, ci) => {
                  const dt = tradesForDate(c.dateObj);
                  const pnl = dt.reduce((s, t) => s + t.pnl, 0);
                  const wins = dt.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && t.pnl > 0)).length;
                  const decided = dt.filter(t => t.outcome !== "BE").length;
                  const winPct = decided ? Math.round((wins / decided) * 100) : null;
                  const today = new Date();
                  const isToday = c.dateObj.toDateString() === today.toDateString();
                  const hasTrades = dt.length > 0 && c.inMonth;
                  return (
                    <div key={ci} onClick={() => c.inMonth && setPopup({ kind: "day", dateObj: c.dateObj })}
                      style={{ ...dayCardStyle(pnl, hasTrades, isToday), opacity: c.inMonth ? 1 : 0.35 }}
                      onMouseEnter={e => c.inMonth && (e.currentTarget.style.transform = "scale(1.02)")}
                      onMouseLeave={e => (e.currentTarget.style.transform = "scale(1)")}>
                      {hasTrades ? (
                        <>
                          <div style={{ position: "absolute", top: 10, right: 12, fontSize: 12, color: C.textDim, fontWeight: 600 }}>{c.d}</div>
                          <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 3 }}>
                            <div className="mono" style={{ fontSize: 19, fontWeight: 800, color: pnl >= 0 ? C.accent : C.red, whiteSpace: "nowrap" }}>{pnl >= 0 ? "+" : "-"}${Math.abs(pnl).toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
                            <div style={{ fontSize: 12, color: C.textMuted, whiteSpace: "nowrap" }}>{dt.length} trade{dt.length > 1 ? "s" : ""}</div>
                            {winPct !== null && <div style={{ fontSize: 12, fontWeight: 700, color: winPct >= 60 ? C.accent : C.red }}>{winPct}%</div>}
                          </div>
                        </>
                      ) : (
                        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <span style={{ fontSize: 20, fontWeight: 700, color: isToday ? "#8b5cf6" : C.textMuted }}>{c.d}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* Week summary sidebar */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ height: 44 }} />
          {weekRows.map((row, ri) => {
            const ws = weekStats(row);
            const hasAny = ws.count > 0;
            const positive = ws.netPnl > 0, negative = ws.netPnl < 0;
            return (
              <div key={ri} onClick={() => hasAny && setPopup({ kind: "week", row, weekIndex: ri })}
                style={{ height: CELL_H, borderRadius: 16, padding: "16px", cursor: hasAny ? "pointer" : "default", overflow: "hidden", boxSizing: "border-box",
                  background: !hasAny ? C.surfaceHigh : positive ? `${C.accent}14` : negative ? `${C.red}14` : C.surfaceHigh,
                  border: `1px solid ${!hasAny ? C.border : positive ? C.accent + "70" : negative ? C.red + "70" : C.border}`,
                  display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontSize: 13, color: C.textMuted, fontWeight: 700, marginBottom: 6 }}>Week {ri + 1}</div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: !hasAny ? C.textMuted : positive ? C.accent : negative ? C.red : C.textMuted, whiteSpace: "nowrap" }}>{hasAny ? fmt$(ws.netPnl) : "$0"}</div>
                </div>
                <div style={{ display: "inline-block", background: "#8b5cf61f", color: "#a78bfa", border: "1px solid #8b5cf63a", borderRadius: 8, padding: "5px 9px", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap", width: "fit-content" }}>
                  {ws.days} day{ws.days !== 1 ? "s" : ""} · {ws.count} trade{ws.count !== 1 ? "s" : ""}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      </div>

      {/* Recent Trades */}
      <Card style={{ padding: 0 }}>
        <div style={{ display: "flex", alignItems: "center", padding: "14px 20px", borderBottom: `1px solid ${C.border}` }}>
          <div style={{ fontSize: 15, fontWeight: 700, flex: 1 }}>Recent Trades</div>
        </div>
        {recentTrades.length === 0 && <div style={{ padding: 28, textAlign: "center", color: C.textDim }}>No trades yet.</div>}
        {recentTrades.map(t => (
          <div key={t.id} onClick={() => openTrade(t.id)} style={{ display: "flex", alignItems: "center", gap: 14, padding: "13px 20px", borderTop: hoverId === t.id ? `1px solid ${C.accent}` : "1px solid transparent", borderBottom: hoverId === t.id ? `1px solid ${C.accent}` : `1px solid ${C.border}20`, cursor: "pointer", background: hoverId === t.id ? C.surfaceHigh : "transparent", transition: "background 0.12s, border-color 0.12s" }}
            onMouseEnter={() => setHoverId(t.id)} onMouseLeave={() => setHoverId(null)}>
            <div style={{ width: 34, height: 34, borderRadius: 8, background: outcomeColor(t.outcome, t.pnl) + "22", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, color: outcomeColor(t.outcome, t.pnl) }}>{t.direction === "Long" ? "✓" : "✓"}</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{t.symbol}</div>
              <div style={{ fontSize: 12, color: C.textMuted }}>{fmtDate(t.date)} · {t.direction.toUpperCase()}</div>
            </div>
            {hoverId === t.id ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
            ) : (
              <div className="mono" style={{ fontWeight: 700, fontSize: 15, color: outcomeColor(t.outcome, t.pnl) }}>{fmt$(t.pnl)}</div>
            )}
          </div>
        ))}
      </Card>

      {/* Day / Week popup */}
      {popup && (
        <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 150, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && setPopup(null)}>
          <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 26, width: "100%", maxWidth: 560, maxHeight: "85vh", overflowY: "auto" }}>
            {popup.kind === "day" ? (() => {
              const dt = tradesForDate(popup.dateObj);
              const s = calcStats(dt);
              return (
                <>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
                    <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>{popup.dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</h2>
                    <button onClick={() => setPopup(null)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 18 }}>
                    <StatCard label="Net P&L" value={fmt$(s.netPnl)} color={s.netPnl >= 0 ? C.accent : C.red} />
                    <StatCard label="Trades" value={dt.length} />
                    <StatCard label="Win Rate" value={`${s.winRate.toFixed(0)}%`} />
                  </div>
                  <SectionLabel>Trades</SectionLabel>
                  {dt.length === 0 && <div style={{ color: C.textDim, fontSize: 13, padding: "10px 0" }}>No trades this day.</div>}
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {dt.map(t => (
                      <div key={t.id} onClick={() => openTrade(t.id)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", background: hoverId === t.id ? C.surfaceHigh : C.surfaceHigh, borderRadius: 9, cursor: "pointer", border: `1px solid ${hoverId === t.id ? C.accent : "transparent"}`, transition: "border-color 0.12s" }}
                        onMouseEnter={() => setHoverId(t.id)} onMouseLeave={() => setHoverId(null)}>
                        <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
                        <div style={{ flex: 1 }}>
                          <span style={{ fontWeight: 700, fontSize: 14 }}>{t.symbol}</span>
                          <span style={{ marginLeft: 8, fontSize: 12, color: C.textMuted }}>{t.setup} · {t.session}</span>
                        </div>
                        {hoverId === t.id ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
                        ) : (
                          <>
                            <Badge color={outcomeColor(t.outcome, t.pnl)}>{t.outcome}</Badge>
                            <div className="mono" style={{ fontWeight: 700, fontSize: 14, color: outcomeColor(t.outcome, t.pnl), minWidth: 80, textAlign: "right" }}>{fmt$(t.pnl)}</div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              );
            })() : (() => {
              const row = popup.row;
              const wTrades = row.filter(c => c.inMonth).flatMap(c => tradesForDate(c.dateObj)).sort((a, b) => new Date(a.date) - new Date(b.date));
              const s = calcStats(wTrades);
              const rangeStart = row[0].dateObj, rangeEnd = row[6].dateObj;
              return (
                <>
                  <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
                    <h2 style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>Week {popup.weekIndex + 1} · {rangeStart.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – {rangeEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" })}</h2>
                    <button onClick={() => setPopup(null)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 22, cursor: "pointer" }}>×</button>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 18 }}>
                    <StatCard label="Net P&L" value={fmt$(s.netPnl)} color={s.netPnl >= 0 ? C.accent : C.red} />
                    <StatCard label="Trades" value={wTrades.length} />
                    <StatCard label="Win Rate" value={`${s.winRate.toFixed(0)}%`} />
                  </div>
                  <SectionLabel>Trades</SectionLabel>
                  {wTrades.length === 0 && <div style={{ color: C.textDim, fontSize: 13, padding: "10px 0" }}>No trades this week.</div>}
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {wTrades.map(t => (
                      <div key={t.id} onClick={() => openTrade(t.id)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", background: hoverId === t.id ? C.surfaceHigh + "cc" : C.surfaceHigh, borderRadius: 9, border: `1px solid ${hoverId === t.id ? C.accent : "transparent"}`, cursor: "pointer", transition: "background 0.12s, border-color 0.12s" }}
                        onMouseEnter={() => setHoverId(t.id)} onMouseLeave={() => setHoverId(null)}>
                        <span style={{ fontSize: 11, color: C.textDim, minWidth: 46 }}>{fmtDate(t.date).slice(0, 6)}</span>
                        <Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge>
                        <div style={{ flex: 1 }}>
                          <span style={{ fontWeight: 700, fontSize: 14 }}>{t.symbol}</span>
                          <span style={{ marginLeft: 8, fontSize: 12, color: C.textMuted }}>{t.setup} · {t.session}</span>
                        </div>
                        {hoverId === t.id ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
                        ) : (
                          <>
                            <Badge color={outcomeColor(t.outcome, t.pnl)}>{t.outcome}</Badge>
                            <div className="mono" style={{ fontWeight: 700, fontSize: 14, color: outcomeColor(t.outcome, t.pnl), minWidth: 80, textAlign: "right" }}>{fmt$(t.pnl)}</div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── PREMIUM GRID BAR CHART (with axis labels + gridlines) ──────────────────
// Caps how wide a single bar "slot" (bar + its label) can grow to. Without
// this, a chart with only 3-4 categories rendered inside a very wide card
// (large/ultrawide monitors) stretches each bar into a giant slab. Bars now
// grow up to this width and then the row centers itself instead of
// stretching edge-to-edge.
const BAR_SLOT_MAX_WIDTH = 130;
const GridBarChart = ({ data, height = 260, colorFn, axisFormat, tooltipFormat, yMin, yMax }) => {
  const [hover, setHover] = useState(null);
  if (!data.length) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No data yet</div>;
  const max = yMax != null ? yMax : Math.max(...data.map(d => d.value), 0);
  const min = yMin != null ? yMin : Math.min(...data.map(d => d.value), 0);
  const range = max - min || 1;
  const padTop = 10, padBottom = 30, padLeft = 56;
  const plotH = height - padTop - padBottom;
  const zeroY = padTop + (max / range) * plotH;
  const ySteps = 4;
  const yLabels = Array.from({ length: ySteps + 1 }, (_, i) => min + (range / ySteps) * i).reverse();
  const fmtAxis = axisFormat || (v => `$${Math.round(v).toLocaleString()}`);
  const fmtTip = tooltipFormat || fmt$;
  return (
    <div style={{ position: "relative", width: "100%", height }}>
      {yLabels.map((v, i) => {
        const y = padTop + (i / ySteps) * plotH;
        return (
          <div key={i} style={{ position: "absolute", left: 0, top: y - 6, width: "100%" }}>
            <span style={{ position: "absolute", left: 0, fontSize: 10, color: C.textDim, fontFamily: "'Inter',sans-serif" }}>{fmtAxis(v)}</span>
            <div style={{ position: "absolute", left: padLeft, right: 0, top: 6, borderTop: v === 0 ? `1px solid ${C.borderLight}` : `1px dashed ${C.border}` }} />
          </div>
        );
      })}
      <div style={{ position: "absolute", left: padLeft, right: 0, top: padTop, bottom: padBottom, display: "flex", alignItems: "stretch", justifyContent: "center", gap: 2 }}>
        {data.map((d, i) => {
          const barH = Math.max(2, (Math.abs(d.value) / range) * plotH);
          const isPos = d.value >= 0;
          const barColor = colorFn ? colorFn(d, i) : (isPos ? C.accent : C.red);
          return (
            <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, position: "relative" }} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(h => h === i ? null : h)}>
              {hover === i && (
                <div style={{ position: "absolute", bottom: (isPos ? zeroY - padTop - barH : zeroY - padTop) + barH + 10, left: "50%", transform: "translateX(-50%)", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 11, whiteSpace: "nowrap", zIndex: 5, boxShadow: "0 4px 14px #0008" }}>
                  <div style={{ color: C.textMuted, marginBottom: 2 }}>{d.label}</div>
                  <div className="mono" style={{ fontWeight: 800, fontSize: 13, color: barColor }}>{fmtTip(d.value)}</div>
                  {(d.count != null) && <div style={{ color: C.textDim, marginTop: 2 }}>{d.count} trade{d.count !== 1 ? "s" : ""}{d.winRate != null ? ` · ${d.winRate.toFixed(0)}% win rate` : ""}</div>}
                </div>
              )}
              <div style={{
                position: "absolute", left: "20%", right: "20%", maxWidth: 64, margin: "0 auto",
                top: isPos ? zeroY - padTop - barH : zeroY - padTop,
                height: barH, background: barColor, borderRadius: 3, opacity: hover === i ? 1 : 0.9, transition: "opacity 0.1s",
              }} />
            </div>
          );
        })}
      </div>
      <div style={{ position: "absolute", left: padLeft, right: 0, bottom: 0, display: "flex", justifyContent: "center", gap: 2 }}>
        {data.map((d, i) => <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, textAlign: "center", fontSize: 10, color: colorFn ? colorFn(d, i) : C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.label}</div>)}
      </div>
    </div>
  );
};

// ─── DONUT CHART ──────────────────────────────────────────────────────────────
const DonutChart = ({ segments, size = 180, thickness = 28, showLegend = true }) => {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  const r = size / 2 - thickness / 2;
  const cx = size / 2, cy = size / 2;
  let acc = 0;
  const circumference = 2 * Math.PI * r;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={C.surfaceHigh} strokeWidth={thickness} />
        {segments.map((s, i) => {
          const frac = s.value / total;
          const dash = frac * circumference;
          const offset = circumference - (acc / total) * circumference;
          acc += s.value;
          return (
            <circle key={i} cx={cx} cy={cy} r={r} fill="none" stroke={s.color} strokeWidth={thickness}
              strokeDasharray={`${dash} ${circumference - dash}`} strokeDashoffset={offset}
              transform={`rotate(-90 ${cx} ${cy})`} strokeLinecap="butt" />
          );
        })}
      </svg>
      {showLegend && (
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", justifyContent: "center" }}>
        {segments.map((s, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMuted, whiteSpace: "nowrap" }}>
            <div style={{ width: 9, height: 9, borderRadius: 3, background: s.color, flexShrink: 0 }} />{s.label}
          </div>
        ))}
      </div>
      )}
    </div>
  );
};

// ─── RADAR CHART (Trading Mastery Score) ─────────────────────────────────────
const RadarChart = ({ axes, size = 320, color = C.accent2 }) => {
  const cx = size / 2, cy = size / 2 - 6, r = size / 2 - 64;
  const n = axes.length;
  const angle = i => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pt = (i, frac) => [cx + Math.cos(angle(i)) * r * frac, cy + Math.sin(angle(i)) * r * frac];
  const rings = [0.25, 0.5, 0.75, 1];
  const poly = axes.map((a, i) => pt(i, Math.max(0, Math.min(100, a.value)) / 100));
  const polyStr = poly.map(p => p.join(",")).join(" ");
  return (
    <svg width="100%" height={size} viewBox={`0 0 ${size} ${size}`}>
      {rings.map((f, i) => {
        const ringPts = axes.map((_, ai) => pt(ai, f).join(",")).join(" ");
        return <polygon key={i} points={ringPts} fill="none" stroke={C.border} strokeWidth="1" />;
      })}
      {axes.map((a, i) => { const [x, y] = pt(i, 1); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={C.border} strokeWidth="1" />; })}
      <polygon points={polyStr} fill={color + "55"} stroke={color} strokeWidth="2" />
      {poly.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="3.5" fill={color} />)}
      {axes.map((a, i) => {
        const [lx, ly] = pt(i, 1.32);
        return (
          <text key={i} x={lx} y={ly} fill={C.textMuted} fontSize="12" fontWeight="600" textAnchor="middle" dominantBaseline="middle">{a.label}</text>
        );
      })}
    </svg>
  );
};


// ─── ANALYTICS HELPERS ────────────────────────────────────────────────────────
function filterByOutcome(trades, view) {
  if (view === "Wins") return trades.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && t.pnl > 0));
  if (view === "Losses") return trades.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && t.pnl < 0));
  return trades;
}

function BreakdownTable({ items }) {
  if (!items.length) return <div style={{ color: C.textDim, fontSize: 12, padding: "10px 0" }}>No data yet</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, overflowX: "auto" }}>
      {items.map((it, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "110px 1fr 1fr 1fr 1fr", alignItems: "center", gap: 10, background: C.bg, borderRadius: 9, padding: "10px 14px", minWidth: 420 }}>
          <Badge color={it.color}>{it.label}</Badge>
          <div><div style={{ fontSize: 9, color: C.textDim, textTransform: "uppercase", marginBottom: 2 }}>Win%</div><div className="mono" style={{ fontWeight: 700, color: it.winPct >= 50 ? C.accent : C.red, fontSize: 13 }}>{it.winPct}%</div></div>
          <div><div style={{ fontSize: 9, color: C.textDim, textTransform: "uppercase", marginBottom: 2 }}>W/L</div><div className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{it.w}/{it.l}</div></div>
          <div><div style={{ fontSize: 9, color: C.textDim, textTransform: "uppercase", marginBottom: 2 }}>Net</div><div className="mono" style={{ fontWeight: 700, fontSize: 13, color: it.net >= 0 ? C.accent : C.red }}>{fmt$(it.net)}</div></div>
          <div><div style={{ fontSize: 9, color: C.textDim, textTransform: "uppercase", marginBottom: 2 }}>PF</div><div className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{it.pf >= 99 ? "∞" : it.pf.toFixed(1)}</div></div>
        </div>
      ))}
    </div>
  );
}

function buildFieldBreakdown(trades, field, colorFn) {
  const groups = {};
  trades.forEach(t => { const k = t[field]; if (!k) return; (groups[k] = groups[k] || []).push(t); });
  const rows = Object.entries(groups).map(([label, ts]) => {
    const s = calcStats(ts);
    return { label, color: colorFn ? colorFn(label) : hashColor(label), winPct: Math.round(s.winRate), w: s.wins, l: s.losses, net: s.netPnl, pf: s.profitFactor };
  });
  // Target RR reads better ordered 1:1 → 1:5+ (so you can see the trend as
  // RR climbs) rather than sorted by net P&L like the other breakdowns.
  if (field === "targetRR") return rows.sort((a, b) => RR_TARGETS.indexOf(a.label) - RR_TARGETS.indexOf(b.label));
  return rows.sort((a, b) => b.net - a.net);
}

// ─── GROUPED BAR CHART (P&L by Setup × <dimension>) ────────────────────────
// Each group is one setup; each group holds one sub-bar per dimension value
// (risk level, session, timeframe, trend). Hovering any bar in a group shows
// the whole group's breakdown in one tooltip.
function GroupedBarChart({ groups, height = 260, tooltipFormat }) {
  const [hoverGroup, setHoverGroup] = useState(null);
  if (!groups.length) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No data yet</div>;
  const allValues = groups.flatMap(g => g.bars.map(b => b.value));
  const max = Math.max(...allValues, 0);
  const min = Math.min(...allValues, 0);
  const range = (max - min) || 1;
  const padTop = 10, padBottom = 30, padLeft = 56;
  const plotH = height - padTop - padBottom;
  const zeroY = padTop + (max / range) * plotH;
  const ySteps = 4;
  const yLabels = Array.from({ length: ySteps + 1 }, (_, i) => min + (range / ySteps) * i).reverse();
  const fmtTip = tooltipFormat || fmt$;

  return (
    <div style={{ position: "relative", width: "100%", height }}>
      {yLabels.map((v, i) => {
        const y = padTop + (i / ySteps) * plotH;
        return (
          <div key={i} style={{ position: "absolute", left: 0, top: y - 6, width: "100%" }}>
            <span style={{ position: "absolute", left: 0, fontSize: 10, color: C.textDim, fontFamily: "'Inter',sans-serif" }}>{`$${Math.round(v).toLocaleString()}`}</span>
            <div style={{ position: "absolute", left: padLeft, right: 0, top: 6, borderTop: v === 0 ? `1px solid ${C.borderLight}` : `1px dashed ${C.border}` }} />
          </div>
        );
      })}
      <div style={{ position: "absolute", left: padLeft, right: 0, top: padTop, bottom: padBottom, display: "flex", alignItems: "stretch", justifyContent: "center", gap: 14 }}>
        {groups.map((g, gi) => {
          const barMetrics = g.bars.map(b => {
            const barH = Math.max(2, (Math.abs(b.value) / range) * plotH);
            const isPos = b.value >= 0;
            return { ...b, barH, top: isPos ? zeroY - padTop - barH : zeroY - padTop };
          });
          const topMostPx = Math.min(...barMetrics.map(m => m.top), zeroY - padTop);
          return (
            <div key={gi} style={{ flex: "1 1 0", maxWidth: 160, minWidth: 0, position: "relative", display: "flex", alignItems: "stretch", justifyContent: "center", gap: 4 }}
              onMouseEnter={() => setHoverGroup(gi)} onMouseLeave={() => setHoverGroup(h => h === gi ? null : h)}>
              {hoverGroup === gi && (
                <div style={{ position: "absolute", bottom: plotH - topMostPx + 12, left: "50%", transform: "translateX(-50%)", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 14px", fontSize: 11.5, whiteSpace: "nowrap", zIndex: 5, boxShadow: "0 4px 14px #0008" }}>
                  <div style={{ fontWeight: 800, fontSize: 12.5, marginBottom: 5 }}>{g.label}</div>
                  {barMetrics.map(b => (
                    <div key={b.label} style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                      <span style={{ color: b.color }}>{b.label}</span>
                      <span className="mono" style={{ fontWeight: 700, color: b.value >= 0 ? C.accent : C.red, marginLeft: 8 }}>{fmtTip(b.value)}</span>
                    </div>
                  ))}
                </div>
              )}
              {barMetrics.map((b, bi) => (
                <div key={bi} style={{ width: 16, position: "relative" }}>
                  <div style={{ position: "absolute", left: 0, right: 0, top: b.top, height: b.barH, background: b.color, borderRadius: 3, opacity: hoverGroup === gi ? 1 : 0.9, transition: "opacity 0.1s" }} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div style={{ position: "absolute", left: padLeft, right: 0, bottom: 0, display: "flex", justifyContent: "center", gap: 14 }}>
        {groups.map((g, gi) => <div key={gi} style={{ flex: "1 1 0", maxWidth: 160, textAlign: "center", fontSize: 10, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.label}</div>)}
      </div>
    </div>
  );
}

// ─── PER-SETUP BREAKDOWN LIST (used by the By Setup view) ─────────────────
function SetupBreakdownList({ setups }) {
  if (!setups.length) return <div style={{ color: C.textDim, fontSize: 12, padding: "10px 0" }}>No data yet</div>;
  return (
    <div style={{ maxHeight: 340, overflowY: "auto", paddingRight: 4 }}>
      <div style={{ display: "grid", gridTemplateColumns: "110px 1fr 1fr 1fr 1fr", gap: 10, padding: "0 14px 8px", minWidth: 420 }}>
        <div />
        {["Win%", "W/L", "Net", "PF"].map(h => <div key={h} style={{ fontSize: 9, color: C.textDim, textTransform: "uppercase" }}>{h}</div>)}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {setups.map(su => (
          <div key={su.name}>
            <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6, padding: "0 14px" }}>{su.name}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {su.breakdown.map((it, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "110px 1fr 1fr 1fr 1fr", alignItems: "center", gap: 10, background: C.bg, borderRadius: 9, padding: "9px 14px", minWidth: 420 }}>
                  <Badge color={it.color}>{it.label}</Badge>
                  <div className="mono" style={{ fontWeight: 700, color: it.winPct >= 50 ? C.accent : C.red, fontSize: 13 }}>{it.winPct}%</div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{it.w}/{it.l}</div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 13, color: it.net >= 0 ? C.accent : C.red }}>{fmt$(it.net)}</div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{it.pf >= 99 ? "∞" : it.pf.toFixed(1)}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatBreakdownSection({ icon, title, trades, field, strategies, colorFn }) {
  const [mode, setMode] = useState("Overall");
  const breakdown = buildFieldBreakdown(trades, field, colorFn);
  const chartData = breakdown.map(b => ({ label: b.label, value: b.net, count: b.w + b.l, winRate: b.winPct }));

  // By-setup cross-tab: one group per setup, one sub-bar per dimension value.
  const setupNames = strategies?.length ? strategies.map(s => s.name) : [...new Set(trades.map(t => t.setup).filter(Boolean))];
  const bySetup = setupNames.map(name => {
    const setupTrades = trades.filter(t => t.setup === name);
    const setupBreakdown = buildFieldBreakdown(setupTrades, field, colorFn);
    return { name, breakdown: setupBreakdown, bars: setupBreakdown.map(b => ({ label: b.label, value: b.net, color: b.color })) };
  }).filter(su => su.bars.length > 0);

  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 7, fontWeight: 700, fontSize: 15 }}><span>{icon}</span>{title}</div>
        <div style={{ display: "flex", gap: 6 }}>
          {["Overall", "By Setup"].map(m => <Btn key={m} small variant={mode === m ? "success" : "ghost"} onClick={() => setMode(m)}>{m}</Btn>)}
        </div>
      </div>
      {mode === "Overall" ? (
        <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 16 }}>
          <div>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 8 }}>P&L by {title.replace(" Statistics", "")}</div>
            <GridBarChart data={chartData} height={260} colorFn={(d) => colorFn ? colorFn(d.label) : hashColor(d.label)} />
          </div>
          <div>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 8 }}>Breakdown</div>
            <BreakdownTable items={breakdown} />
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 16 }}>
          <div>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 8 }}>P&L by Setup × {title.replace(" Statistics", "")}</div>
            <GroupedBarChart groups={bySetup.map(su => ({ label: su.name, bars: su.bars }))} height={260} />
          </div>
          <div>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 8 }}>Per Setup Breakdown</div>
            <SetupBreakdownList setups={bySetup} />
          </div>
        </div>
      )}
    </Card>
  );
}

const timeframeColor = (v) =>
  v === "1 min" ? C.purple :
  v === "5 min" ? C.blue :
  v === "15 min" ? "#38bdf8" :
  v === "30 min" ? "#2dd4bf" :
  v === "1 hr" ? C.yellow :
  v === "4 hr" ? C.accent2 :
  hashColor(v);
const sessionColorMap = (v) => v === "Asian" ? "#38bdf8" : v === "London" ? "#9b6bff" : v === "New York" ? C.blue : v === "Pre-New York" ? "#38bdf8" : v === "Power Hour" ? "#ff8844" : hashColor(v);
const trendColor = (v) => v === "With Trend" ? C.accent : v === "Counter" ? C.red : hashColor(v);

function bucketDuration(mins) {
  if (mins == null) return null;
  if (mins < 5) return "<5 min";
  if (mins < 15) return "5-15 min";
  if (mins < 30) return "15-30 min";
  if (mins < 60) return "30-60 min";
  return ">60 min";
}
const DURATION_BUCKETS = ["<5 min", "5-15 min", "15-30 min", "30-60 min", ">60 min"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function roundToSlot(openTime, stepMin = 15) {
  if (!openTime) return null;
  const [h, m] = openTime.split(":").map(Number);
  const total = h * 60 + m;
  const rounded = Math.floor(total / stepMin) * stepMin;
  const rh = Math.floor(rounded / 60), rm = rounded % 60;
  return `${String(rh).padStart(2, "0")}:${String(rm).padStart(2, "0")}`;
}

function ViewToggle({ view, setView }) {
  return <div style={{ display: "flex", gap: 6 }}>{["All", "Wins", "Losses"].map(v => <Btn key={v} small variant={view === v ? "success" : "ghost"} onClick={() => setView(v)}>{v}</Btn>)}</div>;
}

function TimeOfDaySection({ trades }) {
  const [view, setView] = useState("All");
  const pool = filterByOutcome(trades, view);
  const slotMap = {};
  pool.forEach(t => { const slot = roundToSlot(t.openTime); if (!slot) return; (slotMap[slot] = slotMap[slot] || []).push(t); });
  const slots = Object.entries(slotMap).map(([label, ts]) => ({ label, value: ts.reduce((a, t) => a + t.pnl, 0), count: ts.length })).sort((a, b) => a.label.localeCompare(b.label));
  const [showAll, setShowAll] = useState(false);
  const visibleSlots = showAll ? slots : slots.slice(0, 3);
  if (!slots.length) return null;
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
        <div style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>Performance by Time of Day</div>
        <ViewToggle view={view} setView={setView} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 16 }}>
        <GridBarChart data={slots} height={260} />
        <div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {visibleSlots.map(s => (
              <div key={s.label} style={{ background: C.bg, borderRadius: 9, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div><div style={{ fontWeight: 700, fontSize: 13 }}>{s.label}</div><div style={{ fontSize: 11, color: C.textDim }}>{s.count} trade{s.count !== 1 ? "s" : ""}</div></div>
                <div className="mono" style={{ fontWeight: 700, color: s.value >= 0 ? C.accent : C.red }}>{fmt$(s.value)}</div>
              </div>
            ))}
          </div>
          {slots.length > 3 && <button onClick={() => setShowAll(s => !s)} style={{ marginTop: 8, width: "100%", background: "none", border: "none", color: C.textMuted, fontSize: 12, cursor: "pointer", padding: 6 }}>{showAll ? "Show less ‹" : `${slots.length - 3} more time slots ⌄`}</button>}
        </div>
      </div>
    </Card>
  );
}

function DurationSection({ trades }) {
  const [view, setView] = useState("All");
  const pool = filterByOutcome(trades, view);
  const data = DURATION_BUCKETS.map(b => {
    const ts = pool.filter(t => bucketDuration(holdMinutes(t)) === b);
    return { label: b, value: ts.reduce((a, t) => a + t.pnl, 0), count: ts.length };
  });
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
        <div style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>Performance by Trade Duration</div>
        <ViewToggle view={view} setView={setView} />
      </div>
      <GridBarChart data={data} height={240} />
    </Card>
  );
}

function DayOfWeekSection({ trades }) {
  const [view, setView] = useState("All");
  const pool = filterByOutcome(trades, view);
  const data = DAY_NAMES.map((label, i) => {
    const ts = pool.filter(t => new Date(t.date).getDay() === i);
    return { label, value: ts.reduce((a, t) => a + t.pnl, 0), count: ts.length };
  }).filter(d => d.count > 0 || ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(d.label));
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
        <div style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>Performance by Day of the Week</div>
        <ViewToggle view={view} setView={setView} />
      </div>
      <GridBarChart data={data} height={240} />
    </Card>
  );
}

function LongShortCards({ trades }) {
  const longs = trades.filter(t => t.direction === "Long"), shorts = trades.filter(t => t.direction === "Short");
  const ls = calcStats(longs), ss = calcStats(shorts);
  return (
    <div>
      <SectionLabel>Long vs Short Performance</SectionLabel>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <Card>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}><span style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>Long Trades</span><span style={{ color: C.accent }}>✓</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>P&L:</span><b style={{ color: ls.netPnl >= 0 ? C.accent : C.red }}>{fmt$(ls.netPnl)}</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>Win Rate:</span><b>{ls.winRate.toFixed(1)}%</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>Total Trades:</span><b>{longs.length}</b></div>
          </div>
        </Card>
        <Card>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}><span style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>Short Trades</span><span style={{ color: C.red }}>✓</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>P&L:</span><b style={{ color: ss.netPnl >= 0 ? C.accent : C.red }}>{fmt$(ss.netPnl)}</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>Win Rate:</span><b>{ss.winRate.toFixed(1)}%</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: C.textMuted }}>Total Trades:</span><b>{shorts.length}</b></div>
          </div>
        </Card>
      </div>
    </div>
  );
}

function TopSymbolsTable({ trades }) {
  const symbols = [...new Set(trades.map(t => t.symbol))];
  const rows = symbols.map(sym => { const ts = trades.filter(t => t.symbol === sym); const s = calcStats(ts); return { sym, pnl: s.netPnl, count: ts.length, winRate: s.winRate }; }).sort((a, b) => b.pnl - a.pnl);
  if (!rows.length) return null;
  return (
    <div>
      <SectionLabel>Top Performing Symbols</SectionLabel>
      <Card style={{ padding: 0 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["Symbol", "P&L", "Trades", "Win Rate"].map((h, i) => <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "12px 16px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.sym} style={{ borderBottom: `1px solid ${C.border}20` }}>
                <td style={{ padding: "11px 16px", fontWeight: 700 }}>{r.sym}</td>
                <td style={{ padding: "11px 16px", textAlign: "right", color: r.pnl >= 0 ? C.accent : C.red, fontWeight: 700 }} className="mono">{fmt$(r.pnl)}</td>
                <td style={{ padding: "11px 16px", textAlign: "right" }}>{r.count}</td>
                <td style={{ padding: "11px 16px", textAlign: "right" }}>{r.winRate.toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function Analytics({ state }) {
  const { trades, activeAccount } = state;
  const [range, setRange] = useState("All");
  const [setupView, setSetupView] = useState("All");
  const now = new Date();
  const byAccount = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const filtered = byAccount.filter(t => {
    if (range === "All") return true;
    const days = range === "7D" ? 7 : range === "30D" ? 30 : 90;
    return (now - new Date(t.date)) / 86400000 <= days;
  });
  const stats = calcStats(filtered);
  const wins = filtered.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && t.pnl > 0));
  const losses = filtered.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && t.pnl < 0));
  const largestWin = wins.length ? Math.max(...wins.map(t => t.pnl)) : 0;
  const largestLoss = losses.length ? Math.min(...losses.map(t => t.pnl)) : 0;
  const ratio = stats.avgLoss ? stats.avgWin / stats.avgLoss : stats.avgWin > 0 ? 99 : 0;
  const totalFees = filtered.reduce((s, t) => s + (parseFloat(t.fees) || 0), 0);

  // Daily P&L (last 14 active trading days)
  const dayMap = {};
  filtered.forEach(t => { const k = new Date(t.date).toLocaleDateString("en-US", { month: "short", day: "numeric" }); dayMap[k] = (dayMap[k] || 0) + (t.pnl - (parseFloat(t.fees) || 0)); });
  const dailyData = Object.entries(dayMap).map(([label, value]) => ({ label, value, _d: new Date(filtered.find(t => new Date(t.date).toLocaleDateString("en-US", { month: "short", day: "numeric" }) === label)?.date) }))
    .sort((a, b) => a._d - b._d).slice(-14).map(({ label, value }) => ({ label, value }));

  // Day win %
  const dayPnlMap = {};
  filtered.forEach(t => { const k = t.date.slice(0, 10); dayPnlMap[k] = (dayPnlMap[k] || 0) + (t.pnl - (parseFloat(t.fees) || 0)); });
  const tradingDayCount = Object.keys(dayPnlMap).length;
  const winningDays = Object.values(dayPnlMap).filter(v => v > 0).length;
  const dayWinPct = tradingDayCount ? (winningDays / tradingDayCount) * 100 : 0;
  const multiTradeDays = Object.entries(dayPnlMap).filter(([k]) => filtered.filter(t => t.date.startsWith(k)).length > 1).length;

  // Performance by setup
  const setupNames = [...new Set(filtered.map(t => t.setup).filter(Boolean))];
  const setupData = setupNames.map(s => {
    const st = filtered.filter(t => t.setup === s);
    const w = st.filter(t => t.outcome === "Win" || (t.outcome !== "Loss" && t.outcome !== "BE" && (t.pnl - (parseFloat(t.fees) || 0)) > 0));
    const l = st.filter(t => t.outcome === "Loss" || (t.outcome !== "Win" && t.outcome !== "BE" && (t.pnl - (parseFloat(t.fees) || 0)) < 0));
    const val = setupView === "Wins" ? w.reduce((a, t) => a + (t.pnl - (parseFloat(t.fees) || 0)), 0) : setupView === "Losses" ? Math.abs(l.reduce((a, t) => a + (t.pnl - (parseFloat(t.fees) || 0)), 0)) : calcStats(st).netPnl;
    return { label: s, value: val };
  }).sort((a, b) => b.value - a.value);

  const exportCSV = () => {
    const headers = ["date", "symbol", "direction", "outcome", "pnl", "setup"];
    const rows = filtered.map(t => headers.map(h => JSON.stringify(t[h] ?? "")).join(","));
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "analytics_export.csv"; a.click();
  };

  const [tab, setTab] = useState("overview");

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Analytics" subtitle="Deep performance breakdowns across setups, symbols, and time." actions={
        <>
          {["7D", "30D", "90D", "All"].map(r => <Btn key={r} small variant={range === r ? "success" : "ghost"} onClick={() => setRange(r)}>{r}</Btn>)}
          <Btn small variant="gradient2" onClick={exportCSV} style={{ whiteSpace: "nowrap" }}>Export Data</Btn>
        </>
      } />

      {/* Hero row — featured Net P&L + Win Rate cards, matching the Dashboard's language */}
      <div className="hero-stat-grid" style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 16, marginBottom: 18 }}>
        <Card style={{ background: `linear-gradient(135deg, ${(stats.netPnl >= 0 ? C.accent : C.red)}12, transparent 65%)`, border: `1px solid ${(stats.netPnl >= 0 ? C.accent : C.red)}40` }}>
          <div style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5 }}>Net P&amp;L · {filtered.length} trades</div>
          <div className="mono" style={{ fontSize: 42, fontWeight: 800, color: stats.netPnl >= 0 ? C.accent : C.red, letterSpacing: -1.5, margin: "8px 0" }}>{fmt$(stats.netPnl)}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <Badge color={stats.profitFactor >= 1 ? C.accent : C.red}>PF {stats.profitFactor >= 99 ? "∞" : stats.profitFactor.toFixed(2)}</Badge>
            <Badge color={stats.expectancy >= 0 ? C.accent : C.red}>Expectancy {fmt$(stats.expectancy)}</Badge>
          </div>
        </Card>
        <StatCard label="Win Rate" value={`${stats.winRate.toFixed(1)}%`} sub={`${stats.wins}W / ${stats.losses}L`} color={stats.winRate >= 50 ? C.accent : C.text} icon="◎" tone={stats.winRate >= 50 ? "positive" : "neutral"} />
        <StatCard label="Day Win %" value={`${dayWinPct.toFixed(1)}%`} sub={`${multiTradeDays} multi-trade days`} color={C.accent} icon="📅" tone="neutral" />
      </div>

      {/* Ticker strip — secondary metrics */}
      <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 4, marginBottom: 22 }}>
        {[
          { label: "Avg Win/Loss Ratio", value: ratio >= 99 ? "∞" : ratio.toFixed(1) },
          { label: "Avg Win", value: fmt$(stats.avgWin), color: C.accent },
          { label: "Avg Loss", value: fmt$(-stats.avgLoss), color: C.red },
          { label: "Largest Win", value: fmt$(largestWin), color: C.accent },
          { label: "Largest Loss", value: fmt$(largestLoss), color: C.red },
          { label: "Total Fees", value: `-${totalFees.toFixed(2)}`, color: C.red },
        ].map((s, i) => (
          <div key={i} style={{ flexShrink: 0, minWidth: 150, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, padding: "12px 16px" }}>
            <div style={{ fontSize: 10.5, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>{s.label}</div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 4, color: s.color || C.text }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Sub-navigation — splits what used to be one long stacked scroll into categories */}
      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, marginBottom: 20, maxWidth: 480 }}>
        {[["overview", "Overview"], ["setups", "Setups & Behavior"], ["symbols", "Symbols & Time"]].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ flex: 1, padding: "9px 10px", borderRadius: 999, border: "none", fontSize: 12.5, fontWeight: 700, cursor: "pointer", background: tab === id ? C.accent : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>

      {tab === "overview" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 16 }}>
            <Card>
              <SectionLabel>Daily P&L</SectionLabel>
              <GridBarChart data={dailyData} height={260} />
            </Card>
            <Card style={{ display: "flex", flexDirection: "column" }}>
              <SectionLabel>Win/Loss Distribution</SectionLabel>
              <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <DonutChart segments={[{ label: "Wins", value: stats.wins, color: C.accent }, { label: "Losses", value: stats.losses, color: C.red }]} />
              </div>
            </Card>
          </div>
          <Card><EquityCurveChart trades={filtered} height={300} /></Card>
        </div>
      )}

      {tab === "setups" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
              <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 8 }}><span>📊</span><span style={{ fontSize: 15, fontWeight: 700 }}>Performance by Setup</span></div>
              <div style={{ display: "flex", gap: 6 }}>
                {["All", "Wins", "Losses"].map(v => <Btn key={v} small variant={setupView === v ? "success" : "ghost"} onClick={() => setSetupView(v)}>{v}</Btn>)}
              </div>
            </div>
            <GridBarChart data={setupData} height={260} />
          </Card>

          <StatBreakdownSection icon="🕐" title="Time Frame Entry Statistics" trades={filtered} field="timeframe" strategies={state.strategies} colorFn={timeframeColor} />
          <StatBreakdownSection icon="🎯" title="Target RR Statistics" trades={filtered} field="targetRR" strategies={state.strategies} colorFn={rrColor} />
          <StatBreakdownSection icon="🌐" title="Trading Session Statistics" trades={filtered} field="session" strategies={state.strategies} colorFn={sessionColorMap} />
          <StatBreakdownSection icon="⚠" title="Risk Meter Statistics" trades={filtered} field="risk" strategies={state.strategies} colorFn={riskColor} />
          <StatBreakdownSection icon="📈" title="Trend Alignment Statistics" trades={filtered} field="trendBias" strategies={state.strategies} colorFn={trendColor} />
        </div>
      )}

      {tab === "symbols" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <LongShortCards trades={filtered} />
          <TopSymbolsTable trades={filtered} />
          <TimeOfDaySection trades={filtered} />
          <DurationSection trades={filtered} />
          <DayOfWeekSection trades={filtered} />
        </div>
      )}
    </div>
  );
}

// ─── EMOTIONS SCORE (Behavioral Edge) ────────────────────────────────────────
// Composite 0-10 "edge score" per trade, blended from whichever behavioral
// fields were actually logged (mood, exit behavior, post-trade state, risk).
// Missing fields are skipped rather than penalized, and a Late exit that
// ended up a winner scores meaningfully higher than a Late exit that lost —
// mirroring how a real trader's discipline reads differently depending on
// whether the deviation from plan paid off.
function edgeScoreForTrade(t) {
  const parts = [];
  if (t.mood) parts.push(POSITIVE_MOODS.includes(t.mood) ? 9 : t.mood === "Neutral" ? 7 : NEGATIVE_MOODS.includes(t.mood) ? 4 : 6);
  if (t.exitBehavior) parts.push(t.exitBehavior === "Planned" ? 8.5 : t.exitBehavior === "Early" ? 7 : t.exitBehavior === "Late" ? (t.pnl >= 0 ? 7.5 : 4) : 6);
  if (t.postTradeState) parts.push(t.postTradeState === "Detached" ? 9 : t.postTradeState === "Neutral" ? 7 : t.postTradeState === "Attached" ? 4 : 6);
  if (t.risk) parts.push(t.risk === "Low Risk" ? 8.5 : t.risk === "Normal Risk" ? 7.5 : t.risk === "High Risk" ? 5 : 6);
  if (!parts.length) return null;
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

function edgeZone(score) {
  if (score >= 7) return { key: "green", label: "Green Zone", color: C.accent, tier: "Professional Trader / Elite Mindset" };
  if (score >= 3) return { key: "yellow", label: "Yellow Zone", color: C.yellow, tier: "Disciplined Trader" };
  return { key: "red", label: "Red Zone", color: C.red, tier: "Poor Discipline Trader" };
}

function modeOf(arr) {
  if (!arr.length) return null;
  const counts = {};
  arr.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  let best = arr[0];
  Object.entries(counts).forEach(([k, c]) => { if (c > counts[best]) best = k; });
  return { value: best, count: counts[best] };
}

// Longest run of consecutive (chronological) trades sharing the same mood
function longestMoodStreak(sortedTrades) {
  let best = 0, cur = 0, prev = null;
  sortedTrades.forEach(t => {
    if (!t.mood) { prev = null; return; }
    if (t.mood === prev) cur++; else cur = 1;
    if (cur > best) best = cur;
    prev = t.mood;
  });
  return best;
}

// Most frequent mood[i] -> mood[i+1] transition
function mostFrequentShift(sortedTrades) {
  const withMood = sortedTrades.filter(t => t.mood);
  const counts = {};
  for (let i = 1; i < withMood.length; i++) {
    if (withMood[i].mood === withMood[i - 1].mood) continue;
    const key = `${withMood[i - 1].mood} → ${withMood[i].mood}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return entries.length ? { key: entries[0][0], count: entries[0][1] } : null;
}

// A "severe combo" = negative pre-trade mood + a late exit that lost money —
// the classic emotional spiral (stayed in a bad state, held a loser too long).
function isSevereCombo(t) {
  return NEGATIVE_MOODS.includes(t.mood) && t.exitBehavior === "Late" && t.pnl < 0;
}

function GradientZoneBar({ value, max, zones, height = 30 }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div style={{ position: "relative", paddingTop: 10 }}>
      <div style={{ position: "absolute", top: 0, left: `calc(${pct}% - 9px)`, width: 18, display: "flex", justifyContent: "center" }}>
        <div style={{ width: 16, height: 16, borderRadius: "50%", background: "#fff", border: `3px solid ${C.surface}`, boxShadow: "0 0 0 1px #0006, 0 2px 6px #0008" }} />
      </div>
      <div style={{ display: "flex", height, borderRadius: 8, overflow: "hidden", marginTop: 10 }}>
        {zones.map((z, i) => <div key={i} style={{ flex: z.to - z.from, background: z.color, opacity: 0.9 }} />)}
      </div>
    </div>
  );
}

const EdgeLineChart = ({ data, height = 260, domainMax = 10 }) => {
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);
  if (!data.length) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No data yet</div>;
  const padTop = 16, padBottom = 30, padLeft = 34;
  const W = 900;
  const plotH = height - padTop - padBottom;
  const plotW = W - padLeft;
  const x = i => padLeft + (data.length > 1 ? (i / (data.length - 1)) * plotW : plotW / 2);
  const y = v => padTop + (1 - Math.max(0, Math.min(domainMax, v)) / domainMax) * plotH;
  const path = data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" ");
  const yTicks = [0, domainMax * 0.3, domainMax * 0.6, domainMax];
  const step = Math.max(1, Math.ceil(data.length / 11));
  const strip = Math.max(2, plotW / data.length);

  const pointFromClientX = (clientX) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const relX = ((clientX - rect.left) / rect.width) * W;
    let nearest = 0, minDist = Infinity;
    data.forEach((d, i) => { const dist = Math.abs(x(i) - relX); if (dist < minDist) { minDist = dist; nearest = i; } });
    return nearest;
  };
  const handleTouch = (e) => {
    const t = e.touches[0] || e.changedTouches[0];
    if (!t) return;
    const idx = pointFromClientX(t.clientX);
    if (idx != null) setHover(idx);
  };

  const hoverInfo = hover != null ? data[hover] : null;
  const leftPct = hover != null ? (x(hover) / W) * 100 : 0;
  const flip = leftPct > 60;
  const labelTransform = (i) => i === 0 ? "translateX(0)" : i === data.length - 1 ? "translateX(-100%)" : "translateX(-50%)";

  return (
    <div style={{ position: "relative", width: "100%", height: height + 20 }}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${height}`} style={{ width: "100%", height, display: "block", touchAction: "pan-y" }} preserveAspectRatio="none" onMouseLeave={() => setHover(null)} onTouchStart={handleTouch} onTouchMove={handleTouch}>
        {yTicks.map((t, i) => (
          <g key={i}>
            <line x1={padLeft} x2={W} y1={y(t)} y2={y(t)} stroke={C.border} strokeDasharray="4,4" />
            <text x={padLeft - 6} y={y(t) + 4} fill={C.textDim} fontSize="11" textAnchor="end">{t.toFixed(t % 1 === 0 ? 0 : 1)}</text>
          </g>
        ))}
        <path d={path} fill="none" stroke={C.accent} strokeWidth="2.5" />
        {data.map((d, i) => <circle key={i} cx={x(i)} cy={y(d.value)} r={hover === i ? 0 : 3.5} fill={C.accent} />)}
        {hover != null && (
          <>
            <line x1={x(hover).toFixed(1)} x2={x(hover).toFixed(1)} y1={padTop} y2={padTop + plotH} stroke={C.textDim} strokeDasharray="3,3" strokeWidth="1" />
            <circle cx={x(hover)} cy={y(data[hover].value)} r="6.5" fill={C.accent} stroke={C.surface} strokeWidth="3" />
          </>
        )}
        {data.map((d, i) => <rect key={i} x={x(i) - strip / 2} y={padTop} width={strip} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      {data.map((d, i) => (i % step === 0 || i === data.length - 1) && (
        <div key={i} style={{ position: "absolute", left: `${(x(i) / W) * 100}%`, top: height + 2, transform: labelTransform(i), fontSize: 10, color: C.textDim, whiteSpace: "nowrap" }}>{d.label}</div>
      ))}
      {hoverInfo && (
        <div style={{
          position: "absolute", top: 8, [flip ? "right" : "left"]: `${flip ? 100 - leftPct : leftPct}%`,
          transform: `translateX(${flip ? "-10px" : "10px"})`,
          background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 14px",
          minWidth: 140, boxShadow: "0 10px 30px #000a", pointerEvents: "none", zIndex: 6,
        }}>
          <div style={{ fontSize: 12, color: C.textMuted, fontWeight: 600 }}>{hoverInfo.label}</div>
          <div className="mono" style={{ fontSize: 18, fontWeight: 800, color: C.accent, marginTop: 3 }}>{hoverInfo.value.toFixed(2)} / 10</div>
        </div>
      )}
    </div>
  );
};

function EmotionsScore({ state, dispatch, setPage }) {
  const { trades, activeAccount } = state;
  const [range, setRange] = useState("All");
  const [openRec, setOpenRec] = useState(null);
  const [startedRecs, setStartedRecs] = useState({});
  const now = new Date();

  const byAccount = trades.filter(t => activeAccount === "all" || t.account === activeAccount);
  const rangeDays = range === "7D" ? 7 : range === "30D" ? 30 : range === "90D" ? 90 : null;
  const filtered = byAccount.filter(t => rangeDays == null || (now - new Date(t.date)) / 86400000 <= rangeDays);
  const priorFiltered = rangeDays == null ? [] : byAccount.filter(t => {
    const days = (now - new Date(t.date)) / 86400000;
    return days > rangeDays && days <= rangeDays * 2;
  });
  const chronological = [...filtered].sort((a, b) => new Date(a.date) - new Date(b.date));

  const scored = filtered.map(t => ({ t, edge: edgeScoreForTrade(t) })).filter(x => x.edge != null);
  const avgEdge = scored.length ? scored.reduce((a, x) => a + x.edge, 0) / scored.length : 0;
  const priorScored = priorFiltered.map(t => edgeScoreForTrade(t)).filter(v => v != null);
  const avgEdgePrior = priorScored.length ? priorScored.reduce((a, b) => a + b, 0) / priorScored.length : null;
  const zone = edgeZone(avgEdge);

  const moodMode = modeOf(filtered.filter(t => t.mood).map(t => t.mood));
  const detachedCount = filtered.filter(t => t.postTradeState === "Detached").length;
  const postStateLogged = filtered.filter(t => t.postTradeState).length;
  const outcomeNeutralRate = postStateLogged ? (detachedCount / postStateLogged) * 100 : 0;

  // ── Emotional Performance Breakdown table (per mood) ──
  const moodNames = [...new Set(filtered.map(t => t.mood).filter(Boolean))];
  const moodRows = moodNames.map(m => {
    const ts = filtered.filter(t => t.mood === m);
    const s = calcStats(ts);
    const edges = ts.map(t => edgeScoreForTrade(t)).filter(v => v != null);
    const avgE = edges.length ? edges.reduce((a, b) => a + b, 0) / edges.length : 0;
    const lateLoss = ts.filter(t => t.exitBehavior === "Late" && t.pnl < 0).length;
    const neutralN = ts.filter(t => t.postTradeState === "Detached").length;
    const neutralD = ts.filter(t => t.postTradeState).length;
    return {
      label: m, count: ts.length, avgEdge: avgE, winRate: s.winRate, avgPnl: ts.reduce((a, t) => a + t.pnl, 0) / ts.length,
      lateLossPct: ts.length ? (lateLoss / ts.length) * 100 : 0, neutralPct: neutralD ? (neutralN / neutralD) * 100 : 0,
    };
  }).sort((a, b) => b.count - a.count);
  const bestMoodRow = moodRows.length ? [...moodRows].sort((a, b) => b.avgEdge - a.avgEdge)[0] : null;
  const worstMoodRow = moodRows.length > 1 ? [...moodRows].sort((a, b) => a.avgEdge - b.avgEdge)[0] : null;

  // ── Exit Behavior Analysis ──
  const exitLogged = filtered.filter(t => t.exitBehavior);
  const plannedExits = exitLogged.filter(t => t.exitBehavior === "Planned");
  const earlyExits = exitLogged.filter(t => t.exitBehavior === "Early");
  const lateWinExits = exitLogged.filter(t => t.exitBehavior === "Late" && t.pnl >= 0);
  const lateLossExits = exitLogged.filter(t => t.exitBehavior === "Late" && t.pnl < 0);
  const plannedRate = exitLogged.length ? (plannedExits.length / exitLogged.length) * 100 : 0;
  const exitDisciplineScore = exitLogged.length
    ? ((plannedExits.length * 100 + earlyExits.length * 70 + lateWinExits.length * 55 + lateLossExits.length * 20) / exitLogged.length)
    : 0;
  const severeCombos = filtered.filter(isSevereCombo);
  const exitDist = [
    { label: "Exit Early", n: earlyExits.length, color: C.yellow },
    { label: "As Planned", n: plannedExits.length, color: C.accent },
    { label: "Exit Late (Winners)", n: lateWinExits.length, color: C.blue },
    { label: "Exit Late (Losers)", n: lateLossExits.length, color: C.red },
  ].map(d => ({ ...d, pct: exitLogged.length ? Math.round((d.n / exitLogged.length) * 100) : 0 }));
  const mostCommonExit = exitDist.length ? [...exitDist].sort((a, b) => b.n - a.n)[0] : null;
  const edgeByExit = [
    ["Planned", plannedExits], ["Early", earlyExits], ["Late (Win)", lateWinExits], ["Late (Loss)", lateLossExits],
  ].map(([label, ts]) => {
    const edges = ts.map(t => edgeScoreForTrade(t)).filter(v => v != null);
    return { label, avgEdge: edges.length ? edges.reduce((a, b) => a + b, 0) / edges.length : null, avgPnl: ts.length ? ts.reduce((a, t) => a + t.pnl, 0) / ts.length : null };
  });
  const severeFreqPct = filtered.length ? (severeCombos.length / filtered.length) * 100 : 0;

  // ── Emotional Stability Score ──
  const moodSeq = chronological.filter(t => t.mood);
  let shifts = 0;
  for (let i = 1; i < moodSeq.length; i++) if (moodSeq[i].mood !== moodSeq[i - 1].mood) shifts++;
  const shiftRate = moodSeq.length > 1 ? (shifts / (moodSeq.length - 1)) * 100 : 0;
  const stabilityScore = Math.round(100 - shiftRate);
  const stabilityTier = stabilityScore >= 80 ? { label: "Elite Stability", color: C.accent } : stabilityScore >= 60 ? { label: "Stable" , color: C.accent } : stabilityScore >= 35 ? { label: "Developing Stability", color: C.yellow } : { label: "Reactive", color: C.red };
  const longestStreak = longestMoodStreak(chronological);
  const freqShift = mostFrequentShift(chronological);

  // ── Recommendations ──
  const recCandidates = [];
  if (severeCombos.length > 0) {
    recCandidates.push({
      id: "spiral", severity: "HIGH", title: "Stop the Spiral",
      text: `Last ${filtered.length} trades contained ${severeCombos.length} negative-mood + late-loss combo${severeCombos.length !== 1 ? "s" : ""}. These are your most expensive pattern.`,
      detail: "When a negative mood (Anxious, Greedy, Impulsive, Tired) is logged and the trade is also exited late for a loss, it's a sign you held on while emotionally compromised. Pre-commit to a hard stop before entry, and treat hitting it as a win for discipline — not a loss.",
    });
  }
  if (plannedRate < 90 && exitLogged.length >= 3) {
    recCandidates.push({
      id: "exit", severity: plannedRate < 70 ? "HIGH" : "MEDIUM", title: "Exit Discipline Upgrade",
      text: `Only ${plannedRate.toFixed(0)}% of trades exited as planned. ${lateLossExits.length} late-loss exit${lateLossExits.length !== 1 ? "s" : ""} detected.`,
      detail: "Write your exit price and invalidation level before entry, and treat any deviation as data to review afterward rather than a decision to make live.",
    });
  }
  if (stabilityScore < 75 && moodSeq.length >= 5) {
    recCandidates.push({
      id: "stability", severity: stabilityScore < 45 ? "HIGH" : "MEDIUM", title: "Strengthen Emotional Consistency",
      text: `Your Emotional Stability Score is ${stabilityScore}% (${stabilityTier.label}). Emotional patterns are ${stabilityScore < 45 ? "erratic" : "still forming"}.`,
      detail: "A high shift rate between trades means your mindset resets constantly instead of compounding. Try a 2-minute pause between trades to re-anchor to one dominant, process-focused state.",
    });
  }
  if (!recCandidates.length) {
    recCandidates.push({ id: "keepgoing", severity: "LOW", title: "Keep Logging", text: "No major behavioral leaks detected in this range — keep logging mood, exit behavior, and post-trade state to sharpen these insights further.", detail: "Consistent logging is what makes every other number on this page trustworthy." });
  }
  const recommendations = recCandidates.slice(0, 3);
  const sevColor = s => s === "HIGH" ? C.red : s === "MEDIUM" ? C.yellow : C.textMuted;

  // ── Daily edge score (last 30 active trading days) ──
  const dayEdgeMap = {};
  scored.forEach(({ t, edge }) => { const k = t.date.slice(0, 10); (dayEdgeMap[k] = dayEdgeMap[k] || []).push(edge); });
  const dailyEdgeData = Object.entries(dayEdgeMap)
    .map(([k, arr]) => ({ key: k, label: new Date(k).toLocaleDateString("en-US", { month: "short", day: "numeric" }), value: arr.reduce((a, b) => a + b, 0) / arr.length }))
    .sort((a, b) => a.key.localeCompare(b.key)).slice(-30);

  // ── Avg P&L by emotion / Win rate by emotion ──
  const avgPnlByMood = moodRows.map(m => ({ label: m.label, value: m.avgPnl }));
  const winRateByMood = moodRows.map(m => ({ label: m.label, value: Math.round(m.winRate) }));

  // ── Outcome neutral vs attached ──
  const neutralYes = filtered.filter(t => t.postTradeState === "Detached");
  const neutralNo = filtered.filter(t => t.postTradeState === "Attached");
  const neutralBars = [
    { label: "Detached: Yes", value: neutralYes.length ? neutralYes.reduce((a, t) => a + t.pnl, 0) / neutralYes.length : 0, count: neutralYes.length },
    { label: "Detached: No", value: neutralNo.length ? neutralNo.reduce((a, t) => a + t.pnl, 0) / neutralNo.length : 0, count: neutralNo.length },
  ];

  // ── Emotion statistics table (modifier = deviation of avg edge from 5, scaled) ──
  const emotionStatRows = moodRows.map(m => ({ ...m, modifier: (m.avgEdge - 5) / 5 })).sort((a, b) => b.modifier - a.modifier);

  const hasAnyData = filtered.some(t => t.mood || t.exitBehavior || t.postTradeState || t.risk);
  const thermoZones = [{ from: 0, to: 3, color: C.red }, { from: 3, to: 7, color: C.yellow }, { from: 7, to: 10, color: C.accent }];
  const stabilityZones = [{ from: 0, to: 35, color: C.red }, { from: 35, to: 60, color: C.yellow }, { from: 60, to: 80, color: "#38bdf8" }, { from: 80, to: 100, color: C.accent }];

  const coachingInsight = (() => {
    if (!hasAnyData) return "Log mood, exit behavior, post-trade state, and risk level on your trades to unlock coaching insights here.";
    const p1 = `Your ${range === "All" ? "all-time" : range} score sits at ${avgEdge.toFixed(2)}/10 (${zone.label}), driven by ${plannedRate.toFixed(0)}% planned exits and a ${outcomeNeutralRate.toFixed(0)}% outcome-neutral rate${bestMoodRow ? ` with strong ${bestMoodRow.label}-state execution` : ""}. ${severeCombos.length ? `${severeCombos.length} severe combo${severeCombos.length !== 1 ? "s" : ""} (negative mood + late-loss exit) and ${lateLossExits.length} late-loss exit${lateLossExits.length !== 1 ? "s" : ""} caused the largest drawdowns.` : `No severe emotional combos were detected in this range — that's a real strength.`}`;
    const p2 = worstMoodRow && bestMoodRow && worstMoodRow.label !== bestMoodRow.label
      ? `Your results vary sharply by emotional state. ${worstMoodRow.label}-driven trades are currently the weakest link, while ${bestMoodRow.label}-based trades show far higher execution consistency.`
      : `Keep logging your pre-trade mood consistently — a few more data points will reveal which emotional states drive your best and worst execution.`;
    const p3 = severeCombos.length
      ? `→ Biggest Leverage: Pause 2 minutes when ${NEGATIVE_MOODS.slice(0, 2).join(" or ")} is detected. Write your exit plan before entry.`
      : `→ Biggest Leverage: Keep exit behavior planned — it's the single biggest driver of your score.`;
    return [p1, p2, p3];
  })();

  const [tab, setTab] = useState("overview");

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Edge Score" subtitle="Understand your emotional patterns and their impact on trading performance." actions={
        <div style={{ display: "flex", gap: 6 }}>
          {["7D", "30D", "90D", "All"].map(r => <Btn key={r} small variant={range === r ? "success" : "ghost"} onClick={() => setRange(r)}>{r}</Btn>)}
        </div>
      } />

      {!hasAnyData && (
        <Card style={{ textAlign: "center", padding: 40, marginBottom: 20 }}>
          <div style={{ fontSize: 30, marginBottom: 10, opacity: 0.6 }}>⚡</div>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>No behavioral data logged yet</div>
          <div style={{ fontSize: 13, color: C.textDim, marginBottom: 16 }}>Log mood, exit behavior, post-trade state, and risk level when adding trades to build your Behavioral Edge Score.</div>
          <Btn variant="tealOutline" onClick={() => openAddTrade(state, dispatch)}>+ Log a Trade</Btn>
        </Card>
      )}

      {/* Hero — featured edge score card + 3 supporting stats, asymmetric split */}
      <div className="hero-stat-grid" style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 1fr 1fr", gap: 14, marginBottom: 20 }}>
        <Card style={{ background: `linear-gradient(135deg, ${zone.color}12, transparent 65%)`, border: `1px solid ${zone.color}40` }}>
          <div style={{ fontSize: 10, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 10 }}>Period Avg Edge Score</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <div className="mono" style={{ fontSize: 40, fontWeight: 800, color: zone.color }}>{avgEdge.toFixed(2)}</div>
            <div style={{ fontSize: 14, color: C.textDim }}>/ 10</div>
          </div>
          <Badge color={zone.color}>{zone.label}</Badge>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 8 }}>
            {avgEdgePrior != null ? (avgEdge >= avgEdgePrior ? `▲ +${(avgEdge - avgEdgePrior).toFixed(2)} vs prior ${range}` : `▼ ${(avgEdge - avgEdgePrior).toFixed(2)} vs prior ${range}`) : "No prior period comparison"}
          </div>
        </Card>
        <StatCard label="Most Common Mindset" value={moodMode ? moodMode.value : "—"} color={moodMode ? moodColor(moodMode.value) : C.text} sub={moodMode ? `${moodMode.count} trades` : "No mood logged"} />
        <StatCard label="Outcome Neutral Rate" value={`${outcomeNeutralRate.toFixed(0)}%`} color={C.accent} sub="Remained detached from outcome" />
        <StatCard label="Trades Analyzed" value={filtered.length} sub="In selected period" />
      </div>

      {/* Sub-navigation */}
      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, marginBottom: 20, maxWidth: 480 }}>
        {[["overview", "Overview"], ["behavior", "Behavior Patterns"], ["data", "Data"]].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ flex: 1, padding: "9px 10px", borderRadius: 999, border: "none", fontSize: 12.5, fontWeight: 700, cursor: "pointer", background: tab === id ? C.accent : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>

      {tab === "overview" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {/* Thermometer */}
          <Card>
            <SectionLabel>Behavioral Edge Thermometer</SectionLabel>
            <GradientZoneBar value={Math.max(0, Math.min(10, avgEdge))} max={10} zones={thermoZones} />
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, fontSize: 10, color: C.textDim }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => <span key={n}>{n}</span>)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14, marginTop: 18 }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.red, marginBottom: 4 }}>Red Zone (0–3)</div>
                <div style={{ fontSize: 12, color: C.textMuted }}>Elevated emotional pressure. Risk of impulsive execution.</div>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.yellow, marginBottom: 4 }}>Yellow Zone (3–7)</div>
                <div style={{ fontSize: 12, color: C.textMuted }}>Mixed mindset. Variable execution.</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.accent, marginBottom: 4 }}>Green Zone (7–10)</div>
                <div style={{ fontSize: 12, color: C.textMuted }}>Stable, process-focused mindset.</div>
              </div>
            </div>
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
              <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 10 }}>Trader Benchmarks</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[
                  { key: "red", label: "Poor Discipline Trader", desc: "Frequent emotional trading. Reactive exits. Low outcome neutrality.", color: C.red },
                  { key: "yellow", label: "Disciplined Trader", desc: "Mostly process-driven. Occasional emotional interference. Improving consistency.", color: C.yellow },
                  { key: "green", label: "Professional Trader / Elite Mindset", desc: "Consistent execution. Strong emotional regulation. Follows plan.", color: C.accent },
                ].map(b => (
                  <div key={b.key} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 10px", borderRadius: 8, background: zone.key === b.key ? b.color + "14" : "transparent", border: zone.key === b.key ? `1px solid ${b.color}44` : "1px solid transparent" }}>
                    <div style={{ width: 7, height: 7, borderRadius: "50%", background: b.color, marginTop: 5, flexShrink: 0 }} />
                    <div><span style={{ fontWeight: 700, fontSize: 13, color: b.color }}>{b.label}</span><div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>{b.desc}</div></div>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {/* Coaching Insight */}
          <Card>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}><span style={{ fontSize: 16 }}>📈</span><span style={{ fontWeight: 700, fontSize: 15 }}>Coaching Insight</span></div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 13, color: C.textMuted, lineHeight: 1.7 }}>
              {coachingInsight.map((p, i) => <div key={i} style={i === coachingInsight.length - 1 ? { color: C.accent, fontWeight: 600 } : {}}>{p}</div>)}
            </div>
          </Card>
        </div>
      )}

      {tab === "behavior" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {/* Emotional Performance Breakdown */}
          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ padding: "18px 20px 14px" }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Emotional Performance Breakdown</div>
              <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Performance metrics by dominant pre-trade emotion.</div>
            </div>
            {moodRows.length === 0 ? <div style={{ padding: "0 20px 20px", color: C.textDim, fontSize: 13 }}>No moods logged yet.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 640 }}>
                  <thead>
                    <tr>
                      {["Emotion", "Trades", "Avg Edge", "Win Rate", "Avg P&L", "Late-Loss %", "Neutral %"].map((h, i) => (
                        <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "10px 20px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {moodRows.map(m => (
                      <tr key={m.label} style={{ borderBottom: `1px solid ${C.border}20` }}>
                        <td style={{ padding: "11px 20px", fontWeight: 700, color: moodColor(m.label) }}>{m.label}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right" }}>{m.count}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right" }} className="mono">{m.avgEdge.toFixed(1)}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right", color: m.winRate >= 50 ? C.accent : C.red }} className="mono">{m.winRate.toFixed(0)}%</td>
                        <td style={{ padding: "11px 20px", textAlign: "right", color: m.avgPnl >= 0 ? C.accent : C.red }} className="mono">{fmt$(m.avgPnl)}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right", color: m.lateLossPct > 0 ? C.red : C.textMuted }} className="mono">{m.lateLossPct.toFixed(0)}%</td>
                        <td style={{ padding: "11px 20px", textAlign: "right" }} className="mono">{m.neutralPct.toFixed(0)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(bestMoodRow || worstMoodRow) && (
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", padding: "16px 20px" }}>
                {bestMoodRow && <Badge color={C.accent}>🟢 Highest Performing: {bestMoodRow.label} ({bestMoodRow.avgEdge.toFixed(1)} avg edge, {bestMoodRow.count} trades)</Badge>}
                {worstMoodRow && <Badge color={C.red}>🔴 Most Risk: {worstMoodRow.label} ({worstMoodRow.avgEdge.toFixed(1)} avg edge, {worstMoodRow.count} trades)</Badge>}
              </div>
            )}
            {bestMoodRow && (
              <div style={{ margin: "0 20px 20px", padding: 14, background: C.bg, borderRadius: 10 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Emotional Pattern Insight</div>
                <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>
                  Your performance improves significantly when trading {bestMoodRow.label}. Continue prioritizing structured preparation.{worstMoodRow && worstMoodRow.label !== bestMoodRow.label ? ` ${worstMoodRow.label}-related trades show more inconsistency and emotional volatility — consider a mandatory cooldown before entering in that state.` : ""}
                </div>
              </div>
            )}
          </Card>

          {/* Exit Behavior Analysis */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>Exit Behavior Analysis</div>
            <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14, marginBottom: 20 }}>
              <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Planned Exit Rate</div>
                <div className="mono" style={{ fontSize: 24, fontWeight: 800, color: C.accent }}>{plannedRate.toFixed(0)}%</div>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Exit Discipline Score</div>
                <div className="mono" style={{ fontSize: 24, fontWeight: 800, color: C.blue }}>{exitDisciplineScore.toFixed(0)}%</div>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Late-Loss Count</div>
                <div className="mono" style={{ fontSize: 24, fontWeight: 800, color: C.red }}>{lateLossExits.length}</div>
              </div>
              <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Severe Combos</div>
                <div className="mono" style={{ fontSize: 24, fontWeight: 800, color: C.red }}>{severeCombos.length}</div>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 20 }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>Exit Behavior Distribution</div>
                  {mostCommonExit && <div style={{ fontSize: 12, color: C.textMuted }}>Most common: <b style={{ color: C.text }}>{mostCommonExit.label.replace("As ", "")}</b></div>}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  {exitDist.map(d => (
                    <div key={d.label}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 5 }}>
                        <span style={{ color: C.textMuted }}>{d.label}</span>
                        <span style={{ fontWeight: 700, color: d.color }}>({d.n}) {d.pct}%</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: C.border, overflow: "hidden" }}><div style={{ width: `${d.pct}%`, height: "100%", background: d.color }} /></div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12 }}>Performance Correlations</div>
                <div style={{ background: C.bg, borderRadius: 10, padding: 14, marginBottom: 10 }}>
                  <div style={{ fontSize: 11, color: C.textDim, marginBottom: 8 }}>Avg Edge Score by Exit Type</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    {edgeByExit.map(e => (
                      <div key={e.label}><span style={{ fontSize: 11, color: C.textMuted }}>{e.label}: </span><span className="mono" style={{ fontWeight: 700, fontSize: 13 }}>{e.avgEdge != null ? e.avgEdge.toFixed(1) : "—"}</span></div>
                    ))}
                  </div>
                </div>
                <div style={{ background: C.bg, borderRadius: 10, padding: 14, marginBottom: 10 }}>
                  <div style={{ fontSize: 11, color: C.textDim, marginBottom: 8 }}>Avg P&L by Exit Type</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    {edgeByExit.map(e => (
                      <div key={e.label}><span style={{ fontSize: 11, color: C.textMuted }}>{e.label}: </span><span className="mono" style={{ fontWeight: 700, fontSize: 13, color: e.avgPnl == null ? C.text : e.avgPnl >= 0 ? C.accent : C.red }}>{e.avgPnl != null ? fmt$(e.avgPnl) : "—"}</span></div>
                    ))}
                  </div>
                </div>
                {severeCombos.length > 0 && (
                  <div style={{ background: C.redDim, border: `1px solid ${C.red}40`, borderRadius: 10, padding: "10px 14px", marginBottom: 8, fontSize: 12, color: C.red }}>
                    <b>⚠ Severe Combo Impact</b><div style={{ marginTop: 2 }}>{severeFreqPct.toFixed(0)}% frequency across logged trades</div>
                  </div>
                )}
                <div style={{ background: plannedRate >= 60 ? C.accentDim : C.yellowDim, border: `1px solid ${(plannedRate >= 60 ? C.accent : C.yellow)}40`, borderRadius: 10, padding: "10px 14px", fontSize: 12, color: plannedRate >= 60 ? C.accent : C.yellow }}>
                  {plannedRate >= 60 ? "Strong discipline" : "Needs improvement"}: {plannedRate.toFixed(0)}% planned exits
                </div>
              </div>
            </div>
          </Card>

          {/* Emotional Stability Score */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>Emotional Stability Score</div>
            <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 24, alignItems: "start" }}>
              <div>
                <div style={{ display: "flex", alignItems: "baseline", gap: 4 }}>
                  <span className="mono" style={{ fontSize: 40, fontWeight: 800, color: stabilityTier.color }}>{Math.max(0, stabilityScore)}</span>
                  <span style={{ fontSize: 18, color: C.textDim }}>%</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, marginBottom: 8 }}>
                  <div style={{ width: 7, height: 7, borderRadius: "50%", background: stabilityTier.color }} />
                  <span style={{ fontSize: 13, fontWeight: 700, color: stabilityTier.color }}>{stabilityTier.label}</span>
                </div>
                <div style={{ fontSize: 12, color: C.textMuted, lineHeight: 1.6, marginBottom: 14 }}>
                  {stabilityScore >= 80 ? "Your mindset is highly consistent trade to trade." : stabilityScore >= 60 ? "Your emotional state is largely stable across trades." : stabilityScore >= 35 ? "Emotional patterns are forming. Continued consistency will improve execution stability." : "Your emotional state changes frequently between trades. This tends to hurt execution consistency."}
                </div>
                <GradientZoneBar value={Math.max(0, Math.min(100, stabilityScore))} max={100} zones={stabilityZones} height={16} />
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, fontSize: 9, color: C.textDim }}>
                  <span>Reactive</span><span>Developing</span><span>Stable</span><span>Elite</span>
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10 }}>Emotional Behavior Breakdown</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                  <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}><div style={{ fontSize: 11, color: C.textDim, marginBottom: 6 }}>Trades Analyzed</div><div className="mono" style={{ fontSize: 20, fontWeight: 800 }}>{filtered.length}</div></div>
                  <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}><div style={{ fontSize: 11, color: C.textDim, marginBottom: 6 }}>Emotion Shift Rate</div><div className="mono" style={{ fontSize: 20, fontWeight: 800 }}>{shiftRate.toFixed(0)}%</div></div>
                  <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}><div style={{ fontSize: 11, color: C.textDim, marginBottom: 6 }}>Longest Focus Streak</div><div className="mono" style={{ fontSize: 20, fontWeight: 800 }}>{longestStreak}</div></div>
                  <div style={{ background: C.bg, borderRadius: 10, padding: 14 }}><div style={{ fontSize: 11, color: C.textDim, marginBottom: 6 }}>Most Frequent Shift</div><div style={{ fontSize: 15, fontWeight: 800 }}>{freqShift ? freqShift.key : "—"}</div></div>
                </div>
                <div style={{ background: C.bg, borderRadius: 10, padding: "10px 14px", fontSize: 12, color: C.textMuted, marginBottom: 10 }}>
                  {shiftRate < 30 ? "Low variability. Your emotional state is carrying over well between trades." : shiftRate < 55 ? "Moderate variability. Reinforcing a dominant emotional state may improve consistency." : "High variability. Your emotional state resets often — a short pre-trade routine may help anchor it."}
                </div>
                <div style={{ fontSize: 11, color: C.textDim, lineHeight: 1.6 }}>What this measures: tracks how often your emotional state changes between trades. Higher stability typically leads to more consistent execution.</div>
              </div>
            </div>
          </Card>

          {/* Top 3 Recommendations */}
          <Card>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14 }}>Top {recommendations.length} Recommendation{recommendations.length !== 1 ? "s" : ""}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {recommendations.map((r, i) => (
                <div key={r.id} style={{ background: C.bg, borderRadius: 12, padding: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 700, fontSize: 13, color: C.textDim }}>#{i + 1}</span>
                    <span style={{ fontWeight: 700, fontSize: 14 }}>{r.title}</span>
                    <Badge color={sevColor(r.severity)}>{r.severity}</Badge>
                  </div>
                  <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 12, lineHeight: 1.6 }}>{r.text}</div>
                  {openRec === r.id && <div style={{ fontSize: 12, color: C.textDim, background: C.surfaceHigh, borderRadius: 8, padding: 12, marginBottom: 12, lineHeight: 1.6 }}>{r.detail}</div>}
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn small variant="ghost" onClick={() => setOpenRec(o => o === r.id ? null : r.id)}>{openRec === r.id ? "▴ Hide" : "▾ View Experiment"}</Btn>
                    <Btn small variant={startedRecs[r.id] ? "success" : "primary"} onClick={() => setStartedRecs(s => ({ ...s, [r.id]: !s[r.id] }))}>{startedRecs[r.id] ? "✓ Started" : "▷ Start"}</Btn>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {tab === "data" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {/* Daily Edge Score */}
          <Card>
            <SectionLabel>Daily Edge Score (Last 30 Days)</SectionLabel>
            <EdgeLineChart data={dailyEdgeData} height={260} />
          </Card>

          {/* Avg P&L by Emotion + Win Rate by Emotion */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <Card>
              <SectionLabel>Average P&L by Emotion</SectionLabel>
              <GridBarChart data={avgPnlByMood} height={260} colorFn={(d) => moodColor(d.label)} />
            </Card>
            <Card>
              <SectionLabel>Win Rate by Emotion (%)</SectionLabel>
              <GridBarChart data={winRateByMood} height={260} colorFn={() => C.blue} yMin={0} yMax={100} axisFormat={v => `${Math.round(v)}%`} tooltipFormat={v => `${Math.round(v)}%`} />
            </Card>
          </div>

          {/* Outcome Neutral vs Attached */}
          <Card>
            <SectionLabel>Avg P&L: Outcome Neutral vs Attached</SectionLabel>
            <GridBarChart data={neutralBars} height={220} colorFn={(d) => d.value >= 0 ? C.accent : C.red} />
          </Card>

          {/* Emotion Statistics table */}
          <Card style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ padding: "18px 20px 14px", fontWeight: 700, fontSize: 15 }}>Emotion Statistics</div>
            {emotionStatRows.length === 0 ? <div style={{ padding: "0 20px 20px", color: C.textDim, fontSize: 13 }}>No moods logged yet.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
                  <thead>
                    <tr>
                      {["Emotion", "Modifier", "Trade Count", "Avg P&L", "Win Rate"].map((h, i) => (
                        <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "10px 20px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {emotionStatRows.map(m => (
                      <tr key={m.label} style={{ borderBottom: `1px solid ${C.border}20` }}>
                        <td style={{ padding: "11px 20px", fontWeight: 700, color: moodColor(m.label) }}>{m.label}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right", color: m.modifier >= 0 ? C.accent : C.red }} className="mono">{m.modifier >= 0 ? "+" : ""}{m.modifier.toFixed(2)}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right" }}>{m.count}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right", color: m.avgPnl >= 0 ? C.accent : C.red }} className="mono">{fmt$(m.avgPnl)}</td>
                        <td style={{ padding: "11px 20px", textAlign: "right" }}>{m.winRate.toFixed(0)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      <Btn variant="ghost" onClick={() => setPage && setPage("journal")} style={{ marginTop: 18 }}>← Review trades in Trades</Btn>
    </div>
  );
}

// ─── PROP FIRM TRACKER (Finances) ────────────────────────────────────────────
const FIRM_PALETTE = [C.accent, C.blue, "#9b6bff", C.yellow, "#ff8844", C.red, "#2dd4bf", "#38bdf8"];
const firmColor = (id, list) => FIRM_PALETTE[Math.max(0, list.findIndex(f => f.id === id)) % FIRM_PALETTE.length];
function firmExpenseTotal(f) { return (parseFloat(f.evaluation) || 0) + (parseFloat(f.fundedFee) || 0) + (parseFloat(f.subscription) || 0) + (parseFloat(f.platform) || 0) + (parseFloat(f.other) || 0); }
function buildFirmStats(propFirms, payouts) {
  return propFirms.map(f => {
    const fPayouts = payouts.filter(p => p.firmId === f.id);
    const gross = fPayouts.reduce((s, p) => s + (parseFloat(p.gross) || 0), 0);
    const net = fPayouts.reduce((s, p) => s + (parseFloat(p.gross) || 0) * ((parseFloat(p.splitPct) || 100) / 100), 0);
    const expense = firmExpenseTotal(f);
    const netProfit = net - expense;
    const roi = expense ? (netProfit / expense) * 100 : (net > 0 ? 100 : 0);
    return { ...f, payouts: fPayouts, gross, revenue: net, expense, netProfit, roi };
  });
}

// Grouped bars — 2 or 3 series per category, e.g. Revenue vs Expenses (vs Net)
function GroupedBarChart2({ data, series, height = 260 }) {
  const [hover, setHover] = useState(null);
  if (!data.length) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No data yet</div>;
  const allVals = data.flatMap(d => series.map(s => d[s.key] || 0));
  const max = Math.max(...allVals, 0), min = Math.min(...allVals, 0);
  const range = max - min || 1;
  const padTop = 10, padBottom = 30, padLeft = 56;
  const plotH = height - padTop - padBottom;
  const zeroY = padTop + (max / range) * plotH;
  const ySteps = 4;
  const yLabels = Array.from({ length: ySteps + 1 }, (_, i) => min + (range / ySteps) * i).reverse();
  return (
    <div>
      <div style={{ position: "relative", width: "100%", height }}>
        {yLabels.map((v, i) => {
          const y = padTop + (i / ySteps) * plotH;
          return (
            <div key={i} style={{ position: "absolute", left: 0, top: y - 6, width: "100%" }}>
              <span style={{ position: "absolute", left: 0, fontSize: 10, color: C.textDim, fontFamily: "'Inter',sans-serif" }}>${Math.round(v).toLocaleString()}</span>
              <div style={{ position: "absolute", left: padLeft, right: 0, top: 6, borderTop: v === 0 ? `1px solid ${C.borderLight}` : `1px dashed ${C.border}` }} />
            </div>
          );
        })}
        <div style={{ position: "absolute", left: padLeft, right: 0, top: padTop, bottom: padBottom, display: "flex", alignItems: "stretch", justifyContent: "center", gap: 2 }}>
          {data.map((d, i) => (
            <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, position: "relative", display: "flex", justifyContent: "center", gap: 3 }} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(h => h === i ? null : h)}>
              {hover === i && (
                <div style={{ position: "absolute", bottom: plotH + 8, left: "50%", transform: "translateX(-50%)", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 11, whiteSpace: "nowrap", zIndex: 5, boxShadow: "0 4px 14px #0008" }}>
                  <div style={{ color: C.textMuted, marginBottom: 3, fontWeight: 700 }}>{d.label}</div>
                  {series.map(s => <div key={s.key} style={{ color: s.color }}>{s.label}: {fmt$(d[s.key] || 0)}</div>)}
                </div>
              )}
              {series.map(s => {
                const v = d[s.key] || 0;
                const barH = Math.max(1, (Math.abs(v) / range) * plotH);
                const isPos = v >= 0;
                return <div key={s.key} style={{ width: `${Math.floor(70 / series.length)}%`, maxWidth: 34, position: "absolute", top: isPos ? zeroY - padTop - barH : zeroY - padTop, height: barH, background: s.color, borderRadius: 3, opacity: hover === i ? 1 : 0.9 }} />;
              })}
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: "flex", marginLeft: padLeft, justifyContent: "center", gap: 2 }}>
        {data.map((d, i) => <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, textAlign: "center", fontSize: 10, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.label}</div>)}
      </div>
      <div style={{ display: "flex", gap: 16, justifyContent: "center", marginTop: 10 }}>
        {series.map(s => <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMuted }}><div style={{ width: 9, height: 9, borderRadius: 3, background: s.color }} />{s.label}</div>)}
      </div>
    </div>
  );
}

// Stacked bars — category breakdown per firm
function StackedBarChart({ data, series, height = 260 }) {
  if (!data.length) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No data yet</div>;
  const totals = data.map(d => series.reduce((s, k) => s + (d[k.key] || 0), 0));
  const max = Math.max(...totals, 1);
  const padBottom = 26;
  const plotH = height - padBottom;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "center", gap: 10, height: plotH }}>
        {data.map((d, i) => (
          <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, display: "flex", flexDirection: "column-reverse", height: "100%", borderRadius: "4px 4px 0 0", overflow: "hidden" }} title={d.label}>
            {series.map(s => {
              const v = d[s.key] || 0;
              const h = (v / max) * plotH;
              return v > 0 ? <div key={s.key} style={{ height: Math.max(2, h), background: s.color, opacity: 0.9 }} /> : null;
            })}
          </div>
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "center", gap: 10, marginTop: 6 }}>
        {data.map((d, i) => <div key={i} style={{ flex: "1 1 0", maxWidth: BAR_SLOT_MAX_WIDTH, minWidth: 0, textAlign: "center", fontSize: 10, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.label}</div>)}
      </div>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", justifyContent: "center", marginTop: 10 }}>
        {series.map(s => <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.textMuted }}><div style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />{s.label}</div>)}
      </div>
    </div>
  );
}

// Simple (non-cumulative) smooth-ish line chart over labeled points
function SimpleLineChart({ data, height = 200, color = C.accent }) {
  if (data.length < 2) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>Not enough data yet</div>;
  const vals = data.map(d => d.value);
  const min = Math.min(...vals, 0), max = Math.max(...vals, 1), range = max - min || 1;
  const W = 700, H = height - 24;
  const x = i => (i / (data.length - 1)) * W, y = v => H - ((v - min) / range) * H;
  const path = data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: H }} preserveAspectRatio="none">
        <path d={`${path} L${W},${H} L0,${H} Z`} fill={color + "22"} />
        <path d={path} fill="none" stroke={color} strokeWidth="2.5" />
        {data.map((d, i) => <circle key={i} cx={x(i)} cy={y(d.value)} r="3.5" fill={color} />)}
      </svg>
      <div style={{ display: "flex", marginTop: 6 }}>
        {data.map((d, i) => <div key={i} style={{ flex: 1, textAlign: "center", fontSize: 10, color: C.textDim }}>{d.label}</div>)}
      </div>
    </div>
  );
}

const monthKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const monthLabel = (key) => { const [y, m] = key.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "short", year: "2-digit" }); };

function AddFirmForm({ editing, onCancel, dispatch }) {
  const [form, setForm] = useState(editing || { name: "", accountSize: "", status: "Live", evaluation: "", fundedFee: "", subscription: "", platform: "", other: "", dateJoined: new Date().toISOString().slice(0, 10) });
  const set = k => v => setForm(f => ({ ...f, [k]: v }));
  const save = () => {
    if (!form.name) return;
    const firm = { ...form, id: editing?.id || `pf${Date.now()}`, accountSize: parseFloat(form.accountSize) || 0, evaluation: parseFloat(form.evaluation) || 0, fundedFee: parseFloat(form.fundedFee) || 0, subscription: parseFloat(form.subscription) || 0, platform: parseFloat(form.platform) || 0, other: parseFloat(form.other) || 0 };
    dispatch({ type: editing ? "UPDATE_PROP_FIRM" : "ADD_PROP_FIRM", id: firm.id, data: firm, firm });
    onCancel();
  };
  return (
    <Card style={{ borderColor: C.accentHover }}>
      <h3 style={{ marginBottom: 14, fontSize: 16, fontWeight: 700 }}>{editing ? "Edit Prop Firm" : "New Prop Firm"}</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
        <Inp label="Firm Name" value={form.name} onChange={set("name")} placeholder="e.g. Apex Futures" />
        <Inp label="Account Size ($)" type="number" value={form.accountSize} onChange={set("accountSize")} placeholder="50000" />
        <Sel label="Status" value={form.status} onChange={set("status")} options={["Live", "Breached"]} />
        <Inp label="Evaluation Fee ($)" type="number" value={form.evaluation} onChange={set("evaluation")} placeholder="0.00" />
        <Inp label="Funded Account Fee ($)" type="number" value={form.fundedFee} onChange={set("fundedFee")} placeholder="0.00" />
        <Inp label="Subscription ($)" type="number" value={form.subscription} onChange={set("subscription")} placeholder="0.00" />
        <Inp label="Platform ($)" type="number" value={form.platform} onChange={set("platform")} placeholder="0.00" />
        <Inp label="Other ($)" type="number" value={form.other} onChange={set("other")} placeholder="0.00" />
        <Inp label="Date Joined" type="date" value={form.dateJoined} onChange={set("dateJoined")} />
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn small onClick={save}>{editing ? "Save Changes" : "Add Firm"}</Btn>
        <Btn small variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </Card>
  );
}

function AddPayoutForm({ editing, propFirms, onCancel, dispatch }) {
  const [form, setForm] = useState(editing || { firmId: propFirms[0]?.id || "", gross: "", splitPct: "80", date: new Date().toISOString().slice(0, 10), certificateUrl: "", notes: "" });
  const set = k => v => setForm(f => ({ ...f, [k]: v }));
  const save = () => {
    if (!form.firmId || !form.gross) return;
    const payout = { ...form, id: editing?.id || `fp${Date.now()}`, gross: parseFloat(form.gross) || 0, splitPct: parseFloat(form.splitPct) || 100 };
    dispatch({ type: editing ? "UPDATE_PAYOUT" : "ADD_PAYOUT", id: payout.id, data: payout, payout });
    onCancel();
  };
  return (
    <Card style={{ borderColor: C.accentHover }}>
      <h3 style={{ marginBottom: 14, fontSize: 16, fontWeight: 700 }}>{editing ? "Edit Payout" : "New Payout"}</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
        <Sel label="Firm" value={form.firmId} onChange={set("firmId")} options={propFirms.map(f => ({ value: f.id, label: f.name }))} />
        <Inp label="Gross Amount ($)" type="number" value={form.gross} onChange={set("gross")} placeholder="0.00" />
        <Inp label="Split (%)" type="number" value={form.splitPct} onChange={set("splitPct")} placeholder="80" />
        <Inp label="Date" type="date" value={form.date} onChange={set("date")} />
        <Inp label="Certificate URL (optional)" value={form.certificateUrl} onChange={set("certificateUrl")} placeholder="https://…" />
        <Inp label="Notes" value={form.notes} onChange={set("notes")} placeholder="e.g. First funded payout!" />
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn small onClick={save}>{editing ? "Save Changes" : "Add Payout"}</Btn>
        <Btn small variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </Card>
  );
}

function PnLTab({ state, dispatch }) {
  const propFirms = state.propFirms || [], payouts = state.payouts || [];
  const firms = buildFirmStats(propFirms, payouts);
  const totalRevenue = firms.reduce((s, f) => s + f.revenue, 0);
  const totalExpenses = firms.reduce((s, f) => s + f.expense, 0);
  const netProfit = totalRevenue - totalExpenses;
  const roi = totalExpenses ? (netProfit / totalExpenses) * 100 : 0;

  const byFirmData = firms.map(f => ({ label: f.name, revenue: f.revenue, expenses: f.expense }));

  // Monthly net P&L: expenses hit the month a firm was joined; payouts hit their own month
  const monthMap = {};
  propFirms.forEach(f => { const k = monthKey(f.dateJoined || new Date().toISOString()); monthMap[k] = (monthMap[k] || 0) - firmExpenseTotal(f); });
  payouts.forEach(p => { const f = propFirms.find(x => x.id === p.firmId); if (!f) return; const k = monthKey(p.date); const net = (parseFloat(p.gross) || 0) * ((parseFloat(p.splitPct) || 100) / 100); monthMap[k] = (monthMap[k] || 0) + net; });
  const monthlyData = Object.entries(monthMap).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => ({ label: monthLabel(k), value: v }));

  // Yearly P&L
  const yearMap = {};
  propFirms.forEach(f => { const y = new Date(f.dateJoined || Date.now()).getFullYear(); yearMap[y] = yearMap[y] || { revenue: 0, expenses: 0 }; yearMap[y].expenses += firmExpenseTotal(f); });
  payouts.forEach(p => { const y = new Date(p.date).getFullYear(); yearMap[y] = yearMap[y] || { revenue: 0, expenses: 0 }; yearMap[y].revenue += (parseFloat(p.gross) || 0) * ((parseFloat(p.splitPct) || 100) / 100); });
  const yearlyData = Object.entries(yearMap).sort((a, b) => a[0] - b[0]).map(([y, v]) => ({ label: y, revenue: v.revenue, expenses: v.expenses, netPnl: v.revenue - v.expenses }));

  const revenueSegments = firms.filter(f => f.revenue > 0).map(f => ({ label: f.name, value: f.revenue, color: firmColor(f.id, propFirms) }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
        <StatCard label="Total Revenue" value={fmt$(totalRevenue)} color={C.accent} />
        <StatCard label="Total Expenses" value={`-$${totalExpenses.toFixed(2)}`} color={C.red} />
        <StatCard label="Net Profit" value={fmt$(netProfit)} color={netProfit >= 0 ? C.accent : C.red} />
        <StatCard label="ROI" value={`${roi.toFixed(1)}%`} color={C.blue} />
      </div>
      <Card>
        <SectionLabel>Profit &amp; Loss by Firm</SectionLabel>
        <GroupedBarChart2 data={byFirmData} series={[{ key: "revenue", label: "Revenue", color: C.accent }, { key: "expenses", label: "Expenses", color: C.red }]} />
      </Card>
      <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 16 }}>
        <Card>
          <SectionLabel>Monthly Net P&amp;L</SectionLabel>
          <GridBarChart data={monthlyData} height={260} />
        </Card>
        <Card>
          <SectionLabel>Revenue Distribution by Firm</SectionLabel>
          {revenueSegments.length ? <DonutChart segments={revenueSegments} size={170} thickness={26} /> : <div style={{ height: 200, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No revenue yet</div>}
        </Card>
      </div>
      <Card>
        <SectionLabel>P&amp;L by Year</SectionLabel>
        <GroupedBarChart2 data={yearlyData} series={[{ key: "revenue", label: "Revenue", color: C.accent }, { key: "expenses", label: "Expenses", color: C.red }, { key: "netPnl", label: "Net P&L", color: C.blue }]} />
      </Card>
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", fontWeight: 700, fontSize: 15, borderBottom: `1px solid ${C.border}` }}>Per-Firm Summary</div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{["Firm", "Revenue", "Expenses", "Net Profit", "ROI"].map((h, i) => <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "11px 20px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>)}</tr></thead>
            <tbody>
              {firms.map(f => (
                <tr key={f.id} style={{ borderBottom: `1px solid ${C.border}20` }}>
                  <td style={{ padding: "11px 20px", fontWeight: 700 }}>{f.name}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: C.accent }} className="mono">{fmt$(f.revenue)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: C.red }} className="mono">-${f.expense.toFixed(2)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: f.netProfit >= 0 ? C.accent : C.red, fontWeight: 700 }} className="mono">{fmt$(f.netProfit)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: f.roi >= 0 ? C.blue : C.red }} className="mono">{f.roi.toFixed(1)}%</td>
                </tr>
              ))}
              {firms.length === 0 && <tr><td colSpan={5} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No prop firms added yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function ExpensesTab({ state, dispatch }) {
  const propFirms = state.propFirms || [];
  const [adding, setAdding] = useState(false), [editing, setEditing] = useState(null);
  const totalExpenses = propFirms.reduce((s, f) => s + firmExpenseTotal(f), 0);

  const catSeries = [
    { key: "evaluation", label: "Evaluation", color: C.accent },
    { key: "fundedFee", label: "Funded Account Fee", color: C.accent2 },
    { key: "subscription", label: "Subscription", color: C.purple },
    { key: "platform", label: "Platform", color: C.blue },
    { key: "other", label: "Other", color: C.red },
  ];
  const stackedData = propFirms.map(f => ({ label: f.name, ...f }));
  const pieSegments = propFirms.filter(f => firmExpenseTotal(f) > 0).map(f => ({ label: f.name, value: firmExpenseTotal(f), color: firmColor(f.id, propFirms) }));

  const monthMap = {};
  propFirms.forEach(f => { const k = monthKey(f.dateJoined || new Date().toISOString()); monthMap[k] = (monthMap[k] || 0) + firmExpenseTotal(f); });
  const monthlyData = Object.entries(monthMap).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => ({ label: monthLabel(k), value: v }));

  const yearMap = {};
  propFirms.forEach(f => { const y = new Date(f.dateJoined || Date.now()).getFullYear(); yearMap[y] = (yearMap[y] || 0) + firmExpenseTotal(f); });
  const yearlyData = Object.entries(yearMap).sort((a, b) => a[0] - b[0]).map(([y, v]) => ({ label: y, value: v }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <StatCard label="Total Expenses Across All Firms" value={`-$${totalExpenses.toFixed(2)}`} color={C.red} style={{ flex: 1, minWidth: 260 }} />
        <Btn onClick={() => { setEditing(null); setAdding(a => !a); }}>+ Add Prop Firm</Btn>
      </div>
      {(adding || editing) && <AddFirmForm editing={editing} dispatch={dispatch} onCancel={() => { setAdding(false); setEditing(null); }} />}
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>{["Firm", "Account Size", "Active", "Evaluation", "Funded Account Fee", "Subscription", "Platform", "Other", "Total", "Actions"].map((h, i) => (
                <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "11px 16px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {propFirms.map(f => {
                const breached = f.status === "Breached";
                const strike = breached ? { textDecoration: "line-through", opacity: 0.55 } : {};
                return (
                  <tr key={f.id} style={{ borderBottom: `1px solid ${C.border}20` }}>
                    <td style={{ padding: "12px 16px", fontWeight: 700, ...(breached ? { color: C.textMuted } : {}) }}>{f.name}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right" }} className="mono">${(f.accountSize || 0).toLocaleString()}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right" }}>
                      <span onClick={() => dispatch({ type: "UPDATE_PROP_FIRM", id: f.id, data: { status: breached ? "Live" : "Breached" } })} style={{ cursor: "pointer" }}>
                        <Badge color={breached ? C.red : C.accent}>{breached ? "Breached" : "● Live"}</Badge>
                      </span>
                    </td>
                    <td style={{ padding: "12px 16px", textAlign: "right", ...strike }} className="mono">${(f.evaluation || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", ...strike }} className="mono">${(f.fundedFee || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", ...strike }} className="mono">${(f.subscription || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", ...strike }} className="mono">${(f.platform || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", ...strike }} className="mono">${(f.other || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 700, color: breached ? C.red : C.accent }} className="mono">${firmExpenseTotal(f).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px" }}>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <button onClick={() => { setEditing(f); setAdding(false); }} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: C.blueDim, color: C.blue, cursor: "pointer", fontSize: 11 }}>✏️</button>
                        <button onClick={() => dispatch({ type: "DELETE_PROP_FIRM", id: f.id })} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: C.redDim, color: C.red, cursor: "pointer", fontSize: 11 }}>🗑️</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {propFirms.length === 0 && <tr><td colSpan={10} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No prop firms yet — click "+ Add Prop Firm" to get started.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1.2fr", gap: 16 }}>
        <Card>
          <SectionLabel>Expense Distribution by Firm</SectionLabel>
          {pieSegments.length ? <DonutChart segments={pieSegments} size={180} thickness={28} /> : <div style={{ height: 200, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>No expenses yet</div>}
        </Card>
        <Card>
          <SectionLabel>Expense Breakdown by Category</SectionLabel>
          <StackedBarChart data={stackedData} series={catSeries} />
        </Card>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <Card>
          <SectionLabel>Monthly Expenses</SectionLabel>
          <SimpleLineChart data={monthlyData} color={C.accent} />
        </Card>
        <Card>
          <SectionLabel>Expenses by Year</SectionLabel>
          <GridBarChart data={yearlyData} height={220} colorFn={() => C.accent} />
        </Card>
      </div>
    </div>
  );
}

function PayoutsTab({ state, dispatch }) {
  const propFirms = state.propFirms || [], payouts = state.payouts || [];
  const [adding, setAdding] = useState(false), [editing, setEditing] = useState(null);
  const totalGross = payouts.reduce((s, p) => s + (parseFloat(p.gross) || 0), 0);
  const totalNet = payouts.reduce((s, p) => s + (parseFloat(p.gross) || 0) * ((parseFloat(p.splitPct) || 100) / 100), 0);
  const firmName = id => propFirms.find(f => f.id === id)?.name || "—";
  const sorted = [...payouts].sort((a, b) => new Date(b.date) - new Date(a.date));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 14 }}>
        <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, flex: 1, minWidth: 320 }}>
          <StatCard label="Total Gross Payouts" value={`$${totalGross.toFixed(2)}`} />
          <StatCard label="Total Net (You Received)" value={fmt$(totalNet)} color={C.accent} />
        </div>
        <Btn onClick={() => { setEditing(null); setAdding(a => !a); }}>+ Add Payout</Btn>
      </div>
      {(adding || editing) && <AddPayoutForm editing={editing} propFirms={propFirms} dispatch={dispatch} onCancel={() => { setAdding(false); setEditing(null); }} />}
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>{["Firm", "Gross", "Split", "Net (Received)", "Date", "Certificate", "Notes", "Actions"].map((h, i) => (
                <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "11px 16px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {sorted.map(p => {
                const net = (parseFloat(p.gross) || 0) * ((parseFloat(p.splitPct) || 100) / 100);
                return (
                  <tr key={p.id} style={{ borderBottom: `1px solid ${C.border}20` }}>
                    <td style={{ padding: "12px 16px", fontWeight: 700 }}>{firmName(p.firmId)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right" }} className="mono">${(parseFloat(p.gross) || 0).toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", color: C.purple }} className="mono">{p.splitPct || 100}%</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", color: C.accent, fontWeight: 700 }} className="mono">${net.toFixed(2)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", whiteSpace: "nowrap" }}>{fmtDate(p.date)}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right" }}>{p.certificateUrl ? <a href={p.certificateUrl} target="_blank" rel="noopener noreferrer" style={{ color: C.accent, fontSize: 12 }}>📄 View</a> : <span style={{ color: C.textDim }}>—</span>}</td>
                    <td style={{ padding: "12px 16px", textAlign: "right", color: C.textMuted, fontSize: 12, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.notes || "—"}</td>
                    <td style={{ padding: "12px 16px" }}>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <button onClick={() => { setEditing(p); setAdding(false); }} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: C.blueDim, color: C.blue, cursor: "pointer", fontSize: 11 }}>✏️</button>
                        <button onClick={() => dispatch({ type: "DELETE_PAYOUT", id: p.id })} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: C.redDim, color: C.red, cursor: "pointer", fontSize: 11 }}>🗑️</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {payouts.length === 0 && <tr><td colSpan={8} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No payouts logged yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function LostTab({ state }) {
  const propFirms = state.propFirms || [];
  const lost = propFirms.filter(f => f.status === "Breached");
  const totalLost = lost.reduce((s, f) => s + firmExpenseTotal(f), 0);
  const avgCost = lost.length ? totalLost / lost.length : 0;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <Card style={{ background: C.redDim, borderColor: C.red + "44" }}>
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: C.red + "22", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>⚠️</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>Lost / Breached Accounts</div>
            <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.6 }}>This section shows all prop firm accounts that have been <span style={{ color: C.red, fontWeight: 700 }}>breached or lost</span>. When an account is breached, the investment you made (evaluation fees, subscriptions, platform fees, etc.) is considered a sunk cost — you can no longer receive payouts from these accounts. Tracking lost accounts helps you understand the true cost of your prop firm journey and make better decisions about future evaluations.</div>
          </div>
        </div>
      </Card>
      <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14 }}>
        <StatCard label="Lost Accounts" value={lost.length} color={C.red} />
        <StatCard label="Total Capital Lost" value={`-$${totalLost.toFixed(2)}`} color={C.red} />
        <StatCard label="Avg Cost per Breach" value={`$${avgCost.toFixed(2)}`} color={C.yellow} />
      </div>
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "16px 20px 4px" }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Breached Account Details</div>
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>All investments below are considered lost and unrecoverable</div>
        </div>
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>{["Firm", "Account Size", "Status", "Date Joined", "Evaluation", "Funded Acct Fee", "Subscription", "Platform", "Other", "Total Lost"].map((h, i) => (
                <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "11px 16px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {lost.map(f => (
                <tr key={f.id} style={{ borderBottom: `1px solid ${C.border}20` }}>
                  <td style={{ padding: "12px 16px", fontWeight: 700 }}>{f.name}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right" }} className="mono">${(f.accountSize || 0).toLocaleString()}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right" }}><Badge color={C.red}>Breached</Badge></td>
                  <td style={{ padding: "12px 16px", textAlign: "right", whiteSpace: "nowrap" }}>{f.dateJoined ? fmtDate(f.dateJoined) : "—"}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", color: C.red }} className="mono">${(f.evaluation || 0).toFixed(2)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", color: C.red }} className="mono">${(f.fundedFee || 0).toFixed(2)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", color: C.red }} className="mono">${(f.subscription || 0).toFixed(2)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", color: C.red }} className="mono">${(f.platform || 0).toFixed(2)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", color: C.red }} className="mono">${(f.other || 0).toFixed(2)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 700, color: C.red }} className="mono">-${firmExpenseTotal(f).toFixed(2)}</td>
                </tr>
              ))}
              {lost.length === 0 && <tr><td colSpan={10} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No breached accounts. 🎉</td></tr>}
            </tbody>
            {lost.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={9} style={{ padding: "12px 16px", textAlign: "right", fontSize: 12, color: C.textMuted, fontWeight: 700 }}>Total Capital Lost:</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 800, color: C.red }} className="mono">-${totalLost.toFixed(2)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <div style={{ padding: "14px 20px", borderTop: `1px solid ${C.border}`, fontSize: 12, color: C.textDim, textAlign: "center" }}>
          💡 Tip: To mark an account as breached, go to the <b style={{ color: C.text }}>Expenses</b> tab and toggle the status from "Live" to "Breached" on the firm row.
        </div>
      </Card>
    </div>
  );
}

// ─── PROP EVALUATION RULES ──────────────────────────────────────────────────
// Tracks a profit target / drawdown / consistency / daily-loss / min-trading-
// days rule set against a specific trading account, with progress computed
// live from that account's logged trades. Figures below are approximate,
// commonly-published starting points for each firm's most popular account
// size — always editable, and every field can also be entered manually via
// "Custom (enter manually)".
const PROP_FIRM_PRESETS = {
  apex50k: { label: "Apex Trader Funding — 50K", phases: "1-step", profitTarget: 3000, drawdownType: "Trailing (EOD)", maxDrawdown: 2500, consistencyPct: "", dailyLossLimit: "", minTradingDays: 0 },
  topstep50k: { label: "TopStep Trading Combine — 50K", phases: "1-step", profitTarget: 3000, drawdownType: "Trailing (EOD)", maxDrawdown: 2000, consistencyPct: 50, dailyLossLimit: "", minTradingDays: 5 },
  ftmo100k: { label: "FTMO Challenge — $100K", phases: "2-step", profitTarget: 10000, drawdownType: "Static", maxDrawdown: 10000, consistencyPct: "", dailyLossLimit: 5000, minTradingDays: 4 },
  topone50k: { label: "Top One Futures — 50K", phases: "1-step", profitTarget: 3000, drawdownType: "Trailing (EOD)", maxDrawdown: 2000, consistencyPct: 45, dailyLossLimit: "", minTradingDays: 0 },
};
const PROP_PHASES_OPTIONS = ["1-step", "2-step", "3-step"];
const PROP_CURRENT_PHASE_OPTIONS = ["Phase 1", "Phase 2", "Phase 3", "Funded"];
const PROP_DRAWDOWN_TYPES = ["Trailing (EOD)", "Trailing (Intraday)", "Static"];

// Derives live progress for one rule from the trades logged against its
// linked account. Note: we only have per-trade P&L (no tick-level equity),
// so "Trailing (Intraday)" is approximated the same way as "Trailing (EOD)"
// — a day-by-day high-water mark — rather than tracking open-position swings.
function computePropRuleMetrics(rule, trades) {
  const closed = (trades || [])
    .filter(t => t.account === rule.accountId && t.pnl !== "" && t.pnl != null)
    .slice()
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const dayMap = {};
  closed.forEach(t => {
    const day = (t.date || "").slice(0, 10);
    if (!day) return;
    dayMap[day] = (dayMap[day] || 0) + (parseFloat(t.pnl) || 0);
  });
  const days = Object.keys(dayMap).sort();
  const tradingDays = days.length;
  const netProfit = days.reduce((s, d) => s + dayMap[d], 0);
  const bestDay = days.length ? Math.max(0, ...days.map(d => dayMap[d])) : 0;

  const maxDD = parseFloat(rule.maxDrawdown) || 0;
  let peak = 0, equity = 0, minBuffer = maxDD;
  days.forEach(d => {
    equity += dayMap[d];
    if (rule.drawdownType === "Static") {
      minBuffer = Math.min(minBuffer, maxDD - Math.max(0, -equity));
    } else {
      peak = Math.max(peak, equity);
      minBuffer = Math.min(minBuffer, maxDD - (peak - equity));
    }
  });
  const bufferRemaining = Math.max(0, Math.min(maxDD, minBuffer));
  const breached = maxDD > 0 && minBuffer <= 0 && tradingDays > 0;

  const profitTarget = parseFloat(rule.profitTarget) || 0;
  const profitPct = profitTarget ? (netProfit / profitTarget) * 100 : 0;

  const consistencyPct = rule.consistencyPct === "" || rule.consistencyPct == null ? null : parseFloat(rule.consistencyPct);
  const consistencyCapDollar = consistencyPct != null ? (consistencyPct / 100) * profitTarget : null;
  const consistencyOk = consistencyCapDollar == null || bestDay <= consistencyCapDollar;
  const bestDayPctOfTarget = profitTarget ? (bestDay / profitTarget) * 100 : 0;

  return { netProfit, profitPct, profitTarget, maxDD, bufferRemaining, breached, bestDay, consistencyPct, consistencyCapDollar, consistencyOk, bestDayPctOfTarget, tradingDays };
}

function PropRulesModal({ editing, state, dispatch, onClose }) {
  const accounts = state.accounts || [];
  const usedAccountIds = new Set((state.propRules || []).filter(r => r.id !== editing?.id).map(r => r.accountId));
  const availableAccounts = accounts.filter(a => !usedAccountIds.has(a.id) || a.id === editing?.accountId);
  const [form, setForm] = useState(editing || {
    firmPreset: "custom", accountId: availableAccounts[0]?.id || "", label: "",
    phases: "1-step", currentPhase: "Phase 1", profitTarget: "", drawdownType: "Trailing (EOD)",
    maxDrawdown: "", consistencyPct: "", dailyLossLimit: "", minTradingDays: "",
  });
  const set = k => v => setForm(f => ({ ...f, [k]: v }));

  const applyPreset = (key) => {
    setForm(f => {
      if (key === "custom") return { ...f, firmPreset: "custom" };
      const p = PROP_FIRM_PRESETS[key];
      return { ...f, firmPreset: key, phases: p.phases, profitTarget: p.profitTarget, drawdownType: p.drawdownType, maxDrawdown: p.maxDrawdown, consistencyPct: p.consistencyPct, dailyLossLimit: p.dailyLossLimit, minTradingDays: p.minTradingDays };
    });
  };

  const canSave = form.accountId && form.label.trim() && form.profitTarget !== "" && form.maxDrawdown !== "";
  const save = () => {
    if (!canSave) return;
    const rule = {
      ...form, id: editing?.id || `pr${Date.now()}`,
      label: form.label.trim(),
      profitTarget: parseFloat(form.profitTarget) || 0,
      maxDrawdown: parseFloat(form.maxDrawdown) || 0,
      consistencyPct: form.consistencyPct === "" ? "" : parseFloat(form.consistencyPct) || 0,
      dailyLossLimit: form.dailyLossLimit === "" ? "" : parseFloat(form.dailyLossLimit) || 0,
      minTradingDays: parseFloat(form.minTradingDays) || 0,
    };
    dispatch({ type: editing ? "UPDATE_PROP_RULE" : "ADD_PROP_RULE", id: rule.id, data: rule, rule });
    onClose();
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000c", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="fade-in" style={{ background: C.modalBg, border: `1px solid ${C.borderLight}`, boxShadow: `0 0 0 1px ${C.accent}2a, 0 30px 80px #000d`, borderRadius: 18, padding: 28, width: "100%", maxWidth: 560, maxHeight: "92vh", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 22 }}>
          <h2 style={{ fontSize: 20, fontWeight: 800, flex: 1 }}>Prop Evaluation Rules</h2>
          <button onClick={onClose} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, width: 32, height: 32, color: C.textMuted, fontSize: 20, cursor: "pointer", flexShrink: 0 }}>×</button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <ModalSelect label="Firm Preset" value={form.firmPreset} onChange={applyPreset}
            options={[{ value: "custom", label: "Custom (enter manually)" }, ...Object.entries(PROP_FIRM_PRESETS).map(([k, p]) => ({ value: k, label: p.label }))]} />

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            {availableAccounts.length === 0 ? (
              <ModalField label="Account"><div style={{ ...modalInputStyle, color: C.textDim }}>No accounts available</div></ModalField>
            ) : (
              <ModalSelect label="Account" value={form.accountId} onChange={set("accountId")} options={availableAccounts.map(a => ({ value: a.id, label: a.name }))} />
            )}
            <ModalField label="Label">
              <input value={form.label} onChange={e => set("label")(e.target.value)} placeholder="e.g. FLEX 50K" style={modalInputStyle} />
            </ModalField>

            <ModalSelect label="Phases" value={form.phases} onChange={set("phases")} options={PROP_PHASES_OPTIONS} />
            <ModalSelect label="Current Phase" value={form.currentPhase} onChange={set("currentPhase")} options={PROP_CURRENT_PHASE_OPTIONS} />

            <ModalField label="Profit Target ($)">
              <input type="number" value={form.profitTarget} onChange={e => set("profitTarget")(e.target.value)} placeholder="2500" style={modalInputStyle} />
            </ModalField>
            <ModalSelect label="Drawdown Type" value={form.drawdownType} onChange={set("drawdownType")} options={PROP_DRAWDOWN_TYPES} />

            <ModalField label="Max Drawdown ($)">
              <input type="number" value={form.maxDrawdown} onChange={e => set("maxDrawdown")(e.target.value)} placeholder="1500" style={modalInputStyle} />
            </ModalField>
            <ModalField label="Consistency (Best-Day %)">
              <input type="number" value={form.consistencyPct} onChange={e => set("consistencyPct")(e.target.value)} placeholder="40" style={modalInputStyle} />
            </ModalField>

            <ModalField label="Daily Loss Limit ($)">
              <input type="number" value={form.dailyLossLimit} onChange={e => set("dailyLossLimit")(e.target.value)} placeholder="optional" style={modalInputStyle} />
            </ModalField>
            <ModalField label="Min Trading Days">
              <input type="number" value={form.minTradingDays} onChange={e => set("minTradingDays")(e.target.value)} placeholder="0" style={modalInputStyle} />
            </ModalField>
          </div>

          <Btn onClick={save} disabled={!canSave} style={{ width: "100%", justifyContent: "center", marginTop: 4 }}>Save Rules</Btn>
        </div>
      </div>
    </div>
  );
}

function PropRuleProgressBar(pct, color) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div style={{ height: 6, borderRadius: 3, background: C.border, overflow: "hidden", margin: "10px 0 8px" }}>
      <div style={{ height: "100%", width: `${clamped}%`, background: color, borderRadius: 3, transition: "width 0.3s" }} />
    </div>
  );
}

function RuleCard({ rule, state, onEdit }) {
  const m = computePropRuleMetrics(rule, state.trades || []);
  const account = (state.accounts || []).find(a => a.id === rule.accountId);
  const ddColor = m.breached ? C.red : m.bufferRemaining < m.maxDD * 0.3 ? C.yellow : C.accent;
  const consColor = m.consistencyCapDollar == null ? C.textMuted : m.consistencyOk ? C.accent : C.red;
  const daysColor = m.tradingDays >= (rule.minTradingDays || 0) ? C.accent : C.textMuted;

  return (
    <Card style={{ minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18, flexWrap: "wrap", minWidth: 0 }}>
        <span style={{ fontSize: 18, flexShrink: 0 }}>🏆</span>
        <span style={{ fontWeight: 800, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{rule.label}</span>
        <Badge color={C.purple || "#9b6bff"}>{rule.phases}</Badge>
        <Badge color={C.purple || "#9b6bff"}>{rule.currentPhase}</Badge>
        {account && <span style={{ fontSize: 11.5, color: C.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>({account.name})</span>}
        <div style={{ flex: 1, minWidth: 4 }} />
        <button onClick={onEdit} style={{ flexShrink: 0, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 9, color: C.textMuted, padding: "7px 12px", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>⚙ Rules</button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 20 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Profit Target</div>
            <Badge color={m.profitPct >= 100 ? C.accent : C.textMuted}>{m.profitPct >= 0 ? "+" : ""}{m.profitPct.toFixed(0)}%</Badge>
          </div>
          {PropRuleProgressBar(m.profitPct, m.profitPct >= 100 ? C.accent : C.blue)}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, minWidth: 0 }}>
            <span className="mono" style={{ fontWeight: 700, color: m.netProfit >= 0 ? C.accent : C.red, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{moneyFmt(m.netProfit)}</span>
            <span className="mono" style={{ color: C.textDim, whiteSpace: "nowrap", flexShrink: 0 }}>/ {moneyFmt(m.profitTarget)}</span>
          </div>
        </div>

        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Drawdown buffer</div>
              <div style={{ fontSize: 10.5, color: C.textDim }}>{rule.drawdownType}</div>
            </div>
            <Badge color={ddColor}>{m.breached ? "⚠ Breached" : `${moneyFmt(m.bufferRemaining)} safe`}</Badge>
          </div>
          {PropRuleProgressBar(m.maxDD ? (m.bufferRemaining / m.maxDD) * 100 : 0, ddColor)}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, minWidth: 0 }}>
            <span className="mono" style={{ fontWeight: 700, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{moneyFmt(m.bufferRemaining)} room left</span>
            <span className="mono" style={{ color: C.textDim, whiteSpace: "nowrap", flexShrink: 0 }}>max loss {moneyFmt(m.maxDD)}</span>
          </div>
        </div>

        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Consistency</div>
              <div style={{ fontSize: 10.5, color: C.textDim }}>{m.consistencyCapDollar == null ? "no cap set" : `max day ${rule.consistencyPct}% of target`}</div>
            </div>
            <Badge color={consColor}>{m.consistencyCapDollar == null ? "—" : m.consistencyOk ? "✓ OK" : "⚠ Exceeded"}</Badge>
          </div>
          {PropRuleProgressBar(m.consistencyCapDollar ? (m.bestDay / m.consistencyCapDollar) * 100 : 0, consColor)}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, minWidth: 0 }}>
            <span className="mono" style={{ fontWeight: 700, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Best day {moneyFmt(m.bestDay)}</span>
            <span className="mono" style={{ color: C.textDim, whiteSpace: "nowrap", flexShrink: 0 }}>{m.consistencyCapDollar == null ? "no cap" : `cap ${moneyFmt(m.consistencyCapDollar)}`}</span>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginTop: 18, paddingTop: 14, borderTop: `1px solid ${C.border}`, fontSize: 12, color: C.textMuted, minWidth: 0 }}>
        <span>Daily loss limit: <b className="mono" style={{ color: C.text }}>{rule.dailyLossLimit === "" || rule.dailyLossLimit == null ? "Not set" : moneyFmt(rule.dailyLossLimit)}</b></span>
        <span style={{ color: daysColor }}>{m.tradingDays} trading day{m.tradingDays !== 1 ? "s" : ""} (min {rule.minTradingDays || 0})</span>
      </div>
    </Card>
  );
}

function RulesTab({ state, dispatch }) {
  const rules = state.propRules || [];
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const openNew = () => { setEditingRule(null); setModalOpen(true); };
  const openEdit = (r) => { setEditingRule(r); setModalOpen(true); };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap", marginBottom: 20 }}>
        <div style={{ fontSize: 13, color: C.textMuted, maxWidth: 640, lineHeight: 1.5 }}>
          Set a profit target, drawdown, and consistency rule for an evaluation or funded account. Log trades to that account and this tab tracks your remaining buffer automatically.
        </div>
        {(state.accounts || []).length > 0 && <Btn small onClick={openNew}>+ Track Account</Btn>}
      </div>

      {rules.length === 0 ? (
        <Card style={{ textAlign: "center", padding: "60px 20px" }}>
          <div style={{ fontSize: 34, marginBottom: 14, color: C.textDim }}>🛡</div>
          <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 6 }}>No accounts under evaluation tracking yet</div>
          <div style={{ color: C.textMuted, fontSize: 13, marginBottom: 20 }}>Pick an account and set its profit target, drawdown, and consistency rules.</div>
          {(state.accounts || []).length > 0
            ? <Btn onClick={openNew}>+ Track Account</Btn>
            : <div style={{ fontSize: 12.5, color: C.textDim }}>Add a trading account first (Settings → Accounts) to start tracking a rule set.</div>}
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {rules.map(r => <RuleCard key={r.id} rule={r} state={state} onEdit={() => openEdit(r)} />)}
        </div>
      )}

      {modalOpen && <PropRulesModal editing={editingRule} state={state} dispatch={dispatch} onClose={() => setModalOpen(false)} />}
    </div>
  );
}

function Finances({ state, dispatch }) {
  const [tab, setTab] = useState("pnl");
  const TABS = [["pnl", "⚖ P&L"], ["expenses", "$ Expenses"], ["payouts", "⊙ Payouts"], ["lost", "⊘ Lost"], ["rules", "🛡 Rules"]];
  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Prop Firms" subtitle="Track expenses, payouts, and profit from your prop firms." />
      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, width: "fit-content", flexWrap: "wrap", marginBottom: 20 }}>
        {TABS.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ padding: "9px 18px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700,
            background: tab === id ? C.accent : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>
      {tab === "pnl" && <PnLTab state={state} dispatch={dispatch} />}
      {tab === "expenses" && <ExpensesTab state={state} dispatch={dispatch} />}
      {tab === "payouts" && <PayoutsTab state={state} dispatch={dispatch} />}
      {tab === "lost" && <LostTab state={state} />}
      {tab === "rules" && <RulesTab state={state} dispatch={dispatch} />}
    </div>
  );
}

// ─── LIVE CAPITAL ────────────────────────────────────────────────────────────
const TX_TYPES = ["Deposit", "Withdrawal", "Fee"];
const LC_FREQUENCIES = ["Monthly", "Weekly", "Biweekly"];
const LC_GROWTH_STYLES = ["Conservative", "Balanced", "Aggressive"];
const LC_ACCOUNT_PURPOSES = ["Growth Account", "Income Account", "Personal Capital", "Evaluation-to-Live Transition", "Retirement Growth", "Custom"];
const ordinal = (n) => { n = parseInt(n) || 1; const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const moneyFmt = (n) => `${n < 0 ? "-" : ""}$${Math.abs(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const eventMarkerColor = (type) => type === "Withdrawal" ? C.red : type === "Fee" ? C.accent2 : type === "Starting Balance" ? C.purple : C.accent;
const fmtShortDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function LiveCapitalCurve({ points, startingCapital, height = 280 }) {
  const [hover, setHover] = useState(null);
  const byDate = {};
  points.forEach(p => { byDate[p.date] = p; });
  const dates = Object.keys(byDate).sort();
  if (dates.length < 2) return <div style={{ height, display: "flex", alignItems: "center", justifyContent: "center", color: C.textDim, fontSize: 13 }}>Log capital transactions and trades to see your curve</div>;
  const vals = dates.map(d => byDate[d].value);
  const orgVals = dates.map(d => byDate[d].organicValue);
  const max = Math.max(...vals, ...orgVals, startingCapital, 0);
  const min = Math.min(...vals, ...orgVals, startingCapital, 0);
  const range = max - min || 1;
  const padTop = 16, padBottom = 26, padLeft = 50;
  const W = 900;
  const plotH = height - padTop - padBottom;
  const plotW = W - padLeft;
  const x = i => padLeft + (dates.length > 1 ? (i / (dates.length - 1)) * plotW : plotW / 2);
  const y = v => padTop + (1 - (v - min) / range) * plotH;
  const path = vals.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const orgPath = orgVals.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const baseY = y(startingCapital).toFixed(1);

  const ySteps = 4;
  const yLabels = Array.from({ length: ySteps + 1 }, (_, i) => min + (range / ySteps) * i).reverse();
  const xTickEvery = Math.max(1, Math.ceil(dates.length / 8));
  const markerIdxs = dates.map((d, i) => ({ d, i })).filter(({ d, i }) => byDate[d].type !== "Trade" || i === dates.length - 1);
  const strip = Math.max(2, plotW / dates.length);
  const hoverInfo = hover != null ? { d: dates[hover], p: byDate[dates[hover]] } : null;
  const leftPct = hover != null ? (x(hover) / W) * 100 : 0;
  const flip = leftPct > 58;

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${W} ${height}`} style={{ width: "100%", height, display: "block" }} preserveAspectRatio="none" onMouseLeave={() => setHover(null)}>
        <defs><linearGradient id="lcg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={C.accent} stopOpacity="0.28" /><stop offset="100%" stopColor={C.accent} stopOpacity="0" /></linearGradient></defs>
        {yLabels.map((v, i) => {
          const yy = padTop + (i / ySteps) * plotH;
          return (
            <g key={i}>
              <text x={padLeft - 8} y={yy + 4} fill={C.textDim} fontSize="11" textAnchor="end" fontFamily="'Inter',sans-serif">${Math.round(v / 1000)}k</text>
              <line x1={padLeft} x2={W} y1={yy} y2={yy} stroke={C.border} strokeDasharray="4,4" />
            </g>
          );
        })}
        <path d={`${path} L${x(vals.length - 1)},${padTop + plotH} L${padLeft},${padTop + plotH} Z`} fill="url(#lcg)" />
        <line x1={padLeft} y1={baseY} x2={W} y2={baseY} stroke={C.purple} strokeWidth="1.5" strokeDasharray="6,5" />
        <path d={orgPath} fill="none" stroke={C.blue} strokeWidth="2" strokeDasharray="5,4" />
        <path d={path} fill="none" stroke={C.accent} strokeWidth="2.5" />
        {markerIdxs.map(({ d, i }) => {
          const isLast = i === dates.length - 1;
          const isHovered = hover === i;
          return <circle key={d} cx={x(i)} cy={y(byDate[d].value)} r={isHovered ? 6.5 : isLast ? 5.5 : 4.5}
            fill={isHovered ? "#fff" : eventMarkerColor(byDate[d].type)}
            stroke={isHovered ? C.surface : "none"} strokeWidth={isHovered ? 3 : 0} />;
        })}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={padTop} y2={padTop + plotH} stroke={C.textDim} strokeDasharray="3,3" strokeWidth="1" />}
        {dates.map((d, i) => (
          <rect key={d} x={x(i) - strip / 2} y={padTop} width={strip} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {dates.map((d, i) => (i % xTickEvery === 0 || i === dates.length - 1) && (
        <div key={d} style={{ position: "absolute", left: `${(x(i) / W) * 100}%`, bottom: 0, transform: i === 0 ? "translateX(0)" : i === dates.length - 1 ? "translateX(-100%)" : "translateX(-50%)", fontSize: 10, color: C.textDim, whiteSpace: "nowrap" }}>{fmtShortDate(d)}</div>
      ))}
      {hoverInfo && (
        <div style={{
          position: "absolute", top: 8, [flip ? "right" : "left"]: `${flip ? 100 - leftPct : leftPct}%`,
          transform: `translateX(${flip ? "-10px" : "10px"})`, marginLeft: flip ? 0 : 0,
          background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 12, padding: "14px 18px",
          minWidth: 230, boxShadow: "0 10px 30px #000a", pointerEvents: "none", zIndex: 6,
        }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: C.text }}>Net Account Value: <span className="mono">{moneyFmt(hoverInfo.p.value)}</span></div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.blue, marginTop: 4 }}>Organic Growth Curve: <span className="mono">{moneyFmt(hoverInfo.p.organicValue)}</span></div>
          {hoverInfo.p.type && hoverInfo.p.type !== "Trade" && (
            <>
              <div style={{ height: 1, background: C.border, margin: "10px 0" }} />
              <div style={{ fontSize: 13, fontWeight: 700, color: eventMarkerColor(hoverInfo.p.type) }}>{hoverInfo.p.type} — {moneyFmt(hoverInfo.p.amount)}</div>
              <div style={{ fontSize: 12, color: C.textMuted, marginTop: 6 }}>{hoverInfo.p.account || "Live Account"}</div>
              <div style={{ fontSize: 12, color: C.textMuted }}>{fmtDate(hoverInfo.d)}</div>
              {hoverInfo.p.note && <div style={{ fontSize: 11, color: C.textDim, marginTop: 4 }}>{hoverInfo.p.note}</div>}
            </>
          )}
          {hoverInfo.p.type === "Trade" && <div style={{ fontSize: 12, color: C.textDim, marginTop: 8 }}>{fmtDate(hoverInfo.d)} · Trading activity</div>}
        </div>
      )}
    </div>
  );
}

function LiveCapitalOverview({ state, dispatch, setPage }) {
  const s = calcLiveCapitalStats(state);
  const monthly = buildLiveCapitalMonthly(state);
  const paceMonths = monthly.slice(-3);
  const monthlyPace = paceMonths.length ? paceMonths.reduce((a, m) => a + m.netGrowth, 0) / paceMonths.length : 0;
  const estMonths = monthlyPace > 0 && s.profitTargetRemaining > 0 ? Math.ceil(s.profitTargetRemaining / monthlyPace) : null;
  const pendingCount = (state.capitalTransactions || []).filter(t => t.status === "pending").length;
  const [hoverLinkedId, setHoverLinkedId] = useState(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="stat-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 }}>
        <StatCard label="Current Live Capital" value={moneyFmt(s.currentLiveCapital)} color={C.accent} style={{ minWidth: 0 }} />
        <StatCard label="Net Account Change" value={fmt$(s.netAccountChange)} color={s.netAccountChange >= 0 ? C.accent : C.red} sub={`${s.netAccountChangePct.toFixed(1)}%`} style={{ minWidth: 0 }} />
        <StatCard label="Realized Trading Profit" value={fmt$(s.realizedTradingProfit)} color={s.realizedTradingProfit >= 0 ? C.accent : C.red} sub={`${s.realizedPct.toFixed(1)}% · Pure trading performance`} style={{ minWidth: 0 }} />
        <StatCard label="Current Drawdown" value={`${s.currentDrawdownPct.toFixed(1)}%`} color={s.currentDrawdownPct > 0 ? C.red : C.text} sub={moneyFmt(-s.currentDrawdownDollar)} style={{ minWidth: 0 }} />
        <StatCard label="Available Risk Buffer" value={moneyFmt(s.availableRiskBuffer)} color={C.blue} style={{ minWidth: 0 }} />
      </div>

      <Card>
        <SectionLabel>Profit Target Progress</SectionLabel>
        <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 10 }}>{moneyFmt(s.currentLiveCapital)} / {moneyFmt(s.profitGoal)} target reached — {s.profitTargetPct.toFixed(0)}% complete</div>
        <div style={{ height: 10, borderRadius: 6, background: C.border, overflow: "hidden" }}>
          <div style={{ width: `${s.profitTargetPct}%`, height: "100%", background: `linear-gradient(90deg, ${C.blue}, ${C.purple}, ${C.accent2})`, transition: "width 0.3s" }} />
        </div>
        <div style={{ fontSize: 12, color: C.textDim, marginTop: 8 }}>Remaining: {moneyFmt(s.profitTargetRemaining)}</div>
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "flex-start", marginBottom: 6, flexWrap: "wrap", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Live Capital Curve</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Net account value vs. starting capital baseline.</div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Badge color={C.accent}>Net Account Value</Badge>
            <Badge color={C.blue}>Organic Growth</Badge>
            <Badge color={C.purple}>Baseline</Badge>
          </div>
        </div>
        <LiveCapitalCurve points={s.curvePoints} startingCapital={s.startingCapital} />
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}><span>✨</span><span style={{ fontSize: 10, color: C.textDim, fontWeight: 700, letterSpacing: 1.2, textTransform: "uppercase" }}>Capital Growth Intelligence</span></div>
            <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 4 }}>Compounding Projection</div>
            <div style={{ fontSize: 13, color: C.textMuted, lineHeight: 1.5 }}>{monthlyPace > 0 && estMonths != null ? `At your current pace, your account may reach ${moneyFmt(s.profitGoal)} in approximately ${estMonths} month${estMonths !== 1 ? "s" : ""}.` : "Log more months of trades and contributions to estimate your timeline."}</div>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {[["Monthly Pace", fmt$(monthlyPace)], ["Target", moneyFmt(s.profitGoal)], ["Est. Timeline", estMonths != null ? `${estMonths} mo` : "—"]].map(([l, v]) => (
              <div key={l} style={{ background: C.bg, borderRadius: 10, padding: "10px 16px", minWidth: 120 }}>
                <div style={{ fontSize: 10, color: C.textDim, marginBottom: 4 }}>{l}</div>
                <div className="mono" style={{ fontWeight: 800, fontSize: 16 }}>{v}</div>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "18px 20px 4px" }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Monthly Capital Breakdown</div>
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>See whether growth is coming from trading skill, contributions, or withdrawals.</div>
        </div>
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 680 }}>
            <thead><tr>{["Month", "Trading Net P&L", "Contributions", "Withdrawals", "Net Growth", "Ending Balance"].map((h, i) => <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "10px 20px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>)}</tr></thead>
            <tbody>
              {monthly.map(m => (
                <tr key={m.key} style={{ borderBottom: `1px solid ${C.border}20` }}>
                  <td style={{ padding: "11px 20px", fontWeight: 700 }}>{m.label}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: m.tradingPnl >= 0 ? C.accent : C.red }} className="mono">{fmt$(m.tradingPnl)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: m.contributions ? C.accent : C.textMuted }} className="mono">{moneyFmt(m.contributions)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", color: m.withdrawals ? C.red : C.textMuted }} className="mono">{m.withdrawals ? "-" + moneyFmt(m.withdrawals) : "$0.00"}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right", fontWeight: 700, color: m.netGrowth >= 0 ? C.accent : C.red }} className="mono">{fmt$(m.netGrowth)}</td>
                  <td style={{ padding: "11px 20px", textAlign: "right" }} className="mono">{moneyFmt(m.endingBalance)}</td>
                </tr>
              ))}
              {monthly.length === 0 && <tr><td colSpan={6} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No capital history yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 14, gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Drawdown Protection</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Risk guardrails and capital preservation metrics.</div>
          </div>
          <Badge color={s.capitalVolatility === "High" ? C.red : s.capitalVolatility === "Medium" ? C.yellow : C.accent}>{s.currentDrawdownPct > 0 ? "At Risk" : "Stable"}</Badge>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, marginBottom: 12 }}>
          {[
            ["Current Drawdown", `${s.currentDrawdownPct.toFixed(1)}%`],
            ["Max Drawdown Reached", moneyFmt(s.maxDD)],
            ["Daily Loss Used", `${s.dailyLossUsedPct.toFixed(1)}%`],
            ["Weekly Loss Used", `${s.weeklyLossUsedPct.toFixed(1)}%`],
            ["Recovery Required", `${s.recoveryRequiredPct.toFixed(1)}%`],
            ["Available Risk Buffer", moneyFmt(s.availableRiskBuffer)],
          ].map(([label, val]) => (
            <div key={label} style={{ background: C.bg, borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>{label}</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 800 }}>{val}</div>
            </div>
          ))}
        </div>
        <div style={{ background: C.bg, borderRadius: 10, padding: 14, marginBottom: 12 }}>
          <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Capital Volatility</div>
          <div style={{ fontSize: 15, fontWeight: 800, color: s.capitalVolatility === "High" ? C.red : s.capitalVolatility === "Medium" ? C.yellow : C.accent }}>{s.capitalVolatility}</div>
        </div>
        <div style={{ fontSize: 12, color: s.currentDrawdownPct > 0 ? C.yellow : C.accent, display: "flex", alignItems: "center", gap: 6 }}>
          {s.currentDrawdownPct > 0 ? "⚠ Monitor drawdown closely — you're below your recent equity peak." : "🛡 No capital protection warnings right now."}
        </div>
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap", marginBottom: 4 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Linked Account Trading Summary</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Performance metrics from trades connected to this live capital account.</div>
          </div>
          <div style={{ minWidth: 200 }}>
            <Sel label="Trades counted" value={s.linkedAccount} onChange={v => dispatch({ type: "SET_LIVE_CAPITAL", data: { linkedAccount: v } })}
              options={[{ value: "all", label: "All Accounts" }, ...state.accounts.map(a => ({ value: a.id, label: a.name }))]} />
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 14, marginTop: 14 }}>
          <div><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Total Linked Trades</div><div className="mono" style={{ fontSize: 20, fontWeight: 800 }}>{s.linkedTrades.length}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>{s.linkedAccount === "all" ? "All accounts" : (state.accounts.find(a => a.id === s.linkedAccount)?.name || "Selected account")}</div></div>
          <div><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Win Rate</div><div className="mono" style={{ fontSize: 20, fontWeight: 800, color: C.accent }}>{s.tradeStats.winRate.toFixed(1)}%</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>{s.tradeStats.winRate >= 60 ? "Strong consistency" : "Room to improve"}</div></div>
          <div><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Realized Trading Profit</div><div className="mono" style={{ fontSize: 20, fontWeight: 800, color: s.realizedTradingProfit >= 0 ? C.accent : C.red }}>{fmt$(s.realizedTradingProfit)}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Excludes deposits/withdrawals</div></div>
          <div><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Profit Factor</div><div className="mono" style={{ fontSize: 20, fontWeight: 800 }}>{s.tradeStats.profitFactor >= 99 ? "∞" : s.tradeStats.profitFactor.toFixed(2)}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Gross wins ÷ gross losses</div></div>
          <div><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 }}>Best Trade</div><div className="mono" style={{ fontSize: 16, fontWeight: 800, color: C.accent }}>{s.bestTrade ? `${s.bestTrade.symbol} ${fmt$(s.bestTrade.pnl)}` : "—"}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Highest winner</div></div>
        </div>

        <div style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
          <div style={{ fontSize: 10, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.2, marginBottom: 10 }}>Trades Counted Toward This Balance</div>
          {s.linkedTrades.length === 0 ? (
            <div style={{ padding: "24px 0", textAlign: "center", color: C.textDim, fontSize: 13 }}>
              No trades logged for {s.linkedAccount === "all" ? "any account" : (state.accounts.find(a => a.id === s.linkedAccount)?.name || "this account")} yet.<br />
              Log a trade or import your history and it'll appear here automatically.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 520 }}>
                <thead><tr>{["Date", "Symbol", "Direction", "Outcome", "P&L"].map((h, i) => <th key={h} style={{ textAlign: i === 4 ? "right" : "left", padding: "8px 12px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>)}</tr></thead>
                <tbody>
                  {s.linkedTrades.slice(0, 8).map(t => (
                    <tr key={t.id} onClick={() => setPage && setPage("journal")}
                      onMouseEnter={() => setHoverLinkedId(t.id)} onMouseLeave={() => setHoverLinkedId(null)}
                      style={{ borderTop: hoverLinkedId === t.id ? `1px solid ${C.accent}` : "1px solid transparent", borderBottom: hoverLinkedId === t.id ? `1px solid ${C.accent}` : `1px solid ${C.border}20`, cursor: setPage ? "pointer" : "default", background: hoverLinkedId === t.id ? C.surfaceHigh : "transparent", transition: "background 0.12s, border-color 0.12s" }}>
                      <td style={{ padding: "9px 12px", fontSize: 13, whiteSpace: "nowrap" }}>
                        {hoverLinkedId === t.id && setPage
                          ? <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.accentDim, color: C.accent, borderRadius: 7, padding: "4px 10px", fontWeight: 700, fontSize: 12 }}>👁 See details</span>
                          : fmtDate(t.date)}
                      </td>
                      <td style={{ padding: "9px 12px", fontSize: 13, fontWeight: 700 }}>{t.symbol}</td>
                      <td style={{ padding: "9px 12px" }}><Badge color={t.direction === "Long" ? C.accent : C.red}>{t.direction}</Badge></td>
                      <td style={{ padding: "9px 12px" }}><Badge color={outcomeColor(t.outcome, t.pnl)}>{t.outcome}</Badge></td>
                      <td style={{ padding: "9px 12px", textAlign: "right", fontWeight: 700, color: outcomeColor(t.outcome, t.pnl) }} className="mono">{fmt$(t.pnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {s.linkedTrades.length > 8 && <div style={{ fontSize: 11, color: C.textDim, marginTop: 8 }}>+{s.linkedTrades.length - 8} more trade{s.linkedTrades.length - 8 !== 1 ? "s" : ""} counted toward this balance.</div>}
            </div>
          )}
        </div>
        {setPage && <Btn small variant="ghost" style={{ marginTop: 16 }} onClick={() => setPage("journal")}>View trades →</Btn>}
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}><span>⬡</span><span style={{ fontWeight: 700, fontSize: 15 }}>Capital Growth Intelligence</span></div>
        <div style={{ fontSize: 12, color: C.textDim, marginBottom: 16 }}>A simple read on whether growth is coming from trading skill or outside capital.</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14 }}>
          <div style={{ background: C.bg, borderRadius: 10, padding: 16 }}><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>Organic Trading Growth</div><div className="mono" style={{ fontSize: 22, fontWeight: 800, color: s.organicTradingGrowth >= 0 ? C.accent : C.red }}>{fmt$(s.organicTradingGrowth)}</div></div>
          <div style={{ background: C.bg, borderRadius: 10, padding: 16 }}><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>Contribution-Assisted Growth</div><div className="mono" style={{ fontSize: 22, fontWeight: 800, color: C.accent }}>{fmt$(s.contributionAssistedGrowth)}</div></div>
          <div style={{ background: C.bg, borderRadius: 10, padding: 16 }}><div style={{ fontSize: 10, color: C.textDim, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>Net Contributions</div><div className="mono" style={{ fontSize: 22, fontWeight: 800 }}>{fmt$(s.netContributions)}</div></div>
        </div>
      </Card>
    </div>
  );
}

function LiveCapitalSetup({ state, dispatch }) {
  const lc = state.liveCapital;
  const [starting, setStarting] = useState(lc.startingCapital);
  const [goal, setGoal] = useState(lc.profitGoal);
  const [saved, setSaved] = useState(false);
  const [advOpen, setAdvOpen] = useState(true);
  const [contrib, setContrib] = useState(lc.contribution);
  const [withdraw, setWithdraw] = useState(lc.withdrawal);
  const [risk, setRisk] = useState({ dailyLossLimit: lc.dailyLossLimit, weeklyLossLimit: lc.weeklyLossLimit, maxDrawdownLimit: lc.maxDrawdownLimit, softWarningThreshold: lc.softWarningThreshold, growthStyle: lc.growthStyle, accountPurpose: lc.accountPurpose });

  const flash = () => { setSaved(true); setTimeout(() => setSaved(false), 1800); };
  const saveTargets = () => { dispatch({ type: "SET_LIVE_CAPITAL", data: { startingCapital: parseFloat(starting) || 0, profitGoal: parseFloat(goal) || 0 } }); flash(); };
  const saveContrib = (next) => { setContrib(next); dispatch({ type: "SET_LIVE_CAPITAL", data: { contribution: next } }); };
  const saveWithdraw = (next) => { setWithdraw(next); dispatch({ type: "SET_LIVE_CAPITAL", data: { withdrawal: next } }); };
  const saveRisk = (next) => { setRisk(next); dispatch({ type: "SET_LIVE_CAPITAL", data: next }); };
  const dayOptions = Array.from({ length: 28 }, (_, i) => ({ value: i + 1, label: `${ordinal(i + 1)} day of month` }));

  const AutoToggle = ({ on, onClick, label, hint }) => (
    <div onClick={onClick} style={{ display: "flex", alignItems: "center", gap: 12, background: on ? C.accentDim : C.bg, border: `1px solid ${on ? C.accent + "44" : C.border}`, borderRadius: 10, padding: 14, cursor: "pointer", marginBottom: 14 }}>
      <div style={{ width: 38, height: 22, borderRadius: 12, background: on ? C.accent : C.border, position: "relative", flexShrink: 0, transition: "background 0.15s" }}>
        <div style={{ width: 16, height: 16, borderRadius: "50%", background: "#fff", position: "absolute", top: 3, left: on ? 19 : 3, transition: "left 0.15s" }} />
      </div>
      <div><div style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>{label} {on && <Badge color={C.accent}>ON</Badge>}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>{hint}</div></div>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 6, gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>⚏ Capital Rules &amp; Targets</div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Configure the core capital baseline and optional risk guardrails.</div>
          </div>
          {saved && <Badge color={C.accent}>Saved</Badge>}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginTop: 14 }}>
          <div>
            <div style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>💲 Starting Capital <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· Core capital target</span></div>
            <input type="number" value={starting} onChange={e => setStarting(e.target.value)} onBlur={saveTargets} style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none" }} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>◎ Profit Goal <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· Core capital target</span></div>
            <input type="number" value={goal} onChange={e => setGoal(e.target.value)} onBlur={saveTargets} style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none" }} />
          </div>
          <div style={{ gridColumn: "1/-1" }}>
            <div style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>📈 Trades Counted Toward This Balance <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· Which trading account's P&amp;L feeds Live Capital</span></div>
            <select value={lc.linkedAccount || "all"} onChange={e => dispatch({ type: "SET_LIVE_CAPITAL", data: { linkedAccount: e.target.value } })} style={{ width: "100%", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, padding: "10px 14px", fontSize: 14, outline: "none", cursor: "pointer" }}>
              <option value="all">All Accounts</option>
              {state.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <div style={{ fontSize: 11, color: C.textDim, marginTop: 6 }}>Trades are added automatically the moment you log or import them under the selected account — there's nothing extra to do on this page.</div>
          </div>
        </div>
      </Card>

      <Card>
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14 }}>📅 Monthly Contribution Automation</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 14 }}>
          <Inp label="Monthly Contribution" type="number" value={contrib.amount} onChange={v => saveContrib({ ...contrib, amount: parseFloat(v) || 0 })} />
          <Sel label="Frequency" value={contrib.frequency} onChange={v => saveContrib({ ...contrib, frequency: v })} options={LC_FREQUENCIES} />
          <Sel label="Day of month" value={contrib.day} onChange={v => saveContrib({ ...contrib, day: parseInt(v) })} options={dayOptions} />
          <Inp label="Start date" type="date" value={contrib.startDate} onChange={v => saveContrib({ ...contrib, startDate: v })} />
        </div>
        <AutoToggle on={contrib.autoAdd} onClick={() => saveContrib({ ...contrib, autoAdd: !contrib.autoAdd })} label="Automatically add this contribution" hint="When enabled, DR. JOURNAL will create and manage the deposit plan from these settings." />
        <div style={{ background: C.bg, borderRadius: 10, padding: 16 }}>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}><Badge color={C.accent}>Deposit</Badge><Badge color={C.blue}>Auto-add</Badge></div>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>Deposit plan</div>
          <div style={{ fontSize: 13, color: C.textMuted }}>{moneyFmt(parseFloat(contrib.amount) || 0)} · {contrib.frequency} · {ordinal(contrib.day)} day of month</div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Live Account · Starts {contrib.startDate}</div>
        </div>
      </Card>

      <Card>
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14 }}>📅 Monthly Withdrawal Automation</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 14 }}>
          <Inp label="Monthly Withdrawal" type="number" value={withdraw.amount} onChange={v => saveWithdraw({ ...withdraw, amount: parseFloat(v) || 0 })} />
          <Sel label="Frequency" value={withdraw.frequency} onChange={v => saveWithdraw({ ...withdraw, frequency: v })} options={LC_FREQUENCIES} />
          <Sel label="Day of month" value={withdraw.day} onChange={v => saveWithdraw({ ...withdraw, day: parseInt(v) })} options={dayOptions} />
          <Inp label="Start date" type="date" value={withdraw.startDate} onChange={v => saveWithdraw({ ...withdraw, startDate: v })} />
        </div>
        <AutoToggle on={withdraw.autoAdd} onClick={() => saveWithdraw({ ...withdraw, autoAdd: !withdraw.autoAdd })} label="Automatically add this withdrawal" hint="When enabled, DR. JOURNAL will create and manage the withdrawal plan from these settings." />
        <div style={{ background: C.bg, borderRadius: 10, padding: 16 }}>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}><Badge color={C.purple}>Withdrawal</Badge><Badge color={C.blue}>Auto-add</Badge></div>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>Withdrawal plan</div>
          <div style={{ fontSize: 13, color: C.textMuted }}>{moneyFmt(parseFloat(withdraw.amount) || 0)} · {withdraw.frequency} · {ordinal(withdraw.day)} day of month</div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Live Account · Starts {withdraw.startDate}</div>
        </div>
      </Card>

      <Card>
        <div onClick={() => setAdvOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
          <span>🛡</span>
          <div style={{ flex: 1 }}><div style={{ fontWeight: 700, fontSize: 15 }}>Advanced Risk Settings (Optional)</div><div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>Loss limits, growth style, account purpose, and withdrawal goals.</div></div>
          <span style={{ color: C.textMuted, fontSize: 13 }}>{advOpen ? "▴" : "▾"}</span>
        </div>
        {advOpen && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14, marginTop: 18 }}>
            <Inp label="Daily Loss Limit" type="number" value={risk.dailyLossLimit} onChange={v => saveRisk({ ...risk, dailyLossLimit: parseFloat(v) || 0 })} />
            <Inp label="Weekly Loss Limit" type="number" value={risk.weeklyLossLimit} onChange={v => saveRisk({ ...risk, weeklyLossLimit: parseFloat(v) || 0 })} />
            <Inp label="Max Drawdown Limit" type="number" value={risk.maxDrawdownLimit} onChange={v => saveRisk({ ...risk, maxDrawdownLimit: parseFloat(v) || 0 })} />
            <Inp label="Soft Warning Threshold %" type="number" value={risk.softWarningThreshold} onChange={v => saveRisk({ ...risk, softWarningThreshold: parseFloat(v) || 0 })} />
            <Sel label="Capital Growth Style" value={risk.growthStyle} onChange={v => saveRisk({ ...risk, growthStyle: v })} options={LC_GROWTH_STYLES} />
            <Sel label="Account Purpose" value={risk.accountPurpose} onChange={v => saveRisk({ ...risk, accountPurpose: v })} options={LC_ACCOUNT_PURPOSES} />
          </div>
        )}
      </Card>
    </div>
  );
}

function LiveCapitalTransactions({ state, dispatch }) {
  const [account, setAccount] = useState("Live Account");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [type, setType] = useState("Deposit");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const accountOptions = ["Live Account", ...state.accounts.map(a => a.name)];

  const addTx = () => {
    if (!amount) return;
    dispatch({ type: "ADD_CAPITAL_TX", tx: { id: `ct${Date.now()}`, date, type, amount: parseFloat(amount) || 0, account, note, status: "completed" } });
    setAmount(""); setNote("");
  };

  const sorted = [...(state.capitalTransactions || [])].sort((a, b) => new Date(b.date) - new Date(a.date));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Card>
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>Capital Transactions</div>
        <div style={{ fontSize: 12, color: C.textDim, marginBottom: 16 }}>Deposits, withdrawals, fees, transfers, and balance corrections.</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, alignItems: "end" }}>
          <Sel label="Account" value={account} onChange={setAccount} options={accountOptions} />
          <Inp label="Date" type="date" value={date} onChange={setDate} />
          <Sel label="Type" value={type} onChange={setType} options={TX_TYPES} />
          <Inp label="Amount" type="number" value={amount} onChange={setAmount} placeholder="0.00" />
          <Inp label="Note" value={note} onChange={setNote} placeholder="Optional note" />
          <Btn onClick={addTx} style={{ justifyContent: "center", minWidth: 0 }}>+ Add</Btn>
        </div>
        <div style={{ fontSize: 11, color: C.textDim, marginTop: 8 }}>Deposits add new external capital; withdrawals and fees reduce your live balance.</div>
      </Card>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "18px 20px 4px" }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Transaction History</div>
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 2 }}>View and manage recent capital transactions.</div>
        </div>
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 780 }}>
            <thead><tr>{["Date", "Type", "Amount", "Account", "Note", "Actions"].map((h, i) => <th key={h} style={{ textAlign: i === 2 ? "right" : "left", padding: "10px 20px", fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", borderBottom: `1px solid ${C.border}` }}>{h}</th>)}</tr></thead>
            <tbody>
              {sorted.map(t => {
                const isPending = t.status === "pending";
                const isNeg = t.type === "Withdrawal" || t.type === "Fee";
                return (
                  <tr key={t.id} style={{ borderBottom: `1px solid ${C.border}20` }}>
                    <td style={{ padding: "12px 20px", whiteSpace: "nowrap" }}>{t.date}</td>
                    <td style={{ padding: "12px 20px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>{t.type}</span>
                        {isPending && <Badge color={C.yellow}>SCHEDULED (PENDING)</Badge>}
                        {!isPending && t.type === "Withdrawal" && <Badge color={C.textMuted}>WITHDRAWN</Badge>}
                        {!isPending && t.type === "Deposit" && !t.isStartingBalance && <Badge color={C.accent}>DEPOSITED</Badge>}
                      </div>
                    </td>
                    <td style={{ padding: "12px 20px", textAlign: "right", color: isNeg ? C.red : C.accent, fontWeight: 700 }} className="mono">{isNeg ? "-" : ""}{moneyFmt(parseFloat(t.amount) || 0)}</td>
                    <td style={{ padding: "12px 20px" }}>{t.account}</td>
                    <td style={{ padding: "12px 20px", color: C.textMuted, fontSize: 12, maxWidth: 280 }}>{t.note || "—"}</td>
                    <td style={{ padding: "12px 20px" }}>
                      {isPending ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                          <Btn small variant="success" onClick={() => dispatch({ type: "UPDATE_CAPITAL_TX", id: t.id, data: { status: "completed" } })}>✓ Mark Complete</Btn>
                          <Btn small variant="ghost" onClick={() => dispatch({ type: "DELETE_CAPITAL_TX", id: t.id })}>⊗ Cancel</Btn>
                        </div>
                      ) : (
                        <div style={{ display: "flex", gap: 6 }}>
                          <button onClick={() => dispatch({ type: "DELETE_CAPITAL_TX", id: t.id })} style={{ width: 28, height: 28, borderRadius: 7, border: "none", background: C.redDim, color: C.red, cursor: "pointer", fontSize: 12 }}>🗑️</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {sorted.length === 0 && <tr><td colSpan={6} style={{ padding: 24, textAlign: "center", color: C.textDim }}>No transactions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ─── CAPITAL ALERTS (proactive discipline / pacing / risk reminders) ────────
function buildCapitalAlerts(state) {
  const s = calcLiveCapitalStats(state);
  const monthly = buildLiveCapitalMonthly(state);
  const paceMonths = monthly.slice(-3);
  const monthlyPace = paceMonths.length ? paceMonths.reduce((a, m) => a + m.netGrowth, 0) / paceMonths.length : 0;
  const estMonths = monthlyPace > 0 && s.profitTargetRemaining > 0 ? Math.ceil(s.profitTargetRemaining / monthlyPace) : null;
  const softPct = state.liveCapital?.softWarningThreshold || 80;
  const riskUsedPct = Math.max(s.dailyLossUsedPct, s.weeklyLossUsedPct, s.currentDrawdownPct);
  const riskHealthy = riskUsedPct < softPct;
  const paceHealthy = estMonths != null && estMonths <= 18;

  const alerts = [
    {
      id: "risk",
      tone: riskHealthy ? "good" : "bad",
      title: "Risk Status",
      message: riskHealthy ? "Risk levels currently healthy." : `Risk usage at ${riskUsedPct.toFixed(0)}% of your soft warning threshold — size down.`,
    },
    {
      id: "pace",
      tone: paceHealthy ? "good" : "bad",
      title: "Goal Pace Warning",
      message: paceHealthy ? `On pace to hit your target in ~${estMonths} month${estMonths !== 1 ? "s" : ""}.` : "At current pace, your target may be delayed.",
    },
  ];
  if (s.currentDrawdownPct > 0 && s.availableRiskBuffer < (state.liveCapital?.maxDrawdownLimit || 0) * 0.25) {
    alerts.push({ id: "buffer", tone: "bad", title: "Risk Buffer Low", message: "Available risk buffer is running low relative to your max drawdown limit." });
  }
  return alerts;
}

function CapitalAlertsPanel({ state, onClose, dismissed, onDismiss, onSnooze }) {
  const alerts = buildCapitalAlerts(state).filter(a => !dismissed[a.id] || dismissed[a.id] < Date.now());
  return (
    <div className="fade-in" style={{ position: "absolute", top: "calc(100% + 10px)", right: 0, width: 340, maxWidth: "90vw", zIndex: 60, background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: 16, padding: 20, boxShadow: "0 20px 50px #000c" }}>
      <div style={{ display: "flex", alignItems: "flex-start", marginBottom: 14 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>Capital Alerts</div>
          <div style={{ fontSize: 12, color: C.textMuted, marginTop: 4, lineHeight: 1.5 }}>Proactive capital discipline, pacing, and risk reminders.</div>
        </div>
        <button onClick={onClose} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 18, cursor: "pointer" }}>×</button>
      </div>
      {alerts.length === 0 && <div style={{ fontSize: 13, color: C.textDim, padding: "10px 0" }}>No active alerts. 🎉</div>}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {alerts.map(a => {
          const good = a.tone === "good";
          const color = good ? C.accent : C.accent2;
          return (
            <div key={a.id} style={{ background: good ? `${C.accent}12` : `${C.accent2}12`, border: `1px solid ${color}45`, borderRadius: 12, padding: 14 }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 8 }}>
                <span style={{ fontSize: 15, color, marginTop: 1 }}>{good ? "🕐" : "⚠"}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: C.text }}>{a.title}</div>
                  <div style={{ fontSize: 12.5, color, marginTop: 4, lineHeight: 1.5 }}>{a.message}</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 14, marginLeft: 25 }}>
                <button onClick={() => onSnooze(a.id)} style={{ background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12, fontWeight: 600, padding: "6px 12px", cursor: "pointer" }}>Snooze 3 days</button>
                <button onClick={() => onDismiss(a.id)} style={{ background: "none", border: "none", color: C.textMuted, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>Dismiss</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LiveCapital({ state, dispatch, setPage }) {
  const [tab, setTab] = useState("overview");
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [dismissed, setDismissed] = useState({});
  const pendingCount = (state.capitalTransactions || []).filter(t => t.status === "pending").length;
  const activeAlertCount = buildCapitalAlerts(state).filter(a => !dismissed[a.id] || dismissed[a.id] < Date.now()).length;
  const dismissAlert = (id) => setDismissed(d => ({ ...d, [id]: Infinity }));
  const snoozeAlert = (id) => setDismissed(d => ({ ...d, [id]: Date.now() + 3 * 24 * 60 * 60 * 1000 }));
  const TABS = [["overview", "Overview"], ["setup", "Setup & Automation"], ["transactions", "Transactions"]];
  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Live Capital" subtitle="Track live capital, drawdown, risk buffer, and account growth." actions={
        <div style={{ display: "flex", gap: 8, alignItems: "center", position: "relative" }}>
          <Badge color={C.blue}>Live Account</Badge>
          {pendingCount > 0 && <Badge color={C.purple}>{pendingCount} Pending</Badge>}
          <button onClick={() => setAlertsOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 7, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 999, color: C.text, fontSize: 12, fontWeight: 700, padding: "8px 14px", cursor: "pointer" }}>
            🔔 {activeAlertCount} Alert{activeAlertCount !== 1 ? "s" : ""}
          </button>
          {alertsOpen && <CapitalAlertsPanel state={state} onClose={() => setAlertsOpen(false)} dismissed={dismissed} onDismiss={dismissAlert} onSnooze={snoozeAlert} />}
        </div>
      } />

      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, width: "fit-content", flexWrap: "wrap", marginBottom: 20 }}>
        {TABS.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ padding: "9px 18px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700, background: tab === id ? C.accent : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>

      {tab === "overview" && <LiveCapitalOverview state={state} dispatch={dispatch} setPage={setPage} />}
      {tab === "setup" && <LiveCapitalSetup state={state} dispatch={dispatch} />}
      {tab === "transactions" && <LiveCapitalTransactions state={state} dispatch={dispatch} />}
    </div>
  );
}

// ─── LOCAL BACKUPS (recovery, independent of Supabase) ───────────────────────
function LocalBackupsList({ state, dispatch, notify }) {
  const [confirmIdx, setConfirmIdx] = useState(null);
  const snapshots = state.currentUser?.id ? getSnapshots(state.currentUser.id) : [];
  if (!snapshots.length) return <div style={{ fontSize: 12, color: C.textDim }}>No local backups yet — they're created automatically as you use the app.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {snapshots.map((snap, i) => {
        const t = snap.state.trades?.length || 0;
        const confirming = confirmIdx === i;
        return (
          <div key={snap.savedAt} style={{ display: "flex", alignItems: "center", gap: 10, background: C.surfaceHigh, borderRadius: 9, padding: "10px 14px", flexWrap: "wrap" }}>
            <div style={{ flex: 1, fontSize: 13, minWidth: 180 }}>
              <div style={{ fontWeight: 600 }}>{new Date(snap.savedAt).toLocaleString()}</div>
              <div style={{ fontSize: 11, color: C.textDim }}>{t} trade{t !== 1 ? "s" : ""} · {snap.state.accounts?.length || 0} account{(snap.state.accounts?.length || 0) !== 1 ? "s" : ""}</div>
            </div>
            {confirming ? (
              <>
                <Btn small variant="danger" onClick={() => { dispatch({ type: "IMPORT_DATA", data: { ...snap.state, currentUser: state.currentUser } }); notify("✓ Backup restored."); setConfirmIdx(null); }}>Confirm Restore</Btn>
                <Btn small variant="ghost" onClick={() => setConfirmIdx(null)}>Cancel</Btn>
              </>
            ) : (
              <Btn small variant="ghost" onClick={() => setConfirmIdx(i)}>Restore</Btn>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── SETTINGS ─────────────────────────────────────────────────────────────────
// Color-picker panel for the Custom theme — 4 colors (background, card,
// accent, text) are all a person needs to pick; buildCustomBase/buildCustomTheme
// derive the rest (borders, muted text, hover states) automatically.
function CustomThemeEditor({ state, dispatch }) {
  const c = { ...DEFAULT_CUSTOM_THEME, ...state.customTheme };
  const setColor = (key, value) => dispatch({ type: "SET_CUSTOM_THEME", colors: { [key]: value } });
  const fields = [
    { key: "bg", label: "Background" },
    { key: "surface", label: "Card" },
    { key: "accent", label: "Accent" },
    { key: "text", label: "Text" },
  ];
  return (
    <div style={{ marginTop: 4 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, maxWidth: 600, marginBottom: 14 }}>
        {fields.map(f => (
          <div key={f.key} style={{ display: "flex", alignItems: "center", gap: 10, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, padding: "8px 10px" }}>
            <label style={{ position: "relative", width: 34, height: 34, borderRadius: 8, overflow: "hidden", border: `1px solid ${C.border}`, flexShrink: 0, cursor: "pointer", background: c[f.key] }}>
              <input type="color" value={c[f.key]} onChange={e => setColor(f.key, e.target.value)} style={{ position: "absolute", inset: -4, width: "calc(100% + 8px)", height: "calc(100% + 8px)", border: "none", padding: 0, cursor: "pointer" }} />
            </label>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 10.5, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5 }}>{f.label}</div>
              <input value={c[f.key]} onChange={e => { const v = e.target.value; if (/^#[0-9a-fA-F]{0,6}$/.test(v)) setColor(f.key, v); }}
                className="mono" style={{ background: "transparent", border: "none", color: C.text, fontSize: 13, fontWeight: 700, outline: "none", width: "100%", padding: 0 }} />
            </div>
          </div>
        ))}
      </div>
      <Btn small variant="ghost" onClick={() => dispatch({ type: "SET_CUSTOM_THEME", colors: DEFAULT_CUSTOM_THEME })}>Reset to defaults</Btn>
    </div>
  );
}

function Settings({ state, dispatch }) {
  const { accounts = [], sessions = [], emotions = [] } = state;
  const [newAccName, setNewAccName] = useState(""), [newAccType, setNewAccType] = useState("Funded"), [newAccColor, setNewAccColor] = useState(ACCOUNT_COLORS[0]);
  const [editingAccId, setEditingAccId] = useState(null);
  const [editAccName, setEditAccName] = useState(""), [editAccType, setEditAccType] = useState("Funded"), [editAccColor, setEditAccColor] = useState(ACCOUNT_COLORS[0]);
  const [newSession, setNewSession] = useState(""), [newEmotion, setNewEmotion] = useState("");
  const [clearAllConfirm, setClearAllConfirm] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [toast, setToast] = useState("");
  const [displayNameInput, setDisplayNameInput] = useState(state.currentUser?.name || "");
  const [handleInput, setHandleInput] = useState(state.userHandle || "");
  const [handleError, setHandleError] = useState("");
  const avatarFileRef = useRef();
  const [traderSearch, setTraderSearch] = useState("");
  const [traderResults, setTraderResults] = useState([]);
  const [traderSearching, setTraderSearching] = useState(false);
  const [viewingHandle, setViewingHandle] = useState(null);
  const [copiedProfileLink, setCopiedProfileLink] = useState(false);
  useEffect(() => {
    const q = traderSearch.trim();
    if (!q) { setTraderResults([]); return; }
    setTraderSearching(true);
    const t = setTimeout(() => {
      searchPublicProfiles(q).then(r => { setTraderResults(r); setTraderSearching(false); });
    }, 350);
    return () => clearTimeout(t);
  }, [traderSearch]);
  const [newPassword, setNewPassword] = useState(""), [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState(""), [savingPassword, setSavingPassword] = useState(false);
  const fileRef = useRef();
  const watermarkRef = useRef();
  const notify = (msg) => { setToast(msg); setTimeout(() => setToast(""), 3000); };

  const addAccount = () => {
    if (!newAccName) return;
    if (!canAddAccount(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); return; }
    dispatch({ type: "ADD_ACCOUNT", account: { id: `acc${Date.now()}`, name: newAccName, type: newAccType, color: newAccColor } });
    setNewAccName(""); setNewAccType("Funded");
  };

  const saveDisplayName = async () => {
    const name = displayNameInput.trim();
    if (!name) return;
    const { error } = await supabase.auth.updateUser({ data: { name } });
    if (error) { notify("Couldn't update name. Try again."); return; }
    dispatch({ type: "SET_USER_NAME", name });
    notify("✓ Display name updated.");
  };

  const saveHandle = () => {
    const raw = handleInput.trim().replace(/^@/, "");
    if (!raw) { dispatch({ type: "SET_USER_HANDLE", handle: "" }); setHandleError(""); notify("✓ Handle removed."); return; }
    if (!/^[a-z0-9_]{3,20}$/i.test(raw)) { setHandleError("3-20 characters — letters, numbers, and underscores only."); return; }
    setHandleError("");
    dispatch({ type: "SET_USER_HANDLE", handle: raw.toLowerCase() });
    notify("✓ Handle updated.");
  };
  const handleAvatarUpload = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => { dispatch({ type: "SET_PROFILE_AVATAR", dataUrl: e.target.result }); notify("✓ Profile picture updated."); };
    reader.readAsDataURL(file);
  };

  const updatePassword = async () => {
    setPasswordError("");
    if (newPassword.length < 6) { setPasswordError("Password must be at least 6 characters."); return; }
    if (newPassword !== confirmPassword) { setPasswordError("Passwords don't match."); return; }
    setSavingPassword(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setSavingPassword(false);
    if (error) { setPasswordError(error.message || "Couldn't update password. Try again."); return; }
    setNewPassword(""); setConfirmPassword("");
    notify("✓ Password updated.");
  };

  const theme = state.theme || { name: "Neon", mode: "night" };
  const setThemeMode = (mode) => dispatch({ type: "SET_THEME", theme: { mode } });
  const setThemeName = (name) => dispatch({ type: "SET_THEME", theme: { name } });
  const handleWatermarkUpload = (file) => {
    if (!file) return;
    if (!isPlus(state)) { dispatch({ type: "OPEN_MODAL", modal: "upgrade" }); return; }
    const reader = new FileReader();
    reader.onload = e => dispatch({ type: "SET_WATERMARK", watermark: { dataUrl: e.target.result, mode: "custom" } });
    reader.readAsDataURL(file);
  };

  // Export handlers
  const exportJSON = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "dr_journal_backup.json"; a.click();
  };

  const exportCSV = () => {
    const headers = ["date", "symbol", "direction", "outcome", "entry", "exit", "size", "pnl", "pips", "setup", "session", "mood", "notes", "account"];
    const rows = state.trades.map(t => headers.map(h => {
      const v = h === "account" ? (accounts.find(a => a.id === t.account)?.name || t.account) : t[h];
      return JSON.stringify(v ?? "");
    }).join(","));
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "dr_journal_trades.csv"; a.click();
  };

  const exportHTML = async () => {
    const stats = calcStats(state.trades);
    const rows = state.trades.map(t => `<tr><td>${fmtDate(t.date)}</td><td>${t.symbol}</td><td>${t.direction}</td><td style="color:${outcomeColor(t.outcome, t.pnl)}">${t.outcome}</td><td>${fmt$(t.pnl)}</td><td>${t.pips >= 0 ? "+" : ""}${t.pips}</td><td>${t.setup || ""}</td><td>${t.session}</td><td>${t.mood}</td></tr>`).join("");
    // Embed the logo as a data URI so it still shows once this file is
    // downloaded and opened standalone (a plain site-relative <img src>
    // wouldn't resolve outside the app).
    let logoDataUrl = "";
    try {
      const res = await fetch(logoUrl);
      const blob = await res.blob();
      logoDataUrl = await new Promise(resolve => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });
    } catch {}
    const logoImgTag = logoDataUrl ? `<img src="${logoDataUrl}" alt="" style="width:40px;height:40px;border-radius:10px;vertical-align:middle;margin-right:12px;object-fit:cover" />` : "";
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>DR. JOURNAL — Trade Report</title><style>@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap');body{font-family:'Inter',sans-serif;background:#000000;color:#FEFEFE;padding:32px}h1{color:#A1E503;display:flex;align-items:center}table{width:100%;border-collapse:collapse;margin-top:24px}th{background:#1A1A1A;padding:10px;text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:1px}td{padding:10px;border-bottom:1px solid #242424;font-size:13px}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin:24px 0}.stat{background:#0A0A0A;border:1px solid #242424;border-radius:12px;padding:16px}.stat-label{font-size:11px;color:#A6A6A6;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px}.stat-value{font-size:24px;font-weight:700;color:#A1E503;font-family:'Inter',sans-serif}</style></head><body><h1>${logoImgTag}DR. JOURNAL — Trade Report</h1><p style="color:#A6A6A6">Generated ${new Date().toLocaleString()}</p><div class="stats"><div class="stat"><div class="stat-label">Net P&L</div><div class="stat-value">${fmt$(stats.netPnl)}</div></div><div class="stat"><div class="stat-label">Win Rate</div><div class="stat-value">${stats.winRate.toFixed(1)}%</div></div><div class="stat"><div class="stat-label">Total Pips</div><div class="stat-value">${stats.totalPips >= 0 ? "+" : ""}${stats.totalPips.toFixed(1)}</div></div><div class="stat"><div class="stat-label">Trades</div><div class="stat-value">${state.trades.length}</div></div></div><table><thead><tr><th>Date</th><th>Symbol</th><th>Direction</th><th>Outcome</th><th>P&L</th><th>Pips</th><th>Setup</th><th>Session</th><th>Mood</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    const blob = new Blob([html], { type: "text/html" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "dr_journal_report.html"; a.click();
  };

  const importJSON = (file) => {
    const reader = new FileReader();
    reader.onload = e => { try { const data = JSON.parse(e.target.result); dispatch({ type: "IMPORT_DATA", data }); notify("Data imported successfully!"); } catch { notify("Invalid JSON file."); } };
    reader.readAsText(file);
  };

  const importCSV = (file) => {
    const reader = new FileReader();
    reader.onload = e => {
      const lines = e.target.result.split("\n").filter(Boolean);
      const headers = lines[0].split(",").map(h => h.replace(/"/g, "").trim());
      const newTrades = lines.slice(1).map((line, i) => {
        const vals = line.match(/(".*?"|[^,]+)/g)?.map(v => v.replace(/^"|"$/g, "").trim()) || [];
        const t = {};
        headers.forEach((h, j) => t[h] = vals[j] || "");
        return { id: `t_import_${i}`, date: new Date(t.date || Date.now()).toISOString(), symbol: t.symbol || "?", direction: t.direction || "Long", outcome: t.outcome || (parseFloat(t.pnl) >= 0 ? "Win" : "Loss"), entry: parseFloat(t.entry) || 0, exit: parseFloat(t.exit) || 0, size: parseInt(t.size) || 1, pnl: parseFloat(t.pnl) || 0, pips: parseFloat(t.pips) || 0, setup: t.setup || "", session: t.session || "", mood: t.mood || t.emotion || "Neutral", notes: t.notes || "", account: accounts[0]?.id || "", screenshots: [], tags: [] };
      }).filter(t => t.symbol !== "?");
      dispatch({ type: "IMPORT_DATA", data: { ...state, trades: [...state.trades, ...newTrades] } });
      notify(`Imported ${newTrades.length} trades.`);
    };
    reader.readAsText(file);
  };

  const handleFileImport = (file) => {
    if (!file) return;
    if (file.name.endsWith(".json")) importJSON(file);
    else if (file.name.endsWith(".csv")) importCSV(file);
    else notify("Supported formats: JSON, CSV");
  };

  const [tab, setTab] = useState("profile");
  const SETTINGS_TABS = [["profile", "Profile"], ["trading", "Trading Setup"], ["appearance", "Appearance"], ["data", "Privacy & Data"]];

  return (
    <div className="fade-in" style={{ height: "100%", overflowY: "auto", padding: 28 }}>
      <PageHeader title="Settings" />
      <div style={{ display: "flex", gap: 4, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 999, padding: 5, marginBottom: 22, maxWidth: 560, flexWrap: "wrap" }}>
        {SETTINGS_TABS.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{ flex: 1, padding: "9px 14px", borderRadius: 999, border: "none", fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", background: tab === id ? C.accent : "transparent", color: tab === id ? "#000" : C.textMuted }}>{label}</button>
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>

      {tab === "profile" && (<>
      {/* Plan / Billing */}
      <Card style={{ background: isPlus(state) ? `linear-gradient(160deg, ${C.blue}14, ${C.purple}14)` : C.surface, borderColor: isPlus(state) ? C.purple + "55" : C.border }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <SectionLabel>Plan &amp; Billing</SectionLabel>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontWeight: 800, fontSize: 18 }}>{PROMO_ALL_FEATURES_FREE ? "All Features Unlocked" : (isPlus(state) ? PLAN_NAME.plus : PLAN_NAME.free)}</div>
              {isPlus(state) && <PlusBadge />}
              {PROMO_ALL_FEATURES_FREE && <Badge color={C.yellow}>FREE PROMO</Badge>}
            </div>
            <div style={{ fontSize: 12, color: C.textMuted, marginTop: 4 }}>
              {PROMO_ALL_FEATURES_FREE
                ? `You're on ${isPlus(state) ? PLAN_NAME.plus : PLAN_NAME.free}, but every Journal Plus feature is free for everyone during our launch promo. Some features will move to a paid plan soon.`
                : (isPlus(state) ? (state.currentUser?.planUntil ? `Full access until ${new Date(state.currentUser.planUntil).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}.` : "Full access to every feature — lifetime.") : "Free plan — limited trades, accounts, setups and screenshots. Ask the journal admin about Plus.")}
            </div>
          </div>
          <Btn variant={isPlus(state) ? "ghost" : "gradient"} onClick={() => dispatch({ type: "OPEN_MODAL", modal: "upgrade" })}>{isPlus(state) ? "View Plan" : "See what Plus includes"}</Btn>
        </div>
      </Card>

      {/* Account */}
      <Card>
        <SectionLabel>Account</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 16 }}>Your profile picture, name, handle, and email. Email is used to sign in and can't be changed here.</div>

        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 20 }}>
          <div onClick={() => avatarFileRef.current?.click()} style={{ position: "relative", cursor: "pointer", flexShrink: 0 }}>
            <UserAvatar state={state} size={64} fontSize={24} />
            <div style={{ position: "absolute", inset: 0, borderRadius: "50%", background: "#000a", display: "flex", alignItems: "center", justifyContent: "center", opacity: 0, transition: "opacity 0.15s" }}
              onMouseEnter={e => e.currentTarget.style.opacity = 1} onMouseLeave={e => e.currentTarget.style.opacity = 0}>
              <span style={{ fontSize: 10, color: "#fff", fontWeight: 700 }}>Edit</span>
            </div>
          </div>
          <div>
            <Btn small variant="ghost" onClick={() => avatarFileRef.current?.click()}>Upload Photo</Btn>
            {state.profileAvatar && <Btn small variant="ghost" onClick={() => dispatch({ type: "SET_PROFILE_AVATAR", dataUrl: null })} style={{ marginLeft: 8, color: C.red }}>Remove</Btn>}
            <div style={{ fontSize: 11, color: C.textDim, marginTop: 6 }}>JPG or PNG, shown across the app.</div>
          </div>
          <input ref={avatarFileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { handleAvatarUpload(e.target.files[0]); e.target.value = ""; }} />
        </div>

        <div style={{ marginBottom: 16 }}>
          <label style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Email</label>
          <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 14, color: C.textMuted, maxWidth: 460 }}>{state.currentUser?.email || "—"}</div>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap", marginBottom: 16 }}>
          <Inp label="Display Name" value={displayNameInput} onChange={setDisplayNameInput} placeholder="Your name" style={{ maxWidth: 300 }} />
          <Btn onClick={saveDisplayName} disabled={!displayNameInput.trim() || displayNameInput.trim() === state.currentUser?.name}>Save</Btn>
        </div>
        {FEATURE_USERNAME_ENABLED && (
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}>
            <div>
              <label style={{ fontSize: 11, color: C.textDim, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Handle</label>
              <div style={{ display: "flex", alignItems: "center", background: C.surfaceHigh, border: `1px solid ${handleError ? C.red : C.border}`, borderRadius: 8, padding: "0 12px", maxWidth: 300 }}>
                <span style={{ color: C.textDim, fontSize: 14 }}>@</span>
                <input value={handleInput} onChange={e => setHandleInput(e.target.value.replace(/\s/g, ""))} placeholder="yourhandle" style={{ flex: 1, background: "transparent", border: "none", color: C.text, padding: "10px 6px", fontSize: 14, outline: "none" }} />
              </div>
            </div>
            <Btn onClick={saveHandle} disabled={handleInput.trim().replace(/^@/, "") === (state.userHandle || "")}>Save</Btn>
          </div>
          {handleError ? <div style={{ fontSize: 11.5, color: C.red, marginTop: 6 }}>{handleError}</div> : <div style={{ fontSize: 11, color: C.textDim, marginTop: 6 }}>Shown under your name in the account menu.</div>}
        </div>
        )}

        <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 18 }}>
          <SectionLabel>Change Password</SectionLabel>
          <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Choose a new password for your account (min. 6 characters).</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 320 }}>
            <Inp label="New Password" type="password" value={newPassword} onChange={setNewPassword} placeholder="••••••••" />
            <Inp label="Confirm New Password" type="password" value={confirmPassword} onChange={setConfirmPassword} placeholder="••••••••" />
            {passwordError && <div style={{ fontSize: 12, color: C.red }}>{passwordError}</div>}
            <Btn onClick={updatePassword} disabled={savingPassword || !newPassword || !confirmPassword} style={{ alignSelf: "flex-start" }}>{savingPassword ? "Updating…" : "Update Password"}</Btn>
          </div>
        </div>
      </Card>

      {FEATURE_USERNAME_ENABLED && (<>
      <Card>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, marginBottom: 4 }}>
          <div>
            <SectionLabel>Public Profile</SectionLabel>
            <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 6 }}>Let other traders find you by handle and see your trade results.</div>
          </div>
          <label style={{ position: "relative", display: "inline-block", width: 42, height: 24, flexShrink: 0, cursor: state.userHandle ? "pointer" : "not-allowed", opacity: state.userHandle ? 1 : 0.5 }}>
            <input type="checkbox" checked={state.profilePublic} disabled={!state.userHandle} onChange={e => dispatch({ type: "SET_PROFILE_PUBLIC", value: e.target.checked })} style={{ opacity: 0, width: 0, height: 0 }} />
            <span style={{ position: "absolute", inset: 0, background: state.profilePublic ? C.accent : C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 24, transition: "background 0.15s" }}>
              <span style={{ position: "absolute", top: 2, left: state.profilePublic ? 20 : 2, width: 18, height: 18, borderRadius: "50%", background: state.profilePublic ? "#000" : C.textMuted, transition: "left 0.15s" }} />
            </span>
          </label>
        </div>

        {!state.userHandle && <div style={{ fontSize: 11.5, color: C.textDim, marginBottom: 10 }}>Set a handle above first — that's what people will search for.</div>}

        <div style={{ fontSize: 11.5, color: C.textDim, marginBottom: state.profilePublic ? 14 : 0 }}>
          Visible when public: name, photo, net P&amp;L, win rate, profit factor, win streak, and your 15 most recent trades. Notes, moods, and screenshots always stay private.
        </div>

        {state.profilePublic && state.userHandle && (
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div className="mono" style={{ flex: 1, minWidth: 200, background: C.bg, border: `1px solid ${C.accent}30`, borderRadius: 8, padding: "9px 12px", fontSize: 12, color: C.textMuted, wordBreak: "break-all" }}>
              {`${window.location.origin}${window.location.pathname}#profile=${state.userHandle}`}
            </div>
            <Btn small onClick={() => {
              navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}#profile=${state.userHandle}`);
              setCopiedProfileLink(true); setTimeout(() => setCopiedProfileLink(false), 2000);
            }}>{copiedProfileLink ? "✓ Copied!" : "Copy Link"}</Btn>
          </div>
        )}
      </Card>

      <Card>
        <SectionLabel>Find Traders</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Search by @handle to view a trader's public profile.</div>
        <div style={{ position: "relative", maxWidth: 380, marginBottom: traderResults.length ? 14 : 0 }}>
          <input value={traderSearch} onChange={e => setTraderSearch(e.target.value)} placeholder="Search by handle or name…" style={{ width: "100%", boxSizing: "border-box", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 999, color: C.text, padding: "10px 14px 10px 34px", fontSize: 13, outline: "none" }} />
          <span style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: C.textDim }}>⌕</span>
        </div>
        {traderSearching && <div style={{ fontSize: 12, color: C.textDim }}>Searching…</div>}
        {!traderSearching && traderSearch.trim() && traderResults.length === 0 && <div style={{ fontSize: 12, color: C.textDim }}>No public profiles match "{traderSearch.trim()}".</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 380 }}>
          {traderResults.map(r => (
            <div key={r.handle} onClick={() => setViewingHandle(r.handle)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, cursor: "pointer", background: C.surfaceHigh, border: `1px solid ${C.border}` }}>
              {r.avatarUrl ? (
                <img src={r.avatarUrl} alt="" style={{ width: 32, height: 32, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
              ) : (
                <span style={{ width: 32, height: 32, borderRadius: "50%", background: C.accentDim, color: C.accent, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 800, flexShrink: 0 }}>{r.name?.charAt(0).toUpperCase()}</span>
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</div>
                <div style={{ fontSize: 11.5, color: C.accent }}>@{r.handle}</div>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {viewingHandle && <PublicProfileView handle={viewingHandle} onClose={() => setViewingHandle(null)} />}
      </>)}

      </>)}

      {tab === "trading" && (<>
      {/* Accounts */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <div style={{ flex: 1 }}><SectionLabel>Accounts</SectionLabel></div>
          {!isPlus(state) && <Badge color={C.purple}>{accounts.length}/{FREE_LIMITS.maxAccounts} (Journal Basic)</Badge>}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          {accounts.map(a => {
            const isEditing = editingAccId === a.id;
            const isDeleting = deleteConfirmId === a.id;
            const tradeCount = state.trades.filter(t => t.account === a.id).length;

            const startEdit = () => {
              setEditAccName(a.name); setEditAccType(a.type); setEditAccColor(a.color);
              setEditingAccId(a.id);
            };
            const saveEdit = () => {
              const name = editAccName.trim();
              if (!name) return;
              dispatch({ type: "UPDATE_ACCOUNT", id: a.id, data: { name, type: editAccType, color: editAccColor } });
              setEditingAccId(null);
            };

            if (isEditing) {
              return (
                <div key={a.id} className="fade-in" style={{ background: C.surfaceHigh, border: `1px solid ${C.accent}55`, borderRadius: 10, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                    <Inp label="Account Name" value={editAccName} onChange={setEditAccName} placeholder="e.g. FTMO 100K Funded" />
                    <Sel label="Type" value={editAccType} onChange={setEditAccType} options={["Funded", "Combine", "Live", "Demo"]} />
                  </div>
                  <div>
                    <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, display: "block", marginBottom: 6 }}>Color</label>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {ACCOUNT_COLORS.map(col => (
                        <div key={col} onClick={() => setEditAccColor(col)} style={{ width: 24, height: 24, borderRadius: "50%", background: col, cursor: "pointer", border: editAccColor === col ? "3px solid #fff" : "3px solid transparent", transition: "border 0.1s" }} />
                      ))}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn small onClick={saveEdit} disabled={!editAccName.trim()}>Save Changes</Btn>
                    <Btn small variant="ghost" onClick={() => setEditingAccId(null)}>Cancel</Btn>
                  </div>
                </div>
              );
            }

            if (isDeleting) {
              return (
                <div key={a.id} className="fade-in" style={{ background: C.redDim, border: `1px solid ${C.red}55`, borderRadius: 10, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                    <span style={{ fontSize: 16, color: C.red, flexShrink: 0 }}>⚠</span>
                    <div style={{ flex: 1, fontSize: 13, color: C.text, lineHeight: 1.5 }}>
                      Delete <b>"{a.name}"</b>{tradeCount > 0 ? <> and its <b>{tradeCount} trade{tradeCount !== 1 ? "s" : ""}</b></> : ""}? This cannot be undone.
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn small variant="danger" onClick={() => { dispatch({ type: "DELETE_ACCOUNT", id: a.id }); setDeleteConfirmId(null); }} style={{ flex: 1, justifyContent: "center" }}>Yes, Delete</Btn>
                    <Btn small variant="ghost" onClick={() => setDeleteConfirmId(null)} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
                  </div>
                </div>
              );
            }

            return (
              <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: C.surfaceHigh, borderRadius: 10 }}>
                <div style={{ width: 10, height: 10, borderRadius: "50%", background: a.color, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</div>
                  <div style={{ fontSize: 11, color: C.textMuted }}>{a.type}</div>
                </div>
                <Badge color={a.color}>{calcStats(state.trades.filter(t => t.account === a.id)).netPnl >= 0 ? "+" : ""}{calcStats(state.trades.filter(t => t.account === a.id)).netPnl.toFixed(2)}</Badge>
                <button onClick={startEdit} style={{ background: C.blueDim, border: "none", borderRadius: 7, color: C.blue, padding: "5px 10px", cursor: "pointer", fontSize: 12, flexShrink: 0 }}>Edit</button>
                <button onClick={() => setDeleteConfirmId(a.id)} style={{ background: C.redDim, border: "none", borderRadius: 7, color: C.red, padding: "5px 10px", cursor: "pointer", fontSize: 12, flexShrink: 0 }}>Delete</button>
              </div>
            );
          })}
        </div>
        {canAddAccount(state) ? (
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 10, alignItems: "end" }}>
            <Inp label="Account Name" value={newAccName} onChange={setNewAccName} placeholder="e.g. FTMO 100K Funded" />
            <Sel label="Type" value={newAccType} onChange={setNewAccType} options={["Funded", "Combine", "Live", "Demo"]} />
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label style={{ fontSize: 11, color: C.textMuted, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>Color</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {ACCOUNT_COLORS.map(col => <div key={col} onClick={() => setNewAccColor(col)} style={{ width: 24, height: 24, borderRadius: "50%", background: col, cursor: "pointer", border: newAccColor === col ? `3px solid #fff` : "3px solid transparent", transition: "border 0.1s" }} />)}
              </div>
            </div>
            <Btn onClick={addAccount}>Add Account</Btn>
          </div>
        ) : (
          <InlineUpgradeLock dispatch={dispatch} text={`Journal Basic supports ${FREE_LIMITS.maxAccounts} account. Upgrade to Journal Plus to add unlimited accounts.`} />
        )}
      </Card>

      </>)}

      {tab === "appearance" && (<>
      {/* Appearance */}
      <Card>
        <SectionLabel>Theme</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Pick an accent, then (for Neon) a Night or Day variant, or build your own with Custom — colors and the logo switch together.</div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, maxWidth: 600, marginBottom: 18 }}>
          {["Neon", "Slate", "Custom"].map(name => {
            const active = theme.name === name;
            const t = name === "Custom" ? buildCustomTheme(state.customTheme) : THEMES[name];
            const swatchBg = name === "Slate" ? "#0F172B" : name === "Custom" ? (state.customTheme?.bg || DEFAULT_CUSTOM_THEME.bg) : "#0A0A0A";
            const sub = name === "Slate" ? "Navy · dark only" : name === "Custom" ? "Pick your own colors" : "Black & white · Night/Day";
            return (
              <div key={name} onClick={() => setThemeName(name)} style={{ border: `2px solid ${active ? t.accent : C.border}`, borderRadius: 12, padding: "14px 12px", textAlign: "center", cursor: "pointer", background: active ? t.accent + "0f" : "transparent" }}>
                <div style={{ display: "flex", justifyContent: "center", gap: 6, marginBottom: 10 }}>
                  <div style={{ width: 22, height: 22, borderRadius: "50%", background: swatchBg, border: `1px solid ${C.border}` }} />
                  <div style={{ width: 22, height: 22, borderRadius: "50%", background: t.accent, boxShadow: active ? `0 0 8px ${t.accent}88` : "none" }} />
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, color: active ? t.accent : C.text }}>{name}</div>
                <div style={{ fontSize: 10, color: C.textDim, marginTop: 2 }}>{sub}</div>
              </div>
            );
          })}
        </div>

        {theme.name === "Slate" && (
          <div style={{ fontSize: 11.5, color: C.textDim, background: C.surfaceHigh, borderRadius: 10, padding: "10px 14px", maxWidth: 460 }}>Slate is a single dark palette — Night/Day mode doesn't apply while it's selected.</div>
        )}

        {theme.name === "Neon" && (
          <div style={{ display: "flex", borderRadius: 14, overflow: "hidden", border: `1px solid ${C.border}`, maxWidth: 460 }}>
            <div onClick={() => setThemeMode("night")} style={{ flex: 1, padding: "18px 0", textAlign: "center", cursor: "pointer", background: theme.mode !== "day" ? C.accentDim : "transparent", borderRight: `1px solid ${C.border}` }}>
              <div style={{ display: "flex", justifyContent: "center", gap: 5, marginBottom: 10 }}>
                <div style={{ width: 22, height: 22, borderRadius: "50%", background: "#000000", border: `1px solid ${C.border}` }} />
                <div style={{ width: 22, height: 22, borderRadius: "50%", background: C.accent, boxShadow: theme.mode !== "day" ? `0 0 8px ${C.accent}88` : "none" }} />
              </div>
              <div style={{ fontWeight: 700, fontSize: 14, color: theme.mode !== "day" ? C.accent : C.textMuted }}>🌙 Night</div>
            </div>
            <div onClick={() => setThemeMode("day")} style={{ flex: 1, padding: "18px 0", textAlign: "center", cursor: "pointer", background: theme.mode === "day" ? C.accentDim : "transparent" }}>
              <div style={{ display: "flex", justifyContent: "center", gap: 5, marginBottom: 10 }}>
                <div style={{ width: 22, height: 22, borderRadius: "50%", background: "#FEFEFE", border: `1px solid ${C.border}` }} />
                <div style={{ width: 22, height: 22, borderRadius: "50%", background: C.accent, boxShadow: theme.mode === "day" ? `0 0 8px ${C.accent}88` : "none" }} />
              </div>
              <div style={{ fontWeight: 700, fontSize: 14, color: theme.mode === "day" ? C.accent : C.textMuted }}>☀️ Day</div>
            </div>
          </div>
        )}

        {theme.name === "Custom" && <CustomThemeEditor state={state} dispatch={dispatch} />}
      </Card>

      <Card>
        <SectionLabel>Contact &amp; Follow</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Questions, access requests, or feedback — reach out or follow along.</div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", maxWidth: 460 }}>
          <ContactCTA kind="mail" style={{ flex: "1 1 200px", justifyContent: "center" }} />
          <ContactCTA kind="instagram" style={{ flex: "1 1 200px", justifyContent: "center" }} />
        </div>
      </Card>

      <Card>
        <SectionLabel>Background Watermark</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 12 }}>Pick the ✓ tick mark or your logo as the default watermark, or upload a custom image instead.</div>
        <div style={{ display: "flex", gap: 10, marginBottom: 12, maxWidth: 460, flexWrap: "wrap" }}>
          {[{ key: "spade", label: "✓ Tick" }, { key: "logo", label: "🖼 Logo" }].map(opt => {
            const activeMode = state.watermark?.mode || (state.watermark?.dataUrl ? "custom" : "spade");
            const active = activeMode === opt.key;
            return (
              <div key={opt.key} onClick={() => dispatch({ type: "SET_WATERMARK", watermark: { mode: opt.key } })}
                style={{ flex: 1, minWidth: 120, textAlign: "center", padding: "10px 12px", borderRadius: 10, cursor: "pointer", fontSize: 13, fontWeight: 700, border: `1px solid ${active ? C.accent : C.border}`, background: active ? C.accentDim : C.bg, color: active ? C.accent : C.textMuted }}>
                {opt.label}
              </div>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 10, marginBottom: 14, maxWidth: 460 }}>
          <Btn variant="ghost" onClick={() => isPlus(state) ? watermarkRef.current?.click() : dispatch({ type: "OPEN_MODAL", modal: "upgrade" })} style={{ flex: 1, justifyContent: "center" }}>Upload custom image {!isPlus(state) && <PlusBadge small />}</Btn>
          {(state.watermark?.mode === "custom" || (!state.watermark?.mode && state.watermark?.dataUrl)) && <Btn variant="danger" onClick={() => dispatch({ type: "SET_WATERMARK", watermark: { dataUrl: null, mode: "spade" } })}>Remove</Btn>}
        </div>
        <input ref={watermarkRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => handleWatermarkUpload(e.target.files[0])} />
        <div style={{ display: "flex", alignItems: "center", gap: 12, maxWidth: 460 }}>
          <span style={{ fontSize: 12, color: C.textMuted }}>Opacity</span>
          <input type="range" min="2" max="40" value={state.watermark?.opacity ?? 20} onChange={e => dispatch({ type: "SET_WATERMARK", watermark: { opacity: parseInt(e.target.value) } })} style={{ flex: 1 }} />
          <span style={{ fontSize: 12, color: C.textMuted, minWidth: 32, textAlign: "right" }}>{state.watermark?.opacity ?? 20}%</span>
        </div>
        {(() => {
          const activeMode = state.watermark?.mode || (state.watermark?.dataUrl ? "custom" : "spade");
          const previewSrc = activeMode === "logo" ? C.logoUrl : activeMode === "custom" ? state.watermark?.dataUrl : null;
          return previewSrc ? (
            <div style={{ marginTop: 14, width: 140, height: 90, borderRadius: 8, border: `1px solid ${C.border}`, backgroundImage: `url(${previewSrc})`, backgroundSize: "contain", backgroundPosition: "center", backgroundRepeat: "no-repeat", backgroundColor: C.bg }} />
          ) : (
            <div style={{ marginTop: 14, width: 140, height: 90, borderRadius: 8, border: `1px solid ${C.border}`, background: C.bg, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ fontSize: 40, color: C.accent, lineHeight: 1 }}>✓</span>
            </div>
          );
        })()}
      </Card>

      <Card>
        <SectionLabel>Card Transparency</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Controls how see-through dashboard cards and panels are — so the background glow and watermark show through however much you want. 0% is fully solid, higher is more transparent.</div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, maxWidth: 460 }}>
          <span style={{ fontSize: 11, color: C.textDim }}>Solid</span>
          <input type="range" min="0" max="90" value={state.uiTransparency ?? 0} onChange={e => dispatch({ type: "SET_TRANSPARENCY", value: parseInt(e.target.value) })} style={{ flex: 1 }} />
          <span style={{ fontSize: 11, color: C.textDim }}>Clear</span>
          <span style={{ fontSize: 12, color: C.text, fontWeight: 700, minWidth: 40, textAlign: "right" }}>{state.uiTransparency ?? 0}%</span>
        </div>
      </Card>

      <Card>
        <SectionLabel>Popups &amp; Sidebar Transparency</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>Separately controls pop-ups (Add Trade, day/week calendar tap pop-ups, share, past-entry, delete-confirm, etc.) and the sidebar — tune these independently from regular cards above.</div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, maxWidth: 460 }}>
          <span style={{ fontSize: 11, color: C.textDim }}>Solid</span>
          <input type="range" min="0" max="90" value={state.popupTransparency ?? 0} onChange={e => dispatch({ type: "SET_POPUP_TRANSPARENCY", value: parseInt(e.target.value) })} style={{ flex: 1 }} />
          <span style={{ fontSize: 11, color: C.textDim }}>Clear</span>
          <span style={{ fontSize: 12, color: C.text, fontWeight: 700, minWidth: 40, textAlign: "right" }}>{state.popupTransparency ?? 0}%</span>
        </div>
      </Card>

      </>)}

      {tab === "data" && (<>
      {/* Privacy & Screen Protection */}
      <Card style={{ borderColor: state.privacy?.enabled ? C.purple + "55" : C.border }}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 4, gap: 10 }}>
          <div style={{ flex: 1 }}>
            <SectionLabel>🔒 Privacy &amp; Screen Protection</SectionLabel>
          </div>
          {state.privacy?.enabled && <Badge color={C.purple}>ON</Badge>}
        </div>
        <div style={{ background: C.yellowDim, border: `1px solid ${C.yellow}40`, borderRadius: 10, padding: "12px 14px", fontSize: 12, color: C.yellow, lineHeight: 1.6, marginBottom: 16 }}>
          ⚠ Honest limits: no website can truly block OS-level screenshots or screen recording (Print Screen, phone screen recording, capture software, or a camera pointed at the monitor are outside any webpage's control). This turns on the deterrents that <b>are</b> possible in a browser — it will not stop a determined capture.
        </div>
        <div onClick={() => dispatch({ type: "SET_PRIVACY", data: { enabled: !state.privacy?.enabled } })} style={{ display: "flex", alignItems: "center", gap: 12, background: state.privacy?.enabled ? C.purpleDim : C.bg, border: `1px solid ${state.privacy?.enabled ? C.purple + "44" : C.border}`, borderRadius: 10, padding: 14, cursor: "pointer", marginBottom: state.privacy?.enabled ? 16 : 0 }}>
          <div style={{ width: 38, height: 22, borderRadius: 12, background: state.privacy?.enabled ? C.purple : C.border, position: "relative", flexShrink: 0, transition: "background 0.15s" }}>
            <div style={{ width: 16, height: 16, borderRadius: "50%", background: "#fff", position: "absolute", top: 3, left: state.privacy?.enabled ? 19 : 3, transition: "left 0.15s" }} />
          </div>
          <div><div style={{ fontSize: 13, fontWeight: 700 }}>Enable Privacy Mode</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Turns on the sub-options below across the whole app.</div></div>
        </div>
        {state.privacy?.enabled && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {[
              ["blurOnBlur", "Blur content when window loses focus", "Instantly hides your trades behind a blur if you alt-tab, switch apps, or the tab goes into the background."],
              ["blockPrint", "Block printing", "Prevents Print / Save-as-PDF, a common way to export a page as an image."],
              ["disableRightClick", "Disable right-click", "Blocks the browser's right-click menu, including \"Save image as\"."],
              ["disableCopy", "Disable text copy & selection", "Prevents selecting or copying text out of the app."],
              ["watermarkOverlay", "Traceable watermark overlay", "Tiles your name, email, and a timestamp faintly across the screen so any leaked capture can be traced back to the session."],
            ].map(([key, label, hint]) => {
              const on = !!state.privacy?.[key];
              return (
                <div key={key} onClick={() => dispatch({ type: "SET_PRIVACY", data: { [key]: !on } })} style={{ display: "flex", alignItems: "center", gap: 12, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 14px", cursor: "pointer" }}>
                  <div style={{ width: 32, height: 18, borderRadius: 10, background: on ? C.accent : C.border, position: "relative", flexShrink: 0, transition: "background 0.15s" }}>
                    <div style={{ width: 13, height: 13, borderRadius: "50%", background: "#fff", position: "absolute", top: 2.5, left: on ? 16 : 2.5, transition: "left 0.15s" }} />
                  </div>
                  <div><div style={{ fontSize: 12.5, fontWeight: 700 }}>{label}</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2, lineHeight: 1.5 }}>{hint}</div></div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      </>)}

      {tab === "trading" && (<>
      {/* Pre-Session Ritual */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 4, gap: 10 }}>
          <div style={{ flex: 1 }}><SectionLabel>🧘 Pre-Session Ritual</SectionLabel></div>
          {state.ritual?.enabled !== false && <Badge>ON</Badge>}
        </div>
        <div style={{ fontSize: 12, color: C.textDim, marginBottom: 14, lineHeight: 1.6 }}>
          A short Arrive → Breathe → Your Lean → Commit check-in, available anytime from the "Preparation" page in the sidebar menu. It shows a small red dot once a new main session (Asian, London, New York) starts, as a reminder — it never blocks you from opening the journal, and you can run it as many times as you like.
        </div>
        <div onClick={() => dispatch({ type: "SET_RITUAL_ENABLED", enabled: !(state.ritual?.enabled !== false) })} style={{ display: "flex", alignItems: "center", gap: 12, background: state.ritual?.enabled !== false ? C.accentDim : C.bg, border: `1px solid ${state.ritual?.enabled !== false ? C.accent + "44" : C.border}`, borderRadius: 10, padding: 14, cursor: "pointer" }}>
          <div style={{ width: 38, height: 22, borderRadius: 12, background: state.ritual?.enabled !== false ? C.accent : C.border, position: "relative", flexShrink: 0, transition: "background 0.15s" }}>
            <div style={{ width: 16, height: 16, borderRadius: "50%", background: "#fff", position: "absolute", top: 3, left: state.ritual?.enabled !== false ? 19 : 3, transition: "left 0.15s" }} />
          </div>
          <div><div style={{ fontSize: 13, fontWeight: 700 }}>Show Preparation page</div><div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>Turn off to hide it from the sidebar menu entirely.</div></div>
        </div>
      </Card>

      {/* Sessions */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <div style={{ flex: 1 }}><SectionLabel>Trading Sessions</SectionLabel></div>
          {!isPlus(state) && <PlusBadge small />}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
          {sessions.map(s => (
            <div key={s} style={{ display: "flex", alignItems: "center", gap: 6, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 12px" }}>
              <span style={{ fontSize: 13 }}>{s}</span>
              {isPlus(state) && <button onClick={() => dispatch({ type: "DELETE_SESSION", name: s })} style={{ background: "none", border: "none", color: C.red, cursor: "pointer", fontSize: 14, lineHeight: 1 }}>×</button>}
            </div>
          ))}
        </div>
        {isPlus(state) ? (
          <div style={{ display: "flex", gap: 8 }}>
            <Inp value={newSession} onChange={setNewSession} placeholder="New session name…" style={{ maxWidth: 260 }} />
            <Btn small onClick={() => { if (newSession.trim()) { dispatch({ type: "ADD_SESSION", name: newSession.trim() }); setNewSession(""); } }}>Add Session</Btn>
          </div>
        ) : (
          <InlineUpgradeLock dispatch={dispatch} text="Adding or removing custom sessions is a Journal Plus feature. Journal Basic can still log trades using the default sessions above." />
        )}
      </Card>

      {/* Emotions */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <div style={{ flex: 1 }}><SectionLabel>Emotions / Moods</SectionLabel></div>
          {!isPlus(state) && <PlusBadge small />}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
          {emotions.map(e => (
            <div key={e} style={{ display: "flex", alignItems: "center", gap: 6, background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 12px" }}>
              <span style={{ fontSize: 13 }}>{e}</span>
              {isPlus(state) && <button onClick={() => dispatch({ type: "DELETE_EMOTION", name: e })} style={{ background: "none", border: "none", color: C.red, cursor: "pointer", fontSize: 14, lineHeight: 1 }}>×</button>}
            </div>
          ))}
        </div>
        {isPlus(state) ? (
          <div style={{ display: "flex", gap: 8 }}>
            <Inp value={newEmotion} onChange={setNewEmotion} placeholder="New emotion…" style={{ maxWidth: 260 }} />
            <Btn small onClick={() => { if (newEmotion.trim()) { dispatch({ type: "ADD_EMOTION", name: newEmotion.trim() }); setNewEmotion(""); } }}>Add Emotion</Btn>
          </div>
        ) : (
          <InlineUpgradeLock dispatch={dispatch} text="Adding or removing custom emotions is a Journal Plus feature. Journal Basic can still log trades using the default emotions above." />
        )}
      </Card>

      </>)}

      {tab === "data" && (<>
      {/* Data Export */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <div style={{ flex: 1 }}><SectionLabel>Export Data</SectionLabel></div>
          {!isPlus(state) && <PlusBadge small />}
        </div>
        {isPlus(state) ? (
          <>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Btn variant="success" onClick={exportJSON}>⬇ Export JSON (Full Backup)</Btn>
              <Btn variant="ghost" onClick={exportCSV}>⬇ Export CSV (Trades)</Btn>
              <Btn variant="ghost" onClick={exportHTML}>⬇ Export HTML Report</Btn>
            </div>
            <div style={{ fontSize: 12, color: C.textDim, marginTop: 10 }}>JSON backup includes all trades, accounts, settings, and notes. CSV is trades-only for spreadsheets.</div>
          </>
        ) : (
          <InlineUpgradeLock dispatch={dispatch} text="Exporting your data (JSON backup, CSV, HTML report) is a Journal Plus feature." />
        )}
      </Card>

      {/* Data Import */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <div style={{ flex: 1 }}><SectionLabel>Import Data</SectionLabel></div>
          {!isPlus(state) && <PlusBadge small />}
        </div>
        {isPlus(state) ? (
          <>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
              <Btn variant="ghost" onClick={() => fileRef.current?.click()}>⬆ Import JSON or CSV</Btn>
            </div>
            <input ref={fileRef} type="file" accept=".json,.csv" style={{ display: "none" }} onChange={e => handleFileImport(e.target.files[0])} />
            <div style={{ fontSize: 12, color: C.textDim }}>Auto-detects JSON (full restore) or CSV (add trades). CSV columns: date, symbol, direction, outcome, entry, exit, size, pnl, pips, setup, session, mood, notes.</div>
          </>
        ) : (
          <InlineUpgradeLock dispatch={dispatch} text="Bulk importing trades (JSON or CSV) is a Journal Plus feature." />
        )}
      </Card>

      {/* Local Backups (recovery) */}
      <Card>
        <SectionLabel>Local Backups</SectionLabel>
        <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 14 }}>
          The app automatically keeps the last 10 real saves on this device, independent of the cloud. Use this if your cloud data ever looks wrong.
        </div>
        <LocalBackupsList state={state} dispatch={dispatch} notify={notify} />
      </Card>

      {/* Danger Zone */}
      <Card style={{ borderColor: C.red + "44" }}>
        <SectionLabel>Danger Zone</SectionLabel>
        {clearAllConfirm ? (
          <div className="fade-in" style={{ background: C.redDim, border: `1px solid ${C.red}55`, borderRadius: 10, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <span style={{ fontSize: 16, color: C.red, flexShrink: 0 }}>⚠</span>
              <div style={{ flex: 1, fontSize: 13, color: C.text, lineHeight: 1.5 }}>
                Delete <b>all</b> your data — every trade, account, strategy, prop firm, payout, and note? This cannot be undone. You'll start fresh, as if you just signed up.
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn small variant="danger" onClick={() => { dispatch({ type: "CLEAR_ALL_DATA" }); setClearAllConfirm(false); }} style={{ flex: 1, justifyContent: "center" }}>Yes, Delete Everything</Btn>
              <Btn small variant="ghost" onClick={() => setClearAllConfirm(false)} style={{ flex: 1, justifyContent: "center" }}>Cancel</Btn>
            </div>
          </div>
        ) : (
          <Btn variant="danger" onClick={() => setClearAllConfirm(true)}>🗑 Clear All Data</Btn>
        )}
      </Card>


      </>)}

      </div>

      {/* Toast (replaces alert(), which is also blocked in this sandbox) */}
      {toast && (
        <div style={{ position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", background: C.surfaceHigh, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 20px", fontSize: 13, fontWeight: 600, color: C.text, boxShadow: "0 8px 24px #0008", zIndex: 400 }} className="fade-in">{toast}</div>
      )}
    </div>
  );
}

// ─── PRIVACY MODE ─────────────────────────────────────────────────────────────
// IMPORTANT — honesty about limits: no website (or any browser-based app) can
// actually block OS-level screenshots or screen recording. There is no browser
// API for this — Print Screen, phone screen recording, capture software, or a
// second camera pointed at the monitor are all outside a webpage's control,
// by design (browsers deliberately don't expose that power to sites).
// What IS achievable in-browser, and what this feature actually does:
//   • Blur/hide content the instant the tab loses focus or visibility — this
//     defeats casual alt-tab screenshotting and hides data during screen
//     shares/recordings of *other* windows.
//   • Block printing (Print → Save as PDF is a common "screenshot" workaround).
//   • Disable right-click "Save image as" and text copy/selection.
//   • Overlay a faint, tiled watermark (name + email + timestamp) so that if
//     someone does capture the screen by other means, the leak is traceable.
// None of this is real DRM — it's deterrence + accountability, not prevention.
function PrivacyGuard({ state, dispatch, children }) {
  const privacy = state.privacy || {};
  const [obscured, setObscured] = useState(false);

  useEffect(() => {
    if (!privacy.enabled || !privacy.blurOnBlur) { setObscured(false); return; }
    const hide = () => setObscured(true);
    const show = () => { if (document.visibilityState === "visible" && document.hasFocus()) setObscured(false); };
    window.addEventListener("blur", hide);
    window.addEventListener("focus", show);
    document.addEventListener("visibilitychange", () => { if (document.hidden) hide(); else show(); });
    if (document.hidden || !document.hasFocus()) setObscured(true);
    return () => {
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", show);
      document.removeEventListener("visibilitychange", show);
    };
  }, [privacy.enabled, privacy.blurOnBlur]);

  useEffect(() => {
    if (!privacy.enabled || !privacy.disableRightClick) return;
    const block = e => e.preventDefault();
    document.addEventListener("contextmenu", block);
    return () => document.removeEventListener("contextmenu", block);
  }, [privacy.enabled, privacy.disableRightClick]);

  useEffect(() => {
    if (!privacy.enabled || !privacy.disableCopy) return;
    const block = e => e.preventDefault();
    document.addEventListener("copy", block);
    document.addEventListener("cut", block);
    return () => { document.removeEventListener("copy", block); document.removeEventListener("cut", block); };
  }, [privacy.enabled, privacy.disableCopy]);

  const name = state.currentUser?.name || "Trader";
  const email = state.currentUser?.email || "";
  const stamp = `${name}${email ? " · " + email : ""} · ${new Date().toLocaleString()}`;

  return (
    <div className={privacy.enabled && privacy.blockPrint ? "privacy-print-lock" : ""} style={{ position: "relative", height: "100%", userSelect: privacy.enabled && privacy.disableCopy ? "none" : "auto" }}>
      {children}
      {privacy.enabled && privacy.watermarkOverlay && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9998, pointerEvents: "none", overflow: "hidden", opacity: 0.07 }}>
          <div style={{
            position: "absolute", top: "-20%", left: "-20%", width: "140%", height: "140%",
            display: "flex", flexWrap: "wrap", gap: 40, transform: "rotate(-28deg)", justifyContent: "center", alignContent: "center",
          }}>
            {Array.from({ length: 60 }).map((_, i) => (
              <span key={i} style={{ fontSize: 12, fontWeight: 700, color: C.text, whiteSpace: "nowrap" }}>{stamp}</span>
            ))}
          </div>
        </div>
      )}
      {privacy.enabled && privacy.blurOnBlur && obscured && (
        <div style={{
          position: "fixed", inset: 0, zIndex: 9999, backdropFilter: "blur(22px)", background: "#000c",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, textAlign: "center", padding: 20,
        }}>
          <div style={{ fontSize: 34 }}>🔒</div>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>Content hidden</div>
          <div style={{ fontSize: 13, color: "#cbd5e1", maxWidth: 320 }}>Privacy Mode blurred this window because it lost focus. Click back into the tab to continue.</div>
        </div>
      )}
    </div>
  );
}

// ─── ROOT APP ────────────────────────────────────────────────────────────────
// ─── PAGE ERROR BOUNDARY ──────────────────────────────────────────────────────
// Without this, any uncaught error thrown while rendering a page (bad data
// shape, a null field, etc.) unmounts the entire React tree and leaves a
// blank white screen with no clue why. This catches it, logs the full error
// to the browser console, and shows the message + a "Try Again" button in
// place of just that page — the header/sidebar stay usable.
class PageErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error("Page render error:", error, info?.componentStack); }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 28, height: "100%", overflowY: "auto" }}>
          <div style={{ background: C.redDim, border: `1px solid ${C.red}44`, borderRadius: 14, padding: 24, maxWidth: 760 }}>
            <div style={{ fontWeight: 800, fontSize: 17, color: C.red, marginBottom: 10 }}>⚠ Something went wrong loading this page</div>
            <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 6 }}>Open your browser's DevTools Console (F12) for the full stack trace. Error message:</div>
            <div style={{ fontSize: 12.5, color: C.text, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, marginBottom: 16, fontFamily: "monospace", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {String(this.state.error?.message || this.state.error)}
            </div>
            <button onClick={() => this.setState({ error: null })} style={{ background: C.accent, color: "#000", border: "none", borderRadius: 8, padding: "9px 18px", fontWeight: 700, cursor: "pointer", fontSize: 13 }}>Try Again</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [state, setRawState] = useState(() => initState());
  const [page, setPage] = useState("dashboard");
  const [showLanding, setShowLanding] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [cloudLoaded, setCloudLoaded] = useState(false);
  const [syncStatus, setSyncStatus] = useState("saved"); // "saved" | "pending" | "saving" | "error" | "blocked"
  const [loadError, setLoadError] = useState(null);
  const [retryTick, setRetryTick] = useState(0);
  const friends = useFriends(state.currentUser?.id, !!state.currentUser && !state.isDemo && cloudLoaded);
  const calShare = useCalendarShare(state.currentUser?.id, !!state.currentUser && !state.isDemo && cloudLoaded, state);
  const calls = useCalls(state.currentUser?.id, !!state.currentUser && !state.isDemo && cloudLoaded, friends);
  // True only when the cloud genuinely returned "no row for this user" (even
  // after loadCloudStateWithRetry's built-in retry) AND there's no local
  // backup to recover from. This pauses the app on a confirmation screen
  // instead of silently writing a blank state over data that might just be
  // slow to load — see the effect below and the render branch further down.
  const [newAccountConfirm, setNewAccountConfirm] = useState(false);
  // Set to true only by an explicit, user-confirmed "Clear All Data" action.
  // The save effect below reads and immediately resets this — it's the only
  // way an empty state is ever allowed to be pushed to Supabase.
  const allowEmptySaveRef = useRef(false);
  // True right after a successful sign-up in this tab, so a brand-new account
  // goes straight to an empty journal instead of the "no saved data" prompt.
  const justRegisteredRef = useRef(false);
  // Tracks whichever handle is currently live in the public_profiles table,
  // so the public-profile sync effect can clean up the old row if the
  // handle changes or Public Profile gets turned off.
  const prevPublicHandleRef = useRef(null);
  const dispatch = useCallback(action => {
    if (action.type === "CLEAR_ALL_DATA") allowEmptySaveRef.current = true;
    if (action.type === "REGISTER") justRegisteredRef.current = true;
    setRawState(prev => reducer(prev, action));
  }, []);

  // ── Restore Supabase session on load, and react to sign-in/out elsewhere ──
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        dispatch({ type: "LOGIN", user: { id: session.user.id, email: session.user.email, name: session.user.user_metadata?.name || session.user.email, plan: session.user.app_metadata?.plan, planUntil: session.user.app_metadata?.plan_until } });
      }
      setAuthChecked(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) { setCloudLoaded(false); dispatch({ type: "LOGOUT" }); }
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // ── Pull this user's saved cloud state the moment they're identified ──
  // Supabase is the source of truth. localStorage is only ever consulted
  // here as a fallback — and only if it's flagged "unsynced" (i.e. a prior
  // save to Supabase failed) — so a change is never silently lost, but a
  // stale local copy can never overwrite a good cloud copy either.
  useEffect(() => {
    if (!state.currentUser?.id) return;
    let cancelled = false;
    setCloudLoaded(false);
    setLoadError(null);
    setNewAccountConfirm(false);
    // loadCloudStateWithRetry already retries once internally if the first
    // attempt comes back "not_found", to rule out an auth-timing race right
    // after refresh (where a query can return zero rows even though the row
    // exists, because the session token wasn't fully attached yet).
    loadCloudStateWithRetry(state.currentUser.id).then(result => {
      if (cancelled) return;

      if (result.status === "error") {
        // We genuinely don't know what's in the cloud right now — a network
        // or server error is NOT the same as "no data exists". Stop here
        // and show a retry screen instead of guessing. This replaces the
        // old behavior of treating any failed fetch as "must be new" and
        // wiping everything.
        setLoadError(result.error);
        return;
      }

      if (result.status === "ok") {
        dispatch({ type: "IMPORT_DATA", data: { ...result.data, currentUser: state.currentUser } });
        setCloudLoaded(true);
        return;
      }

      // status === "not_found" — even after the retry, Supabase reports no
      // row exists for this user. Still check local cache and snapshot
      // history before ever assuming "brand new" — a prior save could have
      // failed silently, or the row could have been removed unexpectedly.
      const cached = getLocalCache(state.currentUser.id);
      const snapshots = getSnapshots(state.currentUser.id);
      const recoverable =
        (cached?.state && hasRealData(cached.state)) ? cached.state :
        (snapshots[0]?.state && hasRealData(snapshots[0].state)) ? snapshots[0].state :
        null;
      if (recoverable) {
        dispatch({ type: "IMPORT_DATA", data: { ...recoverable, currentUser: state.currentUser } });
        setCloudLoaded(true);
        return;
      }
      // Nothing in the cloud AND nothing recoverable locally. This MIGHT be
      // a genuinely brand-new account — or it might be a load failure we
      // haven't anticipated. Never guess and never auto-save a blank state:
      // stop and let the person confirm before anything gets written.
      if (justRegisteredRef.current) {
        justRegisteredRef.current = false;
        dispatch({ type: "IMPORT_DATA", data: { ...blankState(), currentUser: state.currentUser } });
        setCloudLoaded(true);
        return;
      }
      setNewAccountConfirm(true);
    });
    return () => { cancelled = true; };
  }, [state.currentUser?.id, retryTick]);

  // ── Push every change back up to Supabase (debounced + coalesced), once initial pull is done ──
  useEffect(() => {
    if (state.currentUser?.id && cloudLoaded) {
      const allowEmpty = allowEmptySaveRef.current;
      allowEmptySaveRef.current = false;
      saveCloudState(state.currentUser.id, state, { allowEmpty });
    }
  }, [state, cloudLoaded]);

  // ── Keep the public profile snapshot in sync while Public Profile is on ──
  // Debounced so rapid trade edits don't spam Supabase. Deletes the row the
  // moment Public Profile is turned off, or re-keys it if the handle changes
  // while public — never leaves a stale/orphaned public row behind. Skipped
  // entirely in demo mode (isDemo users never touch Supabase at all).
  useEffect(() => {
    if (state.isDemo || !state.currentUser?.id) return;
    const shouldBePublic = state.profilePublic && !!state.userHandle;
    const t = setTimeout(async () => {
      try {
        if (shouldBePublic) {
          if (prevPublicHandleRef.current && prevPublicHandleRef.current !== state.userHandle) {
            await deletePublicProfile(prevPublicHandleRef.current);
          }
          await upsertPublicProfile(state.userHandle, buildPublicProfilePayload(state));
          prevPublicHandleRef.current = state.userHandle;
        } else if (prevPublicHandleRef.current) {
          await deletePublicProfile(prevPublicHandleRef.current);
          prevPublicHandleRef.current = null;
        }
      } catch {} // best-effort — a sync hiccup here shouldn't disrupt the app
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.profilePublic, state.userHandle, state.trades, state.currentUser?.name, state.profileAvatar, state.currentUser?.id, state.isDemo]);

  // ── Reliable flush right before the tab actually goes away ──────────────
  // The debounced save above can lose a race if the tab is closed within
  // its window. visibilitychange/pagehide fire while the page is still
  // alive enough for a keepalive fetch to complete, unlike beforeunload
  // alone (which browsers may cut short).
  useEffect(() => {
    if (!state.currentUser?.id) return;
    const flush = () => flushCloudStateSync(state.currentUser.id);
    const onVis = () => { if (document.hidden) flush(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [state.currentUser?.id]);

  // ── Track sync status for the header badge ───────────────────────────────
  useEffect(() => onSyncStatusChange(setSyncStatus), []);

  useEffect(() => {
    let tag = document.querySelector('meta[name="viewport"]');
    if (!tag) { tag = document.createElement("meta"); tag.name = "viewport"; document.head.appendChild(tag); }
    tag.content = "width=device-width, initial-scale=1, viewport-fit=cover";
  }, []);

  applyTheme(state.theme?.name, state.theme?.mode, state.uiTransparency, state.popupTransparency, state.customTheme);

  // Check for shared trade link
  const hash = window.location.hash;
  if (hash.startsWith("#share=")) {
    return (
      <>
        <style>{buildGlobalCSS()}</style>
        <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
          <PlanAnnouncementBanner />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
           <PublicTradeView id={hash.slice(7)} />
          </div>
        </div>
      </>
    );
  }
  if (hash.startsWith("#sharemonth=")) {
    return (
      <>
        <style>{buildGlobalCSS()}</style>
        <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
          <PlanAnnouncementBanner />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
           <PublicMonthView id={hash.slice(12)} />
          </div>
        </div>
      </>
    );
  }

  if (hash.startsWith("#profile=")) {
    return (
      <>
        <style>{buildGlobalCSS()}</style>
        <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
          <PlanAnnouncementBanner />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
           <PublicProfileView handle={hash.slice(9)} />
          </div>
        </div>
      </>
    );
  }

  if (!authChecked) return (
    <>
      <style>{buildGlobalCSS()}</style>
      <div style={{ minHeight: "100vh", background: C.bg }}><SpadeLoader label="Loading…" /></div>
    </>
  );

  if (state.currentUser && loadError) return (
    <>
      <style>{buildGlobalCSS()}</style>
      <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ width: "100%", maxWidth: 460, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, padding: 30, textAlign: "center" }}>
          <div style={{ fontSize: 30, marginBottom: 14 }}>⚠️</div>
          <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 10 }}>Couldn't reach your saved data</div>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 22, lineHeight: 1.6 }}>
            We couldn't confirm your cloud data loaded correctly, so — to protect your trades — nothing was changed. Check your internet connection and try again.
          </div>
          <button onClick={() => setRetryTick(t => t + 1)} style={{ background: C.accent, color: "#000", border: "none", borderRadius: 10, padding: "11px 22px", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>Retry</button>
        </div>
      </div>
    </>
  );

  if (state.currentUser && newAccountConfirm) return (
    <>
      <style>{buildGlobalCSS()}</style>
      <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ width: "100%", maxWidth: 480, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, padding: 30, textAlign: "center" }}>
          <div style={{ fontSize: 30, marginBottom: 14 }}>🔍</div>
          <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 10 }}>No saved data found for this account</div>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 6, lineHeight: 1.6 }}>
            We checked twice and found no trades in the cloud for <b style={{ color: C.text }}>{state.currentUser.email}</b>, and no local backup on this device either.
          </div>
          <div style={{ fontSize: 13, color: C.textMuted, marginBottom: 22, lineHeight: 1.6 }}>
            If this is your first time signing in, that's expected — go ahead and start fresh. But if you've logged trades on this account before, please retry first; starting fresh will save an empty journal and could overwrite your real data once it does load.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <button onClick={() => setRetryTick(t => t + 1)} style={{ background: C.accent, color: "#000", border: "none", borderRadius: 10, padding: "12px 22px", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>Retry Loading</button>
            <button onClick={() => {
              dispatch({ type: "IMPORT_DATA", data: { ...blankState(), currentUser: state.currentUser } });
              setNewAccountConfirm(false);
              setCloudLoaded(true);
            }} style={{ background: "transparent", color: C.textMuted, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 22px", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>Yes, this is a new account — start fresh</button>
          </div>
        </div>
      </div>
    </>
  );

  if (!state.currentUser) return (
    <>
      <style>{buildGlobalCSS()}</style>
      <div style={{
        position: "fixed", inset: 0, zIndex: -1, pointerEvents: "none", background: C.bg,
        backgroundImage: `
          radial-gradient(ellipse 900px 600px at -5% -10%, ${C.accent}14, transparent 60%),
          radial-gradient(ellipse 700px 500px at 105% 105%, ${C.accent2}10, transparent 60%),
          linear-gradient(${C.border}22 1px, transparent 1px),
          linear-gradient(90deg, ${C.border}22 1px, transparent 1px)
        `,
        backgroundSize: "auto, auto, 42px 42px, 42px 42px",
      }} />
      <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
        <PlanAnnouncementBanner />
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          {showLanding ? (
            <LandingPage
              state={state}
              onSignIn={() => setShowLanding(false)}
              onDemo={() => { dispatch({ type: "ENTER_DEMO", data: buildDemoState() }); setShowLanding(false); }}
            />
          ) : <AuthScreen state={state} dispatch={dispatch} onDemo={() => dispatch({ type: "ENTER_DEMO", data: buildDemoState() })} />}
        </div>
      </div>
    </>
  );

  if (!cloudLoaded && !state.isDemo) return (
    <>
      <style>{buildGlobalCSS()}</style>
      <div style={{ minHeight: "100vh", background: C.bg }}><SpadeLoader label="Loading your journal…" /></div>
    </>
  );

  const modalType = typeof state.modal === "string" ? state.modal : state.modal?.type;

  const gatedPage = (id, node, gateTitle, gateDesc) =>
    (PLUS_ONLY_PAGES[id] && !isPlus(state)) ? <UpgradeGate title={gateTitle} desc={gateDesc} dispatch={dispatch} /> : node;

  const pages = {
    dashboard: <Dashboard state={state} dispatch={dispatch} setPage={setPage} />,
    journal: <Journal state={state} dispatch={dispatch} setPage={setPage} />,
    preparation: <PreparationPage state={state} dispatch={dispatch} />,
    checklist: <ChecklistPage state={state} dispatch={dispatch} />,
    news: <EconomicCalendarPage state={state} />,
    markethours: <MarketHoursPage state={state} />,
    import: isPlus(state) ? <ImportTrades state={state} dispatch={dispatch} setPage={setPage} /> : <UpgradeGate title="Bulk import is a Journal Plus feature" desc="Import trades from any broker/CSV in bulk once you upgrade to Journal Plus." dispatch={dispatch} />,
    mynotes: gatedPage("mynotes", <MyNotes state={state} dispatch={dispatch} />, "My Notes is a Journal Plus feature", "Unlock daily journaling — Graces & Goals, Quick Notes, Advanced Self Review, Mentor Notes, and Past Entries."),
    strategies: <Strategies state={state} dispatch={dispatch} />,
    analytics: gatedPage("analytics", <Analytics state={state} />, "Analytics is a Journal Plus feature", "Unlock full performance breakdowns by setup, session, timeframe, symbol, and more."),
    myrecord: gatedPage("myrecord", <MyRecord state={state} />, "My Record is a Journal Plus feature", "Track your lifetime green-day vs. red-day record, win/loss trade counts, and pips gained/lost — lifetime, this year, and this month."),
    emotions: gatedPage("emotions", <EmotionsScore state={state} dispatch={dispatch} setPage={setPage} />, "Edge Score is a Journal Plus feature", "Track your Behavioral Edge Score, emotional patterns, and coaching insights."),
    finances: gatedPage("finances", <Finances state={state} dispatch={dispatch} />, "Prop Firm Tracker is a Journal Plus feature", "Track evaluation costs, payouts, ROI, and breached accounts across every prop firm."),
    livecapital: gatedPage("livecapital", <LiveCapital state={state} dispatch={dispatch} setPage={setPage} />, "Live Capital is a Journal Plus feature", "Track live account drawdown, risk buffer, growth pacing, and capital rules."),
    friends: <FriendsPage state={state} friends={friends} calls={calls} calShare={calShare} />,
    settings: <Settings state={state} dispatch={dispatch} />,
  };

  const watermark = state.watermark;
  const currentNav = NAV.find(n => n.id === page) || (page === "import" ? { icon: <NavIcon name="import" />, label: "Import Trades" } : page === "settings" ? { icon: <NavIcon name="settings" />, label: "Settings" } : null);
  const watermarkMode = watermark?.mode || (watermark?.dataUrl ? "custom" : "spade");
  const watermarkImgSrc = watermarkMode === "logo" ? C.logoUrl : watermarkMode === "custom" ? watermark?.dataUrl : null;

  return (
    <>
      <style>{buildGlobalCSS()}</style>
      <PrivacyGuard state={state} dispatch={dispatch}>
      {/* Ambient background — soft neon glows in two corners + a faint grid,
          sits behind the watermark and all page content. */}
      <div style={{
        position: "fixed", inset: 0, zIndex: -1, pointerEvents: "none", background: C.bg,
        backgroundImage: `
          radial-gradient(ellipse 900px 600px at -5% -10%, ${C.accent}14, transparent 60%),
          radial-gradient(ellipse 700px 500px at 105% 105%, ${C.accent2}10, transparent 60%),
          linear-gradient(${C.border}22 1px, transparent 1px),
          linear-gradient(90deg, ${C.border}22 1px, transparent 1px)
        `,
        backgroundSize: "auto, auto, 42px 42px, 42px 42px",
      }} />
      {watermarkImgSrc ? (
        <div style={{ position: "fixed", inset: 0, zIndex: 0, backgroundImage: `url(${watermarkImgSrc})`, backgroundSize: "contain", backgroundPosition: "center", backgroundRepeat: "no-repeat", opacity: (watermark.opacity ?? 20) / 100, pointerEvents: "none" }} />
      ) : (
        <div style={{ position: "fixed", inset: 0, zIndex: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: (watermark?.opacity ?? 20) / 100, pointerEvents: "none" }}>
          <span style={{ fontSize: "min(60vw, 60vh)", lineHeight: 1, color: C.accent }}>✓</span>
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", height: "100vh", position: "relative", zIndex: 1 }}>
        {state.isDemo ? <DemoModeBanner dispatch={dispatch} /> : <PlanAnnouncementBanner />}
        <TopHeader state={state} dispatch={dispatch} setPage={setPage} page={page} syncStatus={syncStatus} />
        <div className="app-shell" style={{ display: "flex", flex: 1, overflow: "hidden", minHeight: 0 }}>
          <Sidebar page={page} setPage={setPage} state={state} dispatch={dispatch} mobileNavOpen={mobileNavOpen} onClose={() => setMobileNavOpen(false)} friendsBadge={friends.badge} />
          <div className="app-main" style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
            <div className="mobile-topbar">
              <button onClick={() => setMobileNavOpen(true)} aria-label="Open menu" style={{ background: "none", border: "none", color: C.text, fontSize: 22, cursor: "pointer", padding: "4px 6px", position: "relative" }}>☰{friends.badge > 0 && <span style={{ position: "absolute", top: 2, right: 0, width: 9, height: 9, borderRadius: "50%", background: C.red, boxShadow: `0 0 6px ${C.red}` }} />}</button>
              <div style={{ fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflow: "hidden" }}><span>{currentNav?.icon}</span><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentNav?.label}</span></div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                <ThemeModeToggle state={state} dispatch={dispatch} />
                <SyncBadge status={syncStatus} />
                <button className="btn-teal-outline" onClick={() => openAddTrade(state, dispatch)} style={{ fontWeight: 700, fontSize: 13, borderRadius: 8, padding: "6px 12px" }}>+ Trade</button>
              </div>
            </div>
            <div style={{ flex: 1, overflow: "hidden", minHeight: 0 }}>
              <div key={page} className="page-transition" style={{ height: "100%" }}>
                <PageErrorBoundary key={page}>{pages[page]}</PageErrorBoundary>
              </div>
            </div>
          </div>
          {modalType === "welcome" && <WelcomeModal state={state} dispatch={dispatch} />}
          {modalType === "add_trade" && <AddTradeModal state={state} dispatch={dispatch} />}
          {modalType === "upgrade" && <UpgradeModal state={state} dispatch={dispatch} />}
          {modalType === "playbook_detail" && (() => {
            const s = state.strategies.find(x => x.id === state.modal.id);
            return s ? <PlaybookDetailModal s={s} trades={state.trades} state={state} dispatch={dispatch} onClose={() => dispatch({ type: "CLOSE_MODAL" })} /> : null;
          })()}
        </div>
      </div>
      </PrivacyGuard>
      <CallOverlay calls={calls} friends={friends} />
    </>
  );
}

// Inner component for page state (hooks rules)
const _App = App;
export { _App };
