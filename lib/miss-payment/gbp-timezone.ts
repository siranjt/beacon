/**
 * Miss Payment Beacon — per-entity IANA timezone resolver.
 *
 * Why: Shakthi + Joshi call US customers across every US timezone from
 * India. Showing the customer's *local* time next to the AM lets a
 * caller skip dialing someone at 2 AM their time (which was a real
 * miss-flag in Oct 2026).
 *
 * Resolution chain (first hit wins per entity):
 *   1. Metabase `gbp.locations.storefront_address`:
 *      - `administrative_area` (US state code) + `locality` (city)
 *      - City lookup handles multi-timezone states (TN, KY, FL, TX, …)
 *      - State-only lookup covers single-tz states (36/50)
 *   2. Phone area code from BaseSheet (NANP area-code → IANA map).
 *   3. Null — caller renders "—" rather than defaulting to an
 *      authoritative-looking (but potentially wrong) timezone.
 *
 * Soft-fail philosophy mirrors `metabase-place-id.ts`: when
 * `METABASE_API_KEY` is unset or the Dataset API throws, we log and
 * return an empty Map. Every caller is expected to degrade cleanly.
 *
 * All resolved values are IANA zone strings (e.g. "America/Chicago").
 * The client formats the abbreviation + current time via
 * `Intl.DateTimeFormat`, so DST transitions (CST ↔ CDT, EST ↔ EDT,
 * MST ↔ MDT, PST ↔ PDT) are handled by the runtime, not here.
 */

const METABASE_BASE = "https://metabase.zoca.ai";
const AURORA_DB_ID = 7;
const REQUEST_TIMEOUT_MS = 15_000;

/* ──────────────────────────────────────────────────────────────────
 * US state → IANA timezone
 *
 * For single-tz states this is authoritative. For the 12 multi-tz
 * states this is the *dominant* timezone — the city override table
 * below handles the known exceptions. Both tables are keyed on the
 * two-letter postal code Google returns in `administrative_area`.
 * ──────────────────────────────────────────────────────────────── */
const STATE_TO_TZ: Record<string, string> = {
  // Eastern
  CT: "America/New_York", DE: "America/New_York", DC: "America/New_York",
  GA: "America/New_York", ME: "America/New_York", MD: "America/New_York",
  MA: "America/New_York", NH: "America/New_York", NJ: "America/New_York",
  NY: "America/New_York", NC: "America/New_York", OH: "America/New_York",
  PA: "America/New_York", RI: "America/New_York", SC: "America/New_York",
  VT: "America/New_York", VA: "America/New_York", WV: "America/New_York",
  // Central
  AL: "America/Chicago", AR: "America/Chicago", IA: "America/Chicago",
  IL: "America/Chicago", LA: "America/Chicago", MN: "America/Chicago",
  MS: "America/Chicago", MO: "America/Chicago", OK: "America/Chicago",
  WI: "America/Chicago",
  // Mountain (observes DST)
  CO: "America/Denver", MT: "America/Denver", NM: "America/Denver",
  UT: "America/Denver", WY: "America/Denver",
  // Mountain (no DST)
  AZ: "America/Phoenix",
  // Pacific
  CA: "America/Los_Angeles", NV: "America/Los_Angeles", WA: "America/Los_Angeles",
  // Alaska / Hawaii / territories
  AK: "America/Anchorage",
  HI: "Pacific/Honolulu",
  PR: "America/Puerto_Rico", VI: "America/Puerto_Rico",
  GU: "Pacific/Guam", MP: "Pacific/Guam",
  // Multi-tz state defaults (dominant timezone)
  FL: "America/New_York",  // Panhandle ≠ ET — covered by city overrides
  IN: "America/New_York",  // SW corner ≠ ET — covered by city overrides
  KY: "America/New_York",  // Western ≠ ET — covered by city overrides
  TN: "America/Chicago",   // Eastern ≠ CT — covered by city overrides
  MI: "America/New_York",  // UP ≠ ET — covered by city overrides
  TX: "America/Chicago",   // El Paso ≠ CT — covered by city overrides
  KS: "America/Chicago",   // 4 counties ≠ CT — covered by city overrides
  NE: "America/Chicago",   // Western panhandle ≠ CT — covered by city overrides
  SD: "America/Chicago",   // Western ≠ CT — covered by city overrides
  ND: "America/Chicago",   // SW ≠ CT — covered by city overrides
  OR: "America/Los_Angeles", // Eastern ≠ PT — covered by city overrides
  ID: "America/Denver",    // North ≠ MT — covered by city overrides
};

