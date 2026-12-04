/* ============================================================
   A Better City — Calculator analytics + feedback proxy (Cloudflare Worker)

   Receives a small JSON payload from a fare calculator (session analytics,
   and/or a free-text feedback submission) and forwards it to the right
   Airtable table, keeping the Airtable token server-side. The token NEVER
   appears in this file or in the public tool — it is read at runtime from
   the Worker's environment.

   ---- Security design (2026-12, written up for the record) ----
   This Worker is a public, unauthenticated POST endpoint by design — there
   is no realistic way to "log in" an anonymous visitor using this tool, and
   that was already true before feedback existed. Given that, the design
   goal is: nothing a client sends can make this Worker do anything other
   than write a few known, fixed fields into one of exactly two known
   tables.
     - WHICH TABLE a write goes to is never taken from the client directly.
       `data.org` must exactly match one of the two hardcoded keys in
       ORG_TABLE_ENV below; anything else is rejected (400) before any
       Airtable call is made. The actual table ID used always comes from
       this Worker's own environment variables, never from the request.
     - WHICH COLUMN each value lands in is fixed by this file's own code
       (the literal string keys in buildFields() below), never derived
       from a client-supplied field name. A client can change the VALUE of
       "Feedback" or "Winner", for instance, but can't make up a new
       column name or redirect a value into a different one.
     - There's no SQL (or any other query language) anywhere in this
       pipeline — Airtable's REST API takes structured JSON field values,
       not interpolated query strings, so classic injection styles don't
       apply here the way they would against a raw SQL backend. The one
       place free-text user input (Feedback) ends up is as the literal
       string value of a fixed field, which Airtable stores and displays
       as plain text, not executable content.
     - The free-text Feedback value is trimmed and capped at 2000
       characters server-side (see sanitizeFeedback() below) — enforced
       here, not just in the page's own <textarea maxlength>, since anyone
       can POST to this endpoint directly with curl and skip the page
       entirely. An empty-after-trim submission is dropped rather than
       written as a blank row.
     - The Airtable token stays a server-side Secret, exactly as before —
       nothing about adding feedback changes where it lives.
     - CORS (the Access-Control-Allow-Origin allow-list below) only
       controls which web pages a BROWSER will let call this endpoint on
       their own JS's behalf. It is not an authentication system, and a
       determined caller can always bypass it with a direct HTTP request
       outside a browser (this is already true of ordinary CORS and isn't
       something this design can fully close, since the calculators
       themselves are public pages with no login) — worth knowing, not a
       new gap introduced here.
     - No per-IP rate limiting is implemented (would need Cloudflare KV or
       Durable Objects, real added complexity against this project's
       "free and simple" standard). The length cap bounds how much any
       single spam row could hold; worst case for abuse is a handful of
       junk rows in Airtable, which the user can see and delete directly,
       not a security hole in the usual sense.

   ---- Deploy (no CLI needed) ----
   1. dash.cloudflare.com  →  Workers & Pages  →  airtable-calc-automation
      →  Edit code  →  paste this whole file  →  Deploy.
   2. Worker  →  Settings  →  Variables and Secrets — these should already
      be set from the last round, confirm they're still:
        AIRTABLE_TOKEN      (Secret)  Airtable personal access token,
                                      scoped to ONLY the Calculator Metrics
                                      base, data.records:read + write
        AIRTABLE_BASE       (Text)    app8x8hA8Na5v4GRZ
        AIRTABLE_TABLE_BU   (Text)    "BU Fare Calculator"
        AIRTABLE_TABLE_MGH  (Text)    "MGH Fare Calculator"  <- NEW, add this
      Optional:
        ALLOWED_ORIGINS     (Text)    comma-separated list of sites allowed
                                      to POST here. Defaults to the GitHub
                                      Pages origin below.
   3. Copy the Worker's URL (…workers.dev) and confirm it matches
      BU_CONFIG.analytics.endpoint in bu-fare-calculator/calculator.js and
      MGH_CONFIG.analytics.endpoint in mgh-fare-calculator/calculator.js.
   ============================================================ */

const DEFAULT_ALLOWED = ["https://oouadani1.github.io"];

// Fixed, server-side lookup from the exact org string each tool sends to
// the env var holding THAT org's own table. A client can never pick an
// arbitrary table — only one of these two keys is ever accepted.
const ORG_TABLE_ENV = {
  "Boston University": "AIRTABLE_TABLE_BU",
  "Massachusetts General Hospital": "AIRTABLE_TABLE_MGH",
};

