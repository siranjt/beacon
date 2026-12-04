"use client";

/**
 * Miss Payment Beacon — LocalTime cell.
 *
 * Renders the current time in the customer's local timezone + the
 * timezone abbreviation, mirroring the "LOCAL TIME 8:12 AM CST" chip
 * Shakthi + Joshi call-sheet.
 *
 * The actual timezone resolution is server-side (see
 * `lib/miss-payment/gbp-timezone.ts`). This component just formats the
 * pre-resolved IANA zone via `Intl.DateTimeFormat`, so DST transitions
 * CST↔CDT / EST↔EDT / MST↔MDT / PST↔PDT are handled by the browser
 * without redeploying anything.
 *
 * Updates every 30 seconds — more than enough precision for an
 * "is it a reasonable hour to call" judgement. React cleans up the
 * interval on unmount via useEffect's return.
 */

import { useEffect, useState } from "react";

const TICK_MS = 30_000;

/**
 * Format "8:12 AM" + "CST" for the given IANA zone at the given Date.
 * Returns null fields when the formatter throws (shouldn't happen for
 * a valid zone — but Intl's behavior for bad inputs is implementation-
 * defined, so we guard).
 */
function format(now: Date, tz: string): { time: string; abbr: string } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: tz,
      timeZoneName: "short",
    }).formatToParts(now);
    const h = parts.find((p) => p.type === "hour")?.value ?? "";
    const m = parts.find((p) => p.type === "minute")?.value ?? "";
    const d = parts.find((p) => p.type === "dayPeriod")?.value ?? "";
    const abbr = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    return { time: `${h}:${m} ${d}`, abbr };
  } catch {
    return null;
  }
}

export default function LocalTime({ tz }: { tz: string | null | undefined }) {
  // Hooks must be unconditional; render-time guard on `tz` sits below.
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (!tz) return;
    const id = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(id);
  }, [tz]);

  if (!tz) {
    return (
      <div className="flex flex-col items-start">
        <span className="text-[11px] italic text-zoca-textDim">—</span>
      </div>
    );
  }

  const f = format(now, tz);
  if (!f) {
    return (
      <div className="flex flex-col items-start">
        <span className="text-[11px] italic text-zoca-textDim">—</span>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col items-start leading-tight"
      title={tz}
    >
      <span className="font-mono text-[12px] font-semibold text-zoca-text whitespace-nowrap">
        {f.time}
      </span>
      <span className="text-[10px] uppercase tracking-wide text-zoca-textMuted">
        {f.abbr}
      </span>
    </div>
  );
}