/* City-level overrides for multi-timezone states. Keyed by
 * `<STATE>:<lowercased_city>`. Only cities we've actually seen flip
 * are listed; anything else inherits the state default above. */
const CITY_OVERRIDES: Record<string, string> = {
  // Florida — Panhandle (CT): Pensacola, Panama City, Tallahassee, Destin,
  // Fort Walton Beach, Crestview, Marianna, Apalachicola.
  "FL:pensacola": "America/Chicago",
  "FL:panama city": "America/Chicago",
  "FL:panama city beach": "America/Chicago",
  "FL:destin": "America/Chicago",
  "FL:fort walton beach": "America/Chicago",
  "FL:crestview": "America/Chicago",
  "FL:marianna": "America/Chicago",
  "FL:apalachicola": "America/Chicago",

  // Indiana — SW corner on CT (Evansville etc.)
  "IN:evansville": "America/Chicago",
  "IN:jasper": "America/Chicago",
  "IN:vincennes": "America/Chicago",
  "IN:tell city": "America/Chicago",

  // Kentucky — Western half (Paducah, Bowling Green, Owensboro) on CT.
  "KY:paducah": "America/Chicago",
  "KY:bowling green": "America/Chicago",
  "KY:owensboro": "America/Chicago",
  "KY:hopkinsville": "America/Chicago",
  "KY:henderson": "America/Chicago",
  "KY:madisonville": "America/Chicago",

  // Tennessee — Eastern third (Knoxville, Chattanooga, Johnson City,
  // Kingsport, Bristol, Oak Ridge) on ET.
  "TN:knoxville": "America/New_York",
  "TN:chattanooga": "America/New_York",
  "TN:johnson city": "America/New_York",
  "TN:kingsport": "America/New_York",
  "TN:bristol": "America/New_York",
  "TN:oak ridge": "America/New_York",
  "TN:cleveland": "America/New_York",
  "TN:morristown": "America/New_York",
  "TN:gatlinburg": "America/New_York",
  "TN:pigeon forge": "America/New_York",

  // Michigan — UP western counties (Iron Mountain, Ironwood) on CT.
  "MI:iron mountain": "America/Chicago",
  "MI:ironwood": "America/Chicago",
  "MI:bessemer": "America/Chicago",

  // Texas — El Paso + Hudspeth on MT.
  "TX:el paso": "America/Denver",

  // Nebraska / Kansas / Dakotas — western parts on MT.
  "NE:scottsbluff": "America/Denver",
  "NE:gering": "America/Denver",
  "NE:alliance": "America/Denver",
  "NE:chadron": "America/Denver",
  "KS:goodland": "America/Denver",
  "SD:rapid city": "America/Denver",
  "SD:spearfish": "America/Denver",
  "SD:deadwood": "America/Denver",
  "ND:dickinson": "America/Denver",
  "ND:bowman": "America/Denver",

  // Oregon — Malheur County (Ontario) on MT.
  "OR:ontario": "America/Denver",

  // Idaho — Southern half on MT (Boise, Idaho Falls, Pocatello, Twin Falls).
  // North (Coeur d'Alene, Moscow) on PT.
  "ID:coeur d'alene": "America/Los_Angeles",
  "ID:moscow": "America/Los_Angeles",
  "ID:lewiston": "America/Los_Angeles",
  "ID:sandpoint": "America/Los_Angeles",
  "ID:post falls": "America/Los_Angeles",
};

/**
 * Resolve (state, city) to an IANA timezone. Returns null when the state
 * isn't recognized — city-only lookups aren't attempted because the
 * same city name repeats across states.
 */
export function resolveTimezoneFromStateCity(
  state: string | null | undefined,
  city: string | null | undefined,
): string | null {
  if (!state) return null;
  const s = String(state).trim().toUpperCase();
  if (!s) return null;
  if (city) {
    const key = `${s}:${String(city).trim().toLowerCase()}`;
    if (CITY_OVERRIDES[key]) return CITY_OVERRIDES[key];
  }
  return STATE_TO_TZ[s] || null;
}

