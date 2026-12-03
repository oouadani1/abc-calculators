/* ============================================================
   A Better City — Calculator analytics proxy (Cloudflare Worker)

   Receives a small JSON payload from the fare calculator and forwards it
   to Airtable, keeping the Airtable token server-side. The token NEVER
   appears in this file or in the public tool — it is read at runtime from
   the Worker's environment.

   ---- Deploy (no CLI needed) ----
   1. dash.cloudflare.com  →  Workers & Pages  →  Create  →  Worker.
   2. Paste this whole file in as the Worker code and deploy once.
   3. Worker  →  Settings  →  Variables and Secrets, add:
        AIRTABLE_TOKEN   (Secret)   your Airtable personal access token
        AIRTABLE_BASE    (Text)     app8x8hA8Na5v4GRZ (the "Calculator
                                    Metrics" base)
        AIRTABLE_TABLE   (Text)     "BU Fare Calculator" (2026-12 — this
                                    Worker now points at BU's own table,
                                    tblMvQOh9QySTrld8, not the old shared
                                    "MBTA Fare Calculator Table")
      Optional:
        ALLOWED_ORIGINS  (Text)     comma-separated list of sites allowed to
                                    POST here. Defaults to the GitHub Pages
                                    origin below. Add your ModX/site origin
                                    and any future host here.
   4. Copy the Worker's URL (…workers.dev) and confirm it matches
      BU_CONFIG.analytics.endpoint in bu-fare-calculator/calculator.js
      (and MGH_CONFIG.analytics.endpoint in mgh-fare-calculator/
      calculator.js — both point at the same Worker; MGH's own table
      doesn't exist yet, so its writes will 502 until one does, same
      as this Worker 502'd before this table existed).

   Scope the Airtable token to ONLY the analytics base, data.records:write.
   ============================================================ */

const DEFAULT_ALLOWED = ["https://oouadani1.github.io"];

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGINS
      ? env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
      : DEFAULT_ALLOWED;
    // Reflect the request origin only if it's on the allow-list; otherwise
    // fall back to the first allowed origin (so browsers on other sites
    // are refused by CORS rather than silently accepted).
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
    if (!org) {
      // No organization = nothing worth logging; the tool shouldn't send
      // these, but guard anyway.
      return new Response("Missing org", { status: 400, headers: cors });
    }

    // Map the tool's payload onto the "BU Fare Calculator" table's fields
    // (2026-12 schema redesign — one column per wizard question/output
    // instead of one prefixed "Transit" string, so each answer can be
    // filtered/grouped on independently in Airtable). Keep these names
    // in sync with the table's column names. typecast:true (below) lets
    // Airtable add new single-select choice values as they show up —
    // it won't retroactively relabel the one stale "employee" choice
    // left over from the old "Mode" field's previous life, but that's
    // harmless, inert clutter in the dropdown, not a data problem.
    const fields = {
      "Organization": org,
      "Top Mode": data.topMode || "",
      "Product": data.product || "",
      "Transit Mode": data.transitMode || "",
      "Reduced Fare": !!data.reducedFare,
      "Bluebikes Added": !!data.bluebikesAdded,
      "Source": data.source || "",
    };
    if (data.campus) fields["Campus"] = data.campus;
    if (data.parkingLocation) fields["Parking Location"] = data.parkingLocation;
    if (data.tripsPerWeek != null) fields["Trips Per Week"] = Number(data.tripsPerWeek) || 0;
    fields["Park and Ride"] = !!data.parkAndRide;
    if (data.parkAndRide && data.parkAndRideDays != null) fields["Park and Ride Days"] = Number(data.parkAndRideDays) || 0;
    if (data.winner) fields["Winner"] = data.winner;
    if (data.passMonthlyCost != null) fields["Pass Monthly Cost"] = Number(data.passMonthlyCost) || 0;
    if (data.otherMonthlyCost != null) fields["Other Monthly Cost"] = Number(data.otherMonthlyCost) || 0;
    if (data.annualSavings != null) fields["Annual Savings"] = Number(data.annualSavings) || 0;

    const base = `https://api.airtable.com/v0/${env.AIRTABLE_BASE}/${encodeURIComponent(env.AIRTABLE_TABLE)}`;
    const recordId = (data.recordId || "").toString().trim();
    const authHeaders = {
      Authorization: `Bearer ${env.AIRTABLE_TOKEN}`,
      "Content-Type": "application/json",
    };

    // A session (one org, kept live-updated as inputs change) is a single
    // record: no recordId yet means this is the session's first write, so
    // create one; otherwise update that same record in place rather than
    // filing a new row per keystroke.
    const res = recordId
      ? await fetch(`${base}/${encodeURIComponent(recordId)}`, {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ fields, typecast: true }),
        })
      : await fetch(base, {
          method: "POST",
          headers: authHeaders,
          // typecast lets Airtable coerce values into single-selects,
          // numbers, etc. without an exact type match on our side.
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