const FEEDBACK_MAX_LENGTH = 2000;

function sanitizeFeedback(raw) {
  if (raw == null) return "";
  const trimmed = raw.toString().trim();
  if (!trimmed) return "";
  return trimmed.slice(0, FEEDBACK_MAX_LENGTH);
}

/** Builds the Airtable fields object for this payload. Every key here is
 * a literal, fixed column name — never taken from the request. Optional
 * per-tool fields (Campus/Parking Location for BU, Garage/Distance
 * Miles/Fuel Monthly Cost for MGH) are only added when the matching
 * payload property is present, which happens naturally since each tool
 * only ever sends its own shape. */
function buildFields(data, org) {
  const fields = {
    "Organization": org,
    "Source": data.source || "",
  };
  if (data.topMode) fields["Top Mode"] = data.topMode;
  if (data.product) fields["Product"] = data.product;
  if (data.transitMode) fields["Transit Mode"] = data.transitMode;
  if (data.campus) fields["Campus"] = data.campus;
  if (data.parkingLocation) fields["Parking Location"] = data.parkingLocation;
  if (data.garage) fields["Garage"] = data.garage;
  if (data.distanceMiles != null) fields["Distance Miles"] = Number(data.distanceMiles) || 0;
  if (data.tripsPerWeek != null) fields["Trips Per Week"] = Number(data.tripsPerWeek) || 0;
  if (data.parkAndRide != null) {
    fields["Park and Ride"] = !!data.parkAndRide;
    if (data.parkAndRide && data.parkAndRideDays != null) fields["Park and Ride Days"] = Number(data.parkAndRideDays) || 0;
  }
  if (data.reducedFare != null) fields["Reduced Fare"] = !!data.reducedFare;
  if (data.bluebikesAdded != null) fields["Bluebikes Added"] = !!data.bluebikesAdded;
  if (data.winner) fields["Winner"] = data.winner;
  if (data.passMonthlyCost != null) fields["Pass Monthly Cost"] = Number(data.passMonthlyCost) || 0;
  if (data.otherMonthlyCost != null) fields["Other Monthly Cost"] = Number(data.otherMonthlyCost) || 0;
  if (data.fuelMonthlyCost != null) fields["Fuel Monthly Cost"] = Number(data.fuelMonthlyCost) || 0;
  if (data.annualSavings != null) fields["Annual Savings"] = Number(data.annualSavings) || 0;
  const feedback = sanitizeFeedback(data.feedback);
  if (feedback) fields["Feedback"] = feedback;
  return fields;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGINS
      ? env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
      : DEFAULT_ALLOWED;
    const allowOrigin = allowed.includes(origin) ? origin : allowed[0];

    const cors = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: cors });
    }

    let data;
    try {
      data = await request.json();
    } catch (err) {
      return new Response("Bad JSON", { status: 400, headers: cors });
    }

    const org = (data.org || "").toString().trim();
    const tableEnvVar = ORG_TABLE_ENV[org];
    if (!tableEnvVar) {
      // Unknown org = refuse rather than guess which table to write to.
      return new Response("Unknown org", { status: 400, headers: cors });
    }
    const tableName = env[tableEnvVar];
    if (!tableName) {
      return new Response(`Worker is missing its ${tableEnvVar} setting`, { status: 500, headers: cors });
    }

    const fields = buildFields(data, org);

    const base = `https://api.airtable.com/v0/${env.AIRTABLE_BASE}/${encodeURIComponent(tableName)}`;
    const recordId = (data.recordId || "").toString().trim();
    const authHeaders = {
      Authorization: `Bearer ${env.AIRTABLE_TOKEN}`,
      "Content-Type": "application/json",
    };

    // A session (kept live-updated as inputs change) is a single record:
    // no recordId yet means this is the session's first write, so create
    // one; otherwise update that same record in place rather than filing
    // a new row per keystroke. A feedback submission reuses this exact
    // same upsert, just with the Feedback field included this one time.
    const res = recordId
      ? await fetch(`${base}/${encodeURIComponent(recordId)}`, {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ fields, typecast: true }),
        })
      : await fetch(base, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ records: [{ fields }], typecast: true }),
        });

    if (!res.ok) {
      const detail = await res.text();
      return new Response(`Airtable error: ${detail}`, { status: 502, headers: cors });
    }

    const result = await res.json();
    const savedId = recordId || (result.records && result.records[0] && result.records[0].id);

    return new Response(JSON.stringify({ ok: true, recordId: savedId }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