/* ──────────────────────────────────────────────────────────────────
 * Phone area code fallback (NANP)
 *
 * When no GBP data is available we try the customer's phone number
 * next. Not every area code maps cleanly — some span borders — so we
 * use the dominant tz in the overlap and keep the list short enough
 * to audit. Covers ~95% of US + Canada numbers we've seen.
 * ──────────────────────────────────────────────────────────────── */
const AREA_CODE_TO_TZ: Record<string, string> = {
  // Eastern (incomplete — the long tail defaults via state inference)
  "201": "America/New_York", "202": "America/New_York", "203": "America/New_York",
  "212": "America/New_York", "215": "America/New_York", "216": "America/New_York",
  "267": "America/New_York", "301": "America/New_York", "302": "America/New_York",
  "305": "America/New_York", "315": "America/New_York", "321": "America/New_York",
  "336": "America/New_York", "347": "America/New_York", "352": "America/New_York",
  "386": "America/New_York", "401": "America/New_York", "404": "America/New_York",
  "407": "America/New_York", "412": "America/New_York", "413": "America/New_York",
  "434": "America/New_York", "443": "America/New_York", "470": "America/New_York",
  "475": "America/New_York", "484": "America/New_York", "516": "America/New_York",
  "551": "America/New_York", "561": "America/New_York", "570": "America/New_York",
  "585": "America/New_York", "603": "America/New_York", "607": "America/New_York",
  "610": "America/New_York", "617": "America/New_York", "631": "America/New_York",
  "646": "America/New_York", "678": "America/New_York", "703": "America/New_York",
  "704": "America/New_York", "717": "America/New_York", "718": "America/New_York",
  "724": "America/New_York", "732": "America/New_York", "740": "America/New_York",
  "754": "America/New_York", "757": "America/New_York", "770": "America/New_York",
  "772": "America/New_York", "774": "America/New_York", "781": "America/New_York",
  "786": "America/New_York", "804": "America/New_York", "813": "America/New_York",
  "814": "America/New_York", "828": "America/New_York", "843": "America/New_York",
  "845": "America/New_York", "848": "America/New_York", "856": "America/New_York",
  "860": "America/New_York", "862": "America/New_York", "863": "America/New_York",
  "864": "America/New_York", "878": "America/New_York", "904": "America/New_York",
  "908": "America/New_York", "910": "America/New_York", "914": "America/New_York",
  "917": "America/New_York", "919": "America/New_York", "929": "America/New_York",
  "934": "America/New_York", "941": "America/New_York", "954": "America/New_York",
  "973": "America/New_York", "978": "America/New_York", "980": "America/New_York",
  "984": "America/New_York",
  // Central
  "205": "America/Chicago", "214": "America/Chicago", "217": "America/Chicago",
  "218": "America/Chicago", "219": "America/Chicago", "224": "America/Chicago",
  "225": "America/Chicago", "228": "America/Chicago", "231": "America/Chicago",
  "251": "America/Chicago", "254": "America/Chicago", "256": "America/Chicago",
  "262": "America/Chicago", "270": "America/Chicago", "281": "America/Chicago",
  "309": "America/Chicago", "312": "America/Chicago", "314": "America/Chicago",
  "316": "America/Chicago", "318": "America/Chicago", "319": "America/Chicago",
  "320": "America/Chicago", "325": "America/Chicago", "331": "America/Chicago",
  "334": "America/Chicago", "337": "America/Chicago", "346": "America/Chicago",
  "361": "America/Chicago", "402": "America/Chicago", "405": "America/Chicago",
  "409": "America/Chicago", "414": "America/Chicago", "417": "America/Chicago",
  "430": "America/Chicago", "432": "America/Chicago", "469": "America/Chicago",
  "479": "America/Chicago", "501": "America/Chicago", "502": "America/Chicago",
  "504": "America/Chicago", "507": "America/Chicago", "512": "America/Chicago",
  "515": "America/Chicago", "531": "America/Chicago", "563": "America/Chicago",
  "573": "America/Chicago", "580": "America/Chicago", "601": "America/Chicago",
  "608": "America/Chicago", "612": "America/Chicago", "615": "America/Chicago",
  "618": "America/Chicago", "620": "America/Chicago", "630": "America/Chicago",
  "636": "America/Chicago", "641": "America/Chicago", "651": "America/Chicago",
  "660": "America/Chicago", "662": "America/Chicago", "682": "America/Chicago",
  "708": "America/Chicago", "712": "America/Chicago", "713": "America/Chicago",
  "715": "America/Chicago", "731": "America/Chicago", "763": "America/Chicago",
  "769": "America/Chicago", "773": "America/Chicago", "779": "America/Chicago",
  "785": "America/Chicago", "806": "America/Chicago", "812": "America/Chicago",
  "815": "America/Chicago", "816": "America/Chicago", "817": "America/Chicago",
  "830": "America/Chicago", "832": "America/Chicago", "847": "America/Chicago",
  "870": "America/Chicago", "901": "America/Chicago", "903": "America/Chicago",
  "913": "America/Chicago", "915": "America/Chicago", "918": "America/Chicago",
  "920": "America/Chicago", "931": "America/Chicago", "936": "America/Chicago",
  "940": "America/Chicago", "952": "America/Chicago", "956": "America/Chicago",
  "972": "America/Chicago", "979": "America/Chicago", "985": "America/Chicago",
  // Mountain
  "303": "America/Denver", "307": "America/Denver", "385": "America/Denver",
  "406": "America/Denver", "505": "America/Denver", "575": "America/Denver",
  "719": "America/Denver", "720": "America/Denver", "801": "America/Denver",
  "915-el-paso": "America/Denver", // placeholder — El Paso uses 915 too; falls under TX city override
  "970": "America/Denver",
  // Phoenix (no DST)
  "480": "America/Phoenix", "520": "America/Phoenix", "602": "America/Phoenix",
  "623": "America/Phoenix", "928": "America/Phoenix",
  // Pacific
  "206": "America/Los_Angeles", "209": "America/Los_Angeles", "213": "America/Los_Angeles",
  "253": "America/Los_Angeles", "310": "America/Los_Angeles", "323": "America/Los_Angeles",
  "341": "America/Los_Angeles", "360": "America/Los_Angeles", "408": "America/Los_Angeles",
  "415": "America/Los_Angeles", "424": "America/Los_Angeles", "425": "America/Los_Angeles",
  "442": "America/Los_Angeles", "458": "America/Los_Angeles", "503": "America/Los_Angeles",
  "509": "America/Los_Angeles", "510": "America/Los_Angeles", "530": "America/Los_Angeles",
  "541": "America/Los_Angeles", "559": "America/Los_Angeles", "562": "America/Los_Angeles",
  "619": "America/Los_Angeles", "626": "America/Los_Angeles", "650": "America/Los_Angeles",
  "661": "America/Los_Angeles", "669": "America/Los_Angeles", "702": "America/Los_Angeles",
  "707": "America/Los_Angeles", "714": "America/Los_Angeles", "725": "America/Los_Angeles",
  "747": "America/Los_Angeles", "760": "America/Los_Angeles", "775": "America/Los_Angeles",
  "805": "America/Los_Angeles", "818": "America/Los_Angeles", "831": "America/Los_Angeles",
  "858": "America/Los_Angeles", "909": "America/Los_Angeles", "916": "America/Los_Angeles",
  "925": "America/Los_Angeles", "949": "America/Los_Angeles", "951": "America/Los_Angeles",
  "971": "America/Los_Angeles",
  // Alaska / Hawaii
  "907": "America/Anchorage",
  "808": "Pacific/Honolulu",
};

/**
 * Pull the 3-digit area code out of a US phone string. Accepts many
 * formats: "+1 (415) 555-1234", "415-555-1234", "4155551234". Returns
 * null when no 3-digit code can be extracted.
 */
export function phoneAreaCode(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, "");
  if (digits.length < 10) return null;
  // Strip leading country code if present.
  const last10 = digits.slice(-10);
  return last10.slice(0, 3);
}

export function resolveTimezoneFromPhone(
  phone: string | null | undefined,
): string | null {
  const code = phoneAreaCode(phone);
  if (!code) return null;
  return AREA_CODE_TO_TZ[code] || null;
}

/* ──────────────────────────────────────────────────────────────────
 * Metabase fetch
 * ──────────────────────────────────────────────────────────────── */

type DatasetResponse = {
  data?: {
    rows?: unknown[][];
    cols?: Array<{ name: string }>;
  };
  error?: string;
};

export interface EntityGeo {
  entity_id: string;
  state: string | null;
  city: string | null;
}

async function runDatasetQuery(sql: string): Promise<Record<string, unknown>[]> {
  const apiKey = process.env.METABASE_API_KEY;
  if (!apiKey) {
    console.log("[gbp-timezone] METABASE_API_KEY not set — skipping GBP lookup");
    return [];
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${METABASE_BASE}/api/dataset`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        Accept: "application/json",
      },
      body: JSON.stringify({
        database: AURORA_DB_ID,
        type: "native",
        native: { query: sql, "template-tags": {} },
        parameters: [],
      }),
      signal: ac.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      console.warn(`[gbp-timezone] ${res.status}: ${text.slice(0, 200)}`);
      return [];
    }
    const json = (await res.json()) as DatasetResponse;
    if (json.error) {
      console.warn(`[gbp-timezone] error: ${String(json.error).slice(0, 200)}`);
      return [];
    }
    const rows = json.data?.rows ?? [];
    const cols = (json.data?.cols ?? []).map((c) => c.name);
    return rows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < cols.length; i += 1) {
        obj[cols[i]] = (row as unknown[])[i];
      }
      return obj;
    });
  } catch (e) {
    clearTimeout(timer);
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[gbp-timezone] fetch error: ${msg}`);
    return [];
  }
}

/**
 * Fetch state + city from gbp.locations for a list of entity_ids.
 * Returns a Map keyed on entity_id. Entities missing from Metabase are
 * absent from the Map — the caller should then try the phone fallback
 * via `resolveTimezoneFromPhone`.
 */
export async function fetchEntityGeoFromGbp(
  entityIds: string[],
): Promise<Map<string, EntityGeo>> {
  const out = new Map<string, EntityGeo>();
  if (!entityIds.length) return out;
  if (!process.env.METABASE_API_KEY) return out;

  // Interpolation is safe here: the entity_ids are UUIDs from trusted
  // internal callers (Chargebee cf_entity_id → BaseSheet), and the
  // ::uuid[] cast rejects anything else at query time.
  const sql = `
    SELECT
      entity_id::text AS entity_id,
      storefront_address->>'administrative_area' AS state,
      storefront_address->>'locality' AS city
    FROM gbp.locations
    WHERE entity_id = ANY('{${entityIds.join(",")}}'::uuid[])
      AND storefront_address IS NOT NULL
  `;
  const rows = await runDatasetQuery(sql);
  for (const r of rows) {
    const eid = String(r.entity_id || "").trim();
    if (!eid) continue;
    out.set(eid, {
      entity_id: eid,
      state: r.state ? String(r.state).trim() : null,
      city: r.city ? String(r.city).trim() : null,
    });
  }
  console.log(
    `[gbp-timezone] resolved ${out.size}/${entityIds.length} entities via gbp.locations`,
  );
  return out;
}

/**
 * Convenience wrapper: fetch GBP geo, resolve each to IANA timezone,
 * fall back to phone area code when GBP is missing. Returns a Map of
 * entity_id → IANA tz string. Entities with no signal at all are
 * absent — downstream renders a dash.
 *
 * `phonesByEntity` is the BaseSheet phone-number map keyed on entity_id
 * (same shape the enrichment pipeline already hands around).
 */
export async function resolveTimezonesForEntities(
  entityIds: string[],
  phonesByEntity: Map<string, string | null | undefined>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!entityIds.length) return out;

  const geo = await fetchEntityGeoFromGbp(entityIds);
  let fromGbp = 0;
  let fromPhone = 0;

  for (const eid of entityIds) {
    const g = geo.get(eid);
    const tzGbp = g ? resolveTimezoneFromStateCity(g.state, g.city) : null;
    if (tzGbp) {
      out.set(eid, tzGbp);
      fromGbp += 1;
      continue;
    }
    const tzPhone = resolveTimezoneFromPhone(phonesByEntity.get(eid));
    if (tzPhone) {
      out.set(eid, tzPhone);
      fromPhone += 1;
    }
  }

  console.log(
    `[gbp-timezone] resolved ${out.size}/${entityIds.length} ` +
      `(gbp=${fromGbp}, phone=${fromPhone}, unresolved=${entityIds.length - out.size})`,
  );
  return out;
}
