/* ============================================================
   MGH Fare Calculator
   Rough first build for Massachusetts General Hospital (55 Fruit
   Street) staff, forked from bu-fare-calculator's own architecture
   (2026-12). Split into four sections: CONFIG, STATIONS, CALC LOGIC,
   UI/RENDER. Depends on shared/utils/format.js being loaded first.

   Fork note: this is a ROUGH v1, not feature-complete — built to have
   something real to demo, then refined. Deliberately cut from BU's
   version, pending real data or a later decision:
     - No MBTA station park-and-ride question (Subway & Bus/Commuter
       Rail/Ferry) — BU's version of this feature relies on BU's own
       confirmed 50% parking subsidy at MBTA stations, which hasn't
       been confirmed as an MGB benefit. Omitted rather than guessed.
     - No Bluebikes add-on — no confirmed MGH/MGB-discounted rate.
     - No pre-tax savings line on either card — BU's pre-tax figure
       relies on Carl Larson's explicit confirmation that BU's payroll
       deduction is pre-tax; no equivalent confirmation exists yet for
       MGB's transit subsidy OR for these external garages (which are
       commercial garages with employee rates, not an MGB payroll
       deduction the way BU's on-campus permits are).
     - Ferry limited to the Hingham/Hull route only, per MGB's own
       benefit email ("the Hingham boat pass") and the user's explicit
       "start with Hingham/Hull first" call — not all 4 MBTA ferry
       routes BU's version offers.
     - One site (55 Fruit Street), not two campuses — so "Driving"
       goes straight to "which garage," no campus split like BU's
       Charles River/Medical.
     - No enroll-CTA buttons yet (MGB's enrollment platform, Ask My
       HR, is presumably an internal portal with no public URL to
       link to) — just a plain-text reminder of the deadline instead.
   ============================================================ */

/* ------------------------------------------------------------
   1. CONFIG
   ------------------------------------------------------------ */
const MGH_CONFIG = {
  fareSource: {
    url: "https://www.mbta.com/fares",
    lastVerified: "2026-10-01",
    note:
      "Fare data reused from this project's BU fare calculator, which " +
      "confirmed Local Bus/LinkPass prices against mbta.com/fares/bus-fares " +
      "and mbta.com/fares/subway-fares, Commuter Rail and ferry prices " +
      "against mbta.com and the user's own verified dataset, and Reduced " +
      "Fare one-way prices for every CR zone (1-9 included). Reduced Fare " +
      "MONTHLY pass prices for CR zones 1-9 are still ratio-extrapolated " +
      "estimates (the one field that dataset didn't cover) — verify " +
      "against MBTA's official tariff before relying on those.",
  },

  // MGB (Mass General Brigham) covers a fixed 50% of the pass cost,
  // administered through Ask My HR — confirmed via Rebecca Serino
  // (MGH Lead Parking Services Coordinator) email, 2026-12. Subsidized
  // products per that email: SR/TAP (Reduced Fare), local bus, LinkPass,
  // inner/outer express bus, Commuter Rail zones 1-10, and the Hingham
  // boat pass — matching this tool's own passOptions below (ferry
  // limited to Hingham/Hull, see the fork note above). Enrolling in the
  // transit subsidy and taking a payroll parking deduction are mutually
  // exclusive (same email) — this tool models that the same way BU's
  // does, as a straight either/or comparison, not an explicit rule.
  subsidyPct: 50,

  enrollment: {
    platform: "Ask My HR",
    // No public URL — presumed to be an internal, authenticated HR
    // portal, unlike BU's public Edenred enrollment page. See the
    // enroll-section markup in index.html for how this renders as
    // plain text instead of a button/link.
    note: "Enroll, modify, or cancel by the 9th of the month for the following month, through Ask My HR.",
  },

  // MGH now has its own "MGH Fare Calculator" table (2026-12) — the
  // Worker routes writes there based on the `org` string in the payload
  // below (server-side, fixed lookup — see cloudflare-worker.js's own
  // security notes), so this safely shares the same Worker BU uses
  // without mixing the two tools' rows together.
  analytics: {
    endpoint: "https://airtable-calc-automation.oouadani.workers.dev/",
  },

  weeksPerMonth: 52 / 12,

  tripsStep: 1,
  tripsMax: Infinity,
  driveTripsMax: 7, // a week only has 7 days to drive to work on
  defaultTripsPerWeek: 5,

  // Fuel cost (2026-12): live weekly US average regular gasoline price
  // from the EIA (U.S. Energy Information Administration) Open Data
  // API v2 — free, government-run, no billing risk. National average
  // ("NUS"/"EPM0"/"PTE" facets — all gasoline grades, retail) for now,
  // not Massachusetts-specific; EIA's weekly survey doesn't publish a
  // confirmed Boston-area or MA-state duoarea code as of this build, so
  // this starts with the one that's solidly documented rather than
  // guessing at an unconfirmed regional code. Cached in localStorage
  // for a day so the tool isn't re-fetching on every render; falls back
  // to fallbackPricePerGallon (a plain round estimate, NOT a live
  // price) if the fetch ever fails for any reason — this must never be
  // able to break the tool. assumedMpg is a silent default (not asked
  // of the user, per the "skip MPG for the lite version" call) —
  // roughly a typical car's combined fuel economy.
  fuel: {
    eiaApiKey: "dKkcgkNhhwppRWFfbmNkjd9dnzNfNtzpGGHtzJBG",
    eiaEndpoint: "https://api.eia.gov/v2/petroleum/pri/gnd/data/",
    fallbackPricePerGallon: 3.00,
    assumedMpg: 28,
    cacheKey: "abc_mgh_fuel_price_cache_v1",
    cacheHours: 24,
  },

  // Temporary Commuter Rail promo: system-wide MBTA fact, not MGB-
  // specific — reused verbatim from BU's fork. `enabled: false`
  // archives the whole feature without deleting it; see
  // mbtaPromoIsActive() below.
  promo: {
    enabled: false,
    discountPct: 50,
    endDate: "2026-11-30",
    excludeZoneIds: ["cr-zone-1a"],
    infoUrl: "https://www.mbta.com/fares/commuter-rail-summer-promotions",
  },

  // MBTA's Express Bus fare pilot: also a system-wide MBTA fact, not
  // MGB-specific — reused verbatim from BU's fork.
  busPilot: {
    enabled: true,
    startDate: "2026-09-01",
    endDate: "2027-03-01",
    infoUrl: "https://www.mbta.com/FallFarePilots",
  },

  // Same MBTA fare data as BU's fork, minus 3 of its 4 ferry routes —
  // MGB's subsidy email names only "the Hingham boat pass," and the
  // user's own explicit call was to start with Hingham/Hull only and
  // ask MGH which other routes (if any) should be added, on Friday.
  passOptions: [
    { id: "local-bus", label: "Bus Pass", group: "subway", oneWayFare: 1.70, monthlyPrice: 55.00, reducedOneWayFare: 0.85, reducedMonthlyPrice: 30.00 },
    { id: "linkpass", label: "LinkPass (Subway + Bus)", group: "subway", oneWayFare: 2.40, monthlyPrice: 90.00, reducedOneWayFare: 1.10, reducedMonthlyPrice: 30.00 },
    { id: "cr-zone-1a", label: "Zone 1A", group: "rail", oneWayFare: 2.40, monthlyPrice: 90.00, reducedOneWayFare: 1.10, reducedMonthlyPrice: 30.00 },
    { id: "cr-zone-1", label: "Zone 1", group: "rail", oneWayFare: 6.50, monthlyPrice: 214.00, reducedOneWayFare: 3.25, reducedMonthlyPrice: 105.00 },
    { id: "cr-zone-2", label: "Zone 2", group: "rail", oneWayFare: 7.00, monthlyPrice: 232.00, reducedOneWayFare: 3.50, reducedMonthlyPrice: 114.00 },
    { id: "cr-zone-3", label: "Zone 3", group: "rail", oneWayFare: 8.00, monthlyPrice: 261.00, reducedOneWayFare: 4.00, reducedMonthlyPrice: 128.00 },
    { id: "cr-zone-4", label: "Zone 4", group: "rail", oneWayFare: 8.75, monthlyPrice: 281.00, reducedOneWayFare: 4.25, reducedMonthlyPrice: 138.00 },
    { id: "cr-zone-5", label: "Zone 5", group: "rail", oneWayFare: 9.75, monthlyPrice: 311.00, reducedOneWayFare: 4.75, reducedMonthlyPrice: 153.00 },
    { id: "cr-zone-6", label: "Zone 6", group: "rail", oneWayFare: 10.50, monthlyPrice: 340.00, reducedOneWayFare: 5.25, reducedMonthlyPrice: 167.00 },
    { id: "cr-zone-7", label: "Zone 7", group: "rail", oneWayFare: 11.00, monthlyPrice: 360.00, reducedOneWayFare: 5.50, reducedMonthlyPrice: 177.00 },
    { id: "cr-zone-8", label: "Zone 8", group: "rail", oneWayFare: 12.25, monthlyPrice: 388.00, reducedOneWayFare: 6.00, reducedMonthlyPrice: 190.00 },
    { id: "cr-zone-9", label: "Zone 9", group: "rail", oneWayFare: 12.75, monthlyPrice: 406.00, reducedOneWayFare: 6.25, reducedMonthlyPrice: 199.00 },
    { id: "cr-zone-10", label: "Zone 10", group: "rail", oneWayFare: 13.25, monthlyPrice: 426.00, reducedOneWayFare: 6.50, reducedMonthlyPrice: 209.00 },
    // All 4 MBTA ferry routes (2026-12 restore) — MGH confirmed after
    // meeting with the user that MGH's benefit covers the MBTA boat
    // pass generally, not just Hingham/Hull. Same real MBTA fare and
    // parking data BU's fork uses, reused verbatim since none of it is
    // MGB-specific. Winthrop Landing's MBTA lot is free; Hingham
    // Shipyard is $2/day (both confirmed on mbta.com/parking/stations-
    // and-rates); Inner Harbor's dense urban terminals have no MBTA lot,
    // and Lynn's real ferry-terminal rate isn't confirmed, so neither
    // gets a parkingRate.
    { id: "ferry-inner-harbor", label: "Inner Harbor Ferry", group: "ferry", oneWayFare: 2.40, monthlyPrice: 90.00, reducedOneWayFare: 1.10, reducedMonthlyPrice: 30.00 },
    { id: "ferry-winthrop-quincy", label: "Winthrop/Quincy Ferry", group: "ferry", oneWayFare: 6.50, monthlyPrice: 214.00, reducedOneWayFare: 3.25, reducedMonthlyPrice: 105.00, parkingRate: 0.00 },
    { id: "ferry-lynn", label: "Lynn Ferry", group: "ferry", oneWayFare: 7.00, monthlyPrice: 232.00, reducedOneWayFare: 3.50, reducedMonthlyPrice: 114.00 },
    { id: "ferry-hingham-hull", label: "Hingham/Hull Ferry", group: "ferry", oneWayFare: 9.75, monthlyPrice: 319.00, reducedOneWayFare: 4.85, reducedMonthlyPrice: 164.00, parkingRate: 2.00 },
  ],

  // MGH Corporate Bluebikes Membership (2026-12 update): Silver tier,
  // per Bluebikes' own Group Partner Program pricing table ($101.50/yr
  // total, split 50/50 between MGH and the employee), landing at
  // $50.75/year for the employee. Links to bluebikes.com/pricing/
  // corporate-membership for now (the general corporate membership
  // page) until MGH sends a dedicated signup link for this program.
  bluebikesAnnualPrice: 50.75,
};

/* 55 Fruit Street's own parking mix: 6 nearby commercial garages with
 * MGH-employee rates, per Rebecca Serino (MGH Lead Parking Services
 * Coordinator) email, 2026-12. Rough v1 — daily rate only, per the
 * user's own explicit call ("start with the daily rate... see what
 * lands for them" ahead of a Friday demo). Known simplifications,
 * to revisit once MGH gives feedback:
 *   - North Station Garage offers TWO programs in the source email
 *     (credit-card-on-file at $25/day, or a $30/day Early Bird rate);
 *     only the cheaper $25 option is modeled here for now.
 *   - Alcott's $29 rate is specifically their Early Bird rate (the
 *     only one the source email gave); modeled as "the daily rate"
 *     for this rough build, not necessarily their only rate.
 *   - preTax is false for all 6 — these are commercial garages with
 *     a negotiated employee rate, not MGB's own payroll-deducted
 *     permit system the way BU's on-campus FLEX permits are, so no
 *     pre-tax savings claim is made (unlike BU's Driving card, which
 *     has that confirmed). Revisit if MGB confirms otherwise. */
const MGH_PARKING_CONFIG = {
  locations: [
    { id: "museum-of-science", label: "Museum of Science Garage", dailyRate: 23.00, preTax: false },
    { id: "alcott", label: "Alcott Parking Garage", dailyRate: 29.00, preTax: false },
    { id: "north-station", label: "North Station Garage", dailyRate: 25.00, preTax: false },
    { id: "cambridgeside", label: "Cambridgeside Galleria Garage", dailyRate: 20.00, preTax: false },
    { id: "boston-common", label: "Boston Common Garage", dailyRate: 26.00, preTax: false },
    { id: "government-center", label: "Government Center Garage", dailyRate: 35.00, preTax: false },
  ],
};

/* ------------------------------------------------------------
   2. STATIONS
   Same MBTA Commuter Rail station -> zone mapping BU's fork uses —
   this is real, system-wide MBTA reference data, not BU-specific, so
   it's reused verbatim rather than re-sourced. Only the station name ->
   zone mapping is used here. "line: 'fw'" flags the Framingham/
   Worcester Line, whose riders can reach downtown Boston directly
   without a subway/bus transfer — see buCalcAll's doc comment in BU's
   fork for the full explanation; this assumes a downtown Boston (South
   Station/North Station-area) destination, which fits 55 Fruit Street
   (adjacent to MGH's main campus) reasonably well.
   ------------------------------------------------------------ */
const MBTA_CR_STATIONS = [
  { label: "Abington", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Anderson/Woburn", zoneId: "cr-zone-2", parkingRate: 4.00 },
  { label: "Andover", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "Ashland", zoneId: "cr-zone-6", parkingRate: 4.00, line: "fw" },
  { label: "Attleboro", zoneId: "cr-zone-7", parkingRate: 5.00 },
  { label: "Auburndale", zoneId: "cr-zone-2", parkingRate: 6.00, line: "fw" },
  { label: "Ayer", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Back Bay", zoneId: "cr-zone-1a", parkingRate: null, line: "fw" },
  { label: "Ballardvale", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Bellevue", zoneId: "cr-zone-1", parkingRate: 4.00 },
  { label: "Belmont", zoneId: "cr-zone-1", parkingRate: 5.00 },
  { label: "Beverly", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Beverly Farms", zoneId: "cr-zone-5", parkingRate: 0.00 },
  { label: "Blue Hill Avenue", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Boston Landing", zoneId: "cr-zone-1a", parkingRate: null, line: "fw" },
  { label: "Bradford", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "Braintree", zoneId: "cr-zone-2", parkingRate: 9.00 },
  { label: "Brandeis/Roberts", zoneId: "cr-zone-2", parkingRate: 4.00 },
  { label: "Bridgewater", zoneId: "cr-zone-6", parkingRate: 4.00 },
  { label: "Brockton", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Campello", zoneId: "cr-zone-5", parkingRate: 2.00 },
  { label: "Canton Center", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "Canton Junction", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "Chelsea", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Church Street", zoneId: "cr-zone-8", parkingRate: null },
  { label: "Cohasset", zoneId: "cr-zone-4", parkingRate: 2.00 },
  { label: "Concord", zoneId: "cr-zone-5", parkingRate: 0.00 },
  { label: "Dedham Corporate Center", zoneId: "cr-zone-2", parkingRate: 2.00 },
  { label: "East Taunton", zoneId: "cr-zone-8", parkingRate: null },
  { label: "East Weymouth", zoneId: "cr-zone-2", parkingRate: 6.00 },
  { label: "Endicott", zoneId: "cr-zone-2", parkingRate: 0.00 },
  { label: "Fairmount", zoneId: "cr-zone-1a", parkingRate: 4.00 },
  { label: "Fall River Depot", zoneId: "cr-zone-8", parkingRate: null },
  { label: "Fitchburg", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Forest Hills", zoneId: "cr-zone-1a", parkingRate: 9.00 },
  { label: "Forge Park/495", zoneId: "cr-zone-6", parkingRate: 4.00 },
  { label: "Four Corners/Geneva", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Foxboro", zoneId: "cr-zone-4", parkingRate: null },
  { label: "Framingham", zoneId: "cr-zone-5", parkingRate: 4.00, line: "fw" },
  { label: "Franklin", zoneId: "cr-zone-6", parkingRate: 6.00 },
  { label: "Freetown", zoneId: "cr-zone-8", parkingRate: null },
  { label: "Gloucester", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "Grafton", zoneId: "cr-zone-8", parkingRate: 4.00, line: "fw" },
  { label: "Greenbush", zoneId: "cr-zone-6", parkingRate: 2.00 },
  { label: "Greenwood", zoneId: "cr-zone-2", parkingRate: 2.00 },
  { label: "Halifax", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "Hamilton/Wenham", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "Hanson", zoneId: "cr-zone-6", parkingRate: 4.00 },
  { label: "Haverhill", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "Hersey", zoneId: "cr-zone-2", parkingRate: 4.00 },
  { label: "Highland", zoneId: "cr-zone-1", parkingRate: 4.00 },
  { label: "Holbrook/Randolph", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "Hyde Park", zoneId: "cr-zone-1", parkingRate: 4.00 },
  { label: "Ipswich", zoneId: "cr-zone-6", parkingRate: 0.00 },
  { label: "Islington", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "JFK/UMass", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Kendal Green", zoneId: "cr-zone-3", parkingRate: 0.00 },
  { label: "Kingston", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Lansdowne", zoneId: "cr-zone-1a", parkingRate: null, line: "fw" },
  { label: "Lawrence", zoneId: "cr-zone-6", parkingRate: 4.00 },
  { label: "Lincoln", zoneId: "cr-zone-4", parkingRate: 5.00 },
  { label: "Littleton/Route 495", zoneId: "cr-zone-7", parkingRate: 6.00 },
  { label: "Lowell", zoneId: "cr-zone-6", parkingRate: 8.00 },
  { label: "Lynn", zoneId: "cr-zone-2", parkingRate: 2.00 },
  { label: "Malden Center", zoneId: "cr-zone-1a", parkingRate: 7.50 },
  { label: "Manchester", zoneId: "cr-zone-6", parkingRate: 0.00 },
  { label: "Mansfield", zoneId: "cr-zone-6", parkingRate: 3.00 },
  { label: "Melrose Highlands", zoneId: "cr-zone-1", parkingRate: 5.00 },
  { label: "Melrose/Cedar Park", zoneId: "cr-zone-1", parkingRate: 5.00 },
  { label: "Middleborough", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Montello", zoneId: "cr-zone-4", parkingRate: 2.00 },
  { label: "Montserrat", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Morton Street", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Nantasket Junction", zoneId: "cr-zone-4", parkingRate: 2.00 },
  { label: "Natick Center", zoneId: "cr-zone-4", parkingRate: 0.00, line: "fw" },
  { label: "Needham Center", zoneId: "cr-zone-2", parkingRate: 0.00 },
  { label: "Needham Heights", zoneId: "cr-zone-2", parkingRate: 4.00 },
  { label: "Needham Junction", zoneId: "cr-zone-2", parkingRate: 6.00 },
  { label: "New Bedford", zoneId: "cr-zone-8", parkingRate: null },
  { label: "Newburyport", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Newmarket", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Newtonville", zoneId: "cr-zone-1", parkingRate: null, line: "fw" },
  { label: "Norfolk", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "North Beverly", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "North Billerica", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "North Leominster", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "North Scituate", zoneId: "cr-zone-5", parkingRate: 4.00 },
  { label: "North Station", zoneId: "cr-zone-1a", parkingRate: 30.00 },
  { label: "North Wilmington", zoneId: "cr-zone-3", parkingRate: 0.00 },
  { label: "Norwood Central", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "Norwood Depot", zoneId: "cr-zone-3", parkingRate: 2.00 },
  { label: "Oak Grove", zoneId: "cr-zone-1a", parkingRate: 8.00 },
  { label: "Pawtucket/Central Falls", zoneId: "cr-zone-8", parkingRate: 0.00 },
  { label: "Porter", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Providence", zoneId: "cr-zone-8", parkingRate: 0.00 },
  { label: "Quincy Center", zoneId: "cr-zone-1", parkingRate: null },
  { label: "Reading", zoneId: "cr-zone-2", parkingRate: 6.00 },
  { label: "Readville", zoneId: "cr-zone-2", parkingRate: 2.00 },
  { label: "River Works", zoneId: "cr-zone-2", parkingRate: null },
  { label: "Rockport", zoneId: "cr-zone-8", parkingRate: 0.00 },
  { label: "Roslindale Village", zoneId: "cr-zone-1", parkingRate: 4.00 },
  { label: "Route 128", zoneId: "cr-zone-2", parkingRate: 7.00 },
  { label: "Rowley", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "Ruggles", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "Salem", zoneId: "cr-zone-3", parkingRate: 5.00 },
  { label: "Sharon", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Shirley", zoneId: "cr-zone-8", parkingRate: 0.00 },
  { label: "South Acton", zoneId: "cr-zone-6", parkingRate: 5.00 },
  { label: "South Attleboro", zoneId: "cr-zone-7", parkingRate: 6.00 },
  { label: "South Station", zoneId: "cr-zone-1a", parkingRate: 30.00, line: "fw" },
  { label: "South Weymouth", zoneId: "cr-zone-3", parkingRate: 2.00 },
  { label: "Southborough", zoneId: "cr-zone-6", parkingRate: 6.00, line: "fw" },
  { label: "Stoughton", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Swampscott", zoneId: "cr-zone-3", parkingRate: 6.00 },
  { label: "Talbot Avenue", zoneId: "cr-zone-1a", parkingRate: null },
  { label: "TF Green Airport", zoneId: "cr-zone-9", parkingRate: 5.00 },
  { label: "Uphams Corner", zoneId: "cr-zone-1a", parkingRate: 0.00 },
  { label: "Wachusett", zoneId: "cr-zone-8", parkingRate: 4.00 },
  { label: "Wakefield", zoneId: "cr-zone-2", parkingRate: 6.00 },
  { label: "Walpole", zoneId: "cr-zone-4", parkingRate: 4.00 },
  { label: "Waltham", zoneId: "cr-zone-2", parkingRate: 6.00 },
  { label: "Waverley", zoneId: "cr-zone-1", parkingRate: null },
  { label: "Wedgemere", zoneId: "cr-zone-1", parkingRate: 5.00 },
  { label: "Wellesley Farms", zoneId: "cr-zone-3", parkingRate: 6.00, line: "fw" },
  { label: "Wellesley Hills", zoneId: "cr-zone-3", parkingRate: 6.00, line: "fw" },
  { label: "Wellesley Square", zoneId: "cr-zone-3", parkingRate: 6.00, line: "fw" },
  { label: "West Concord", zoneId: "cr-zone-5", parkingRate: 5.00 },
  { label: "West Gloucester", zoneId: "cr-zone-7", parkingRate: 2.00 },
  { label: "West Hingham", zoneId: "cr-zone-3", parkingRate: 4.00 },
  { label: "West Medford", zoneId: "cr-zone-1a", parkingRate: 5.00 },
  { label: "West Natick", zoneId: "cr-zone-4", parkingRate: 6.00, line: "fw" },
  { label: "West Newton", zoneId: "cr-zone-2", parkingRate: 4.00, line: "fw" },
  { label: "West Roxbury", zoneId: "cr-zone-1", parkingRate: 6.00 },
  { label: "Westborough", zoneId: "cr-zone-7", parkingRate: 6.00, line: "fw" },
  { label: "Weymouth Landing/East Braintree", zoneId: "cr-zone-2", parkingRate: 4.00 },
  { label: "Whitman", zoneId: "cr-zone-5", parkingRate: 6.00 },
  { label: "Wickford Junction", zoneId: "cr-zone-10", parkingRate: 0.00 },
  { label: "Wilmington", zoneId: "cr-zone-3", parkingRate: 6.00 },
  { label: "Winchester Center", zoneId: "cr-zone-1", parkingRate: null },
  { label: "Windsor Gardens", zoneId: "cr-zone-4", parkingRate: null },
  { label: "Worcester", zoneId: "cr-zone-8", parkingRate: 15.00, line: "fw" },
  { label: "Wyoming Hill", zoneId: "cr-zone-1", parkingRate: 5.00 },
];

/* Rapid transit (subway/bus) park-and-ride stations — real, system-wide
 * MBTA reference data, reused verbatim from BU's fork (same source:
 * mbta.com/parking/stations-and-rates, 2026-10). Limited to stations
 * with a real flat daily rate, same scope BU's fork uses. No MGB-
 * specific parking subsidy is claimed here (unlike BU's confirmed 50%
 * parking subsidy) — this is just the real MBTA rate, added as a plain
 * cost, per the user's 2026-12 call ("it is fair and realistic to
 * incorporate that," even though it raises transit's total cost). */
const MBTA_RAPID_STATIONS = [
  { label: "Alewife", parkingRate: 9.00 },
  { label: "Beachmont", parkingRate: 5.00 },
  { label: "Braintree", parkingRate: 9.00 },
  { label: "Chestnut Hill", parkingRate: 9.00 },
  { label: "Eliot", parkingRate: 9.00 },
  { label: "Forest Hills", parkingRate: 9.00 },
  { label: "Malden Center", parkingRate: 7.50 },
  { label: "Mattapan", parkingRate: 2.00 },
  { label: "North Quincy", parkingRate: 5.00 },
  { label: "Oak Grove", parkingRate: 9.00 },
  { label: "Orient Heights", parkingRate: 5.00 },
  { label: "Quincy Adams", parkingRate: 9.00 },
  { label: "Riverside", parkingRate: 6.00 },
  { label: "Savin Hill", parkingRate: 7.50 },
  { label: "Suffolk Downs", parkingRate: 2.50 },
  { label: "Sullivan Square", parkingRate: 9.00 },
  { label: "Waban", parkingRate: 9.00 },
  { label: "Wellington", parkingRate: 5.00 },
  { label: "Wollaston", parkingRate: 6.00 },
  { label: "Wonderland", parkingRate: 7.00 },
  { label: "Woodland", parkingRate: 6.00 },
];

function mghGetRapidStation(label) {
  return MBTA_RAPID_STATIONS.find((s) => s.label === label);
}

/* ------------------------------------------------------------
   3. CALC LOGIC
   Pure functions: config + inputs in, numbers out. No DOM access.
   mbta*-prefixed functions model system-wide MBTA facts (reused
   verbatim from BU's fork, same naming convention); mgh*-prefixed
   ones are MGH/MGB-specific, parallel to BU's own bu*-prefixed ones.
   ------------------------------------------------------------ */

function mghGetPassOption(passId) {
  return MGH_CONFIG.passOptions.find((p) => p.id === passId);
}

function mghGetStation(label) {
  return MBTA_CR_STATIONS.find((s) => s.label === label);
}

function mghResolvePassPrice(pass, reducedFare) {
  if (!pass) return { oneWayFare: 0, monthlyPrice: 0 };
  if (!reducedFare) return { oneWayFare: pass.oneWayFare, monthlyPrice: pass.monthlyPrice };
  return { oneWayFare: pass.reducedOneWayFare, monthlyPrice: pass.reducedMonthlyPrice };
}

function mghCalcPayPerRideTotal(oneWayFare, oneWayTripsPerWeek, weeksPerMonth) {
  return oneWayFare * oneWayTripsPerWeek * weeksPerMonth;
}

function mghCalcBreakdown(total, subsidyPct) {
  const subsidyAmt = total * (subsidyPct / 100);
  const finalCost = total - subsidyAmt;
  return { total, subsidyAmt, finalCost };
}

function mbtaPromoIsActive(config, today) {
  if (!config.promo.enabled) return false;
  const end = new Date(config.promo.endDate + "T23:59:59");
  return (today || new Date()).getTime() <= end.getTime();
}

function mbtaBusPilotIsActive(config, today) {
  if (!config.busPilot.enabled) return false;
  const end = new Date(config.busPilot.endDate + "T23:59:59");
  return (today || new Date()).getTime() <= end.getTime();
}

function mbtaBusPilotDaysLeft(config, today) {
  const now = today || new Date();
  const end = new Date(config.busPilot.endDate + "T23:59:59");
  return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86400000));
}

/** Days left until the next Ask My HR order deadline (the 9th of this
 * month, or next month's if today is already past the 9th) — mirrors
 * BU's buEdenredDeadlineDaysLeft(), just targeting the 9th instead of
 * the 10th. */
function mghEnrollDeadlineDaysLeft(today) {
  const now = today || new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  let target = new Date(year, month, 9, 23, 59, 59);
  if (now.getTime() > target.getTime()) {
    target = new Date(year, month + 1, 9, 23, 59, 59);
  }
  const ms = target.getTime() - now.getTime();
  return Math.max(0, Math.ceil(ms / 86400000));
}

function mbtaPromoApplies(config, passId, today) {
  const pass = mghGetPassOption(passId);
  if (!pass || pass.group !== "rail") return false;
  if (config.promo.excludeZoneIds.includes(passId)) return false;
  return mbtaPromoIsActive(config, today);
}

/** Bundles every derived number the Pay-Per-Ride vs Monthly Pass
 * comparison needs — mirrors BU's buCalcAll() exactly, minus the
 * station-parking-subsidy pieces (not modeled here, see fork note).
 * tripsPerWeek here is ONE-WAY units (callers with a round-trips/week
 * input must double it first — see renderResults()). MGB's 50%
 * subsidy applies only to Monthly Pass, same as BU's, since the source
 * email describes this as a pass subsidy, not a per-ride one. */
function mghCalcAll(passId, tripsPerWeek, reducedFare, includeSubwayLeg) {
  const pass = mghGetPassOption(passId);
  if (!pass) {
    const zeroBreakdown = mghCalcBreakdown(0, MGH_CONFIG.subsidyPct);
    return {
      pass: null, passBreakdown: zeroBreakdown, rideFinalCost: 0, winner: "pass", passEffectiveCost: 0,
      annualSavings: 0, promoApplies: false, promoOriginalPrice: 0,
      passRegularTotal: 0, rideRegularTotal: 0, reducedFareDiscount: 0, rideReducedFareDiscount: 0,
    };
  }
  const regular = mghResolvePassPrice(pass, false);
  const resolved = reducedFare ? mghResolvePassPrice(pass, true) : regular;

  const linkpass = includeSubwayLeg ? mghGetPassOption("linkpass") : null;
  const subwayLegRegular = linkpass ? linkpass.oneWayFare : 0;
  const subwayLegResolved = linkpass ? (reducedFare ? linkpass.reducedOneWayFare : linkpass.oneWayFare) : 0;

  const rideRegularTotal = mghCalcPayPerRideTotal(regular.oneWayFare + subwayLegRegular, tripsPerWeek, MGH_CONFIG.weeksPerMonth);
  const rideReducedTotal = mghCalcPayPerRideTotal(resolved.oneWayFare + subwayLegResolved, tripsPerWeek, MGH_CONFIG.weeksPerMonth);
  const rideFinalCost = rideReducedTotal;

  const promoApplies = mbtaPromoApplies(MGH_CONFIG, passId);
  const passPrice = promoApplies
    ? resolved.monthlyPrice * (1 - MGH_CONFIG.promo.discountPct / 100)
    : resolved.monthlyPrice;

  const passBreakdown = mghCalcBreakdown(passPrice, MGH_CONFIG.subsidyPct);
  const passEffectiveCost = passBreakdown.finalCost;

  const winner = passEffectiveCost <= rideFinalCost ? "pass" : "ride";
  const monthlyDiff = Math.abs(passEffectiveCost - rideFinalCost);

  return {
    pass, passBreakdown, rideFinalCost, winner, passEffectiveCost,
    annualSavings: monthlyDiff * 12, promoApplies, promoOriginalPrice: resolved.monthlyPrice,
    passRegularTotal: regular.monthlyPrice,
    rideRegularTotal,
    reducedFareDiscount: regular.monthlyPrice - resolved.monthlyPrice,
    rideReducedFareDiscount: rideRegularTotal - rideReducedTotal,
  };
}

/** Driving-to-55-Fruit-Street monthly estimate: daily rate x days/week
 * driven x weeks/month. Simpler than BU's buCalcParking() since every
 * MGH garage modeled so far is a flat daily rate (no monthly-permit
 * branch yet) — kept as its own function rather than inlined so a
 * future monthly option is a small addition, not a rearchitecture. */
function mghCalcParking(selection, daysPerWeek) {
  if (!selection) return null;
  return { label: selection.label, monthlyCost: selection.dailyRate * daysPerWeek * MGH_CONFIG.weeksPerMonth, preTax: selection.preTax, rate: selection.dailyRate, daysPerWeek };
}

/** MBTA station park-and-ride cost, for someone who drives and parks at
 * a T/CR/ferry station instead of walking/biking/getting dropped off —
 * an ADD-ON to the pass/ride total, not a discount on it. Unlike BU's
 * buCalcStationParkingSubsidy(), this does NOT apply any subsidy — MGB
 * hasn't confirmed a parking subsidy the way BU's 50% one is confirmed,
 * so this is just the plain, real MBTA rate (2026-12, restored after
 * being cut from the first rough pass — "it is fair and realistic to
 * incorporate that" even though it raises transit's total cost).
 * Takes a rate directly so the same function serves MBTA_RAPID_STATIONS,
 * MBTA_CR_STATIONS, and the ferry route's own parkingRate alike. */
function mghCalcStationParking(parkingRate, daysPerWeek) {
  if (parkingRate == null || !daysPerWeek) return null;
  return { rate: parkingRate, daysPerWeek, monthlyCost: parkingRate * daysPerWeek * MGH_CONFIG.weeksPerMonth };
}

/* ------------------------------------------------------------
   4. UI / RENDER
   ------------------------------------------------------------ */

function mghInitCalculator(rootEl) {
  let topMode = "pay-per-ride"; // "pay-per-ride" | "driving" — Step 1
  let mode = "subway"; // "subway" | "rail" | "ferry" — Step 2
  let passTier = "linkpass"; // "local-bus" | "linkpass" — Subway & Bus sub-choice
  let ferryRouteId = "ferry-winthrop-quincy"; // Ferry sub-choice (2026-12 restore, all 4 routes)
  let reducedFare = false;
  let tripsPerWeek = MGH_CONFIG.defaultTripsPerWeek; // round-trips/week (pay-per-ride) or days/week (driving)
  let garageId = "museum-of-science"; // Driving only — which of the 6 garages
  // Distance (2026-12): captured on its own standalone step, Driving
  // only. Feeds the Driving card's fuel-cost line (see renderResults())
  // together with a silent default MPG and a live/cached/fallback gas
  // price — see MGH_CONFIG.fuel's own doc comment. Default is a
  // plausible one-way Boston-area commute, not a confirmed MGH-
  // specific number.
  let commuteMiles = 10;
  let subwayTierConfirmed = false;
  let ferryRouteConfirmed = false;
  let topModeConfirmed = false;
  let modeConfirmed = false;
  // Park-and-ride (2026-12, restored after being cut from the first
  // rough pass — "it is fair and realistic to incorporate that," even
  // though it raises transit's total cost). No subsidy applied, unlike
  // BU's confirmed 50% parking subsidy — see mghCalcStationParking()'s
  // doc comment.
  let stationParking = false; // Commuter Rail only
  let stationParkingDays = 3;
  let rapidStationParking = false; // Subway & Bus only
  let rapidStationParkingDays = 3;
  let ferryParking = false; // Ferry only
  let ferryParkingDays = 3;
  let bluebikesAdded = false; // optional add-on, independent of transit choice
  // Latest computed outputs (2026-12), set at the end of renderResults()'s
  // winner/savings block — analyticsPayload() reads these rather than
  // recomputing anything, so the two can never drift out of sync.
  let lastWinner = null; // "pass" | "ride" | "drive"
  let lastPassCost = null;
  let lastOtherCost = null;
  let lastFuelCost = null; // Driving only
  let lastAnnualSavings = null;

  const WIZARD_STEPS = ["topmode", "distance", "driving", "mode", "parkride", "reduced", "results"];
  let currentStepIndex = 0;

  function setStepVisible(el, visible, display) {
    if (!el) return;
    const wasVisible = el.dataset.abcRevealed === "1";
    el.style.display = visible ? (display || "") : "none";
    if (visible && !wasVisible) {
      el.classList.remove("abc-farecalc-reveal");
      void el.offsetWidth;
      el.classList.add("abc-farecalc-reveal");
    }
    el.dataset.abcRevealed = visible ? "1" : "0";
  }

  const topModeButtons = rootEl.querySelectorAll("[data-abc-top-mode-select]");
  const topModeField = rootEl.querySelector("[data-abc-top-mode-field]");
  const modeButtons = rootEl.querySelectorAll("[data-abc-mode-select]");
  const modeField = rootEl.querySelector("[data-abc-mode-field]");
  const resetBtn = rootEl.querySelector("[data-abc-reset-btn]");
  const backBtn = rootEl.querySelector("[data-abc-back-btn]");
  const continueBtn = rootEl.querySelector("[data-abc-continue-btn]");
  const printBtn = rootEl.querySelector("[data-abc-print-btn]");
  const assumptionsDetails = rootEl.querySelector("[data-abc-assumptions-details]");
  const bluebikesCta = rootEl.querySelector("[data-abc-bluebikes-cta]");
  const printSummaryList = rootEl.querySelector("[data-abc-print-summary-list]");
  const cardsEl = rootEl.querySelector(".abc-farecalc-cards");
  const railZoneField = rootEl.querySelector("[data-abc-rail-zone-field]");
  const subwayTierField = rootEl.querySelector("[data-abc-subway-tier-field]");
  const ferryRouteField = rootEl.querySelector("[data-abc-ferry-route-field]");
  const driveFields = rootEl.querySelector("[data-abc-drive-fields]");
  const distanceField = rootEl.querySelector("[data-abc-distance-field]");
  const tripsField = rootEl.querySelector("[data-abc-trips-field]");
  const reducedFareField = rootEl.querySelector("[data-abc-reduced-fare-field]");
  const breadcrumbChips = rootEl.querySelector("[data-abc-breadcrumb-chips]");
  const breadcrumbTrack = rootEl.querySelector("[data-abc-breadcrumb-track]");
  const breadcrumbBus = rootEl.querySelector("[data-abc-breadcrumb-bus]");

  // Edge fade only appears on whichever side actually has more chips
  // scrolled out of view, not as a static always-on gradient (2026-12
  // fix — a static fade looked wrong at page load, before there was
  // anything to scroll to). Also runs on manual swipe/scroll, not just
  // the auto-scroll in renderBreadcrumb(), so dragging the strip by
  // hand keeps the fade in sync too.
  function updateBreadcrumbEdgeFade() {
    if (!breadcrumbTrack) return;
    const canLeft = breadcrumbTrack.scrollLeft > 1;
    const canRight = breadcrumbTrack.scrollLeft + breadcrumbTrack.clientWidth < breadcrumbTrack.scrollWidth - 1;
    let mask = "none";
    if (canLeft && canRight) mask = "linear-gradient(to right, transparent 0, black 24px, black calc(100% - 24px), transparent 100%)";
    else if (canLeft) mask = "linear-gradient(to right, transparent 0, black 24px, black 100%)";
    else if (canRight) mask = "linear-gradient(to right, black 0, black calc(100% - 24px), transparent 100%)";
    breadcrumbTrack.style.maskImage = mask;
    breadcrumbTrack.style.webkitMaskImage = mask;
  }
  if (breadcrumbTrack) breadcrumbTrack.addEventListener("scroll", updateBreadcrumbEdgeFade);
  const estimateHighlight = rootEl.querySelector("[data-abc-estimate-highlight]");
  const estimateSide1 = rootEl.querySelector("[data-abc-estimate-side-1]");
  const estimateSide2 = rootEl.querySelector("[data-abc-estimate-side-2]");
  const estimateLabel1 = rootEl.querySelector("[data-abc-estimate-label-1]");
  const estimateAmt1 = rootEl.querySelector("[data-abc-estimate-amt-1]");
  const estimateLabel2 = rootEl.querySelector("[data-abc-estimate-label-2]");
  const estimateAmt2 = rootEl.querySelector("[data-abc-estimate-amt-2]");

  const promoActive = mbtaPromoIsActive(MGH_CONFIG);
  const promoBadge = rootEl.querySelector("[data-abc-promo-badge]");
  if (promoBadge) promoBadge.style.display = promoActive ? "" : "none";

  const bluebikesPriceEl = rootEl.querySelector("[data-abc-bluebikes-price]");
  if (bluebikesPriceEl) bluebikesPriceEl.textContent = abcFormatCurrencyWhole(MGH_CONFIG.bluebikesAnnualPrice / 12);

  function updatePromoUI() {
    const callout = rootEl.querySelector("[data-abc-promo-callout]");
    if (!callout) return;
    const onModeStep = WIZARD_STEPS[currentStepIndex] === "mode";
    const applies = onModeStep && promoActive && mode === "rail" && !MGH_CONFIG.promo.excludeZoneIds.includes(currentPassId());
    setStepVisible(callout, applies, "block");
    if (applies) {
      const days = mghEnrollDeadlineDaysLeft();
      rootEl.querySelector("[data-abc-promo-days]").textContent = `${days} day${days === 1 ? "" : "s"} left to order`;
    }
  }

  const busPilotToggle = rootEl.querySelector("[data-abc-bus-pilot-toggle]");
  const busPilotPanel = rootEl.querySelector("[data-abc-bus-pilot-callout]");
  const busPilotClose = rootEl.querySelector("[data-abc-bus-pilot-close]");
  let busPilotOpen = false;

  function updateBusPilotUI() {
    if (!busPilotToggle || !busPilotPanel) return;
    const applies = mbtaBusPilotIsActive(MGH_CONFIG);
    busPilotToggle.style.display = applies ? "flex" : "none";
    if (!applies) busPilotOpen = false;
    busPilotPanel.style.display = applies && busPilotOpen ? "block" : "none";
    busPilotToggle.setAttribute("aria-expanded", busPilotOpen ? "true" : "false");
    if (applies) {
      const days = mbtaBusPilotDaysLeft(MGH_CONFIG);
      rootEl.querySelector("[data-abc-bus-pilot-days]").textContent = `${days} day${days === 1 ? "" : "s"} left`;
    }
  }

  if (busPilotToggle) {
    busPilotToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      busPilotOpen = !busPilotOpen;
      updateBusPilotUI();
    });
  }
  if (busPilotClose) {
    busPilotClose.addEventListener("click", () => {
      busPilotOpen = false;
      updateBusPilotUI();
    });
  }
  document.addEventListener("click", (e) => {
    if (!busPilotOpen || !busPilotPanel) return;
    if (busPilotPanel.contains(e.target) || e.target === busPilotToggle || (busPilotToggle && busPilotToggle.contains(e.target))) return;
    busPilotOpen = false;
    updateBusPilotUI();
  });

  rootEl.querySelectorAll("[data-abc-hint]").forEach((wrap) => {
    const toggle = wrap.querySelector("[data-abc-hint-toggle]");
    const popover = wrap.querySelector("[data-abc-hint-popover]");
    const close = wrap.querySelector("[data-abc-hint-close]");
    if (!toggle || !popover) return;
    let open = false;
    function renderHint() {
      popover.style.display = open ? "block" : "none";
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    }
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      open = !open;
      renderHint();
    });
    if (close) close.addEventListener("click", () => { open = false; renderHint(); });
    document.addEventListener("click", (e) => {
      if (!open) return;
      if (wrap.contains(e.target)) return;
      open = false;
      renderHint();
    });
  });

  rootEl.addEventListener("click", (e) => {
    const grid = e.target.closest(".abc-choice-grid");
    if (grid) grid.dataset.abcTouched = "1";
  }, true);

  function gridTouchedFor(buttonSelector) {
    const btn = rootEl.querySelector(buttonSelector);
    const grid = btn ? btn.closest(".abc-choice-grid") : null;
    return !!(grid && grid.dataset.abcTouched === "1");
  }

  const stationInput = rootEl.querySelector("[data-abc-station-input]");
  const stationListbox = rootEl.querySelector("[data-abc-station-listbox]");

  function initStationCombobox(input, listbox, onChange, stationList) {
    if (!input || !listbox) return;
    const stations = stationList || MBTA_CR_STATIONS;
    let options = [];
    let activeIndex = -1;

    function renderOptions(matches) {
      listbox.innerHTML = "";
      options = matches;
      if (matches.length === 0) {
        const li = document.createElement("li");
        li.className = "abc-farecalc-combobox-empty";
        li.textContent = "No matching stations";
        listbox.appendChild(li);
        return;
      }
      matches.forEach((label, i) => {
        const li = document.createElement("li");
        li.className = "abc-farecalc-combobox-option";
        li.id = `${listbox.id}-opt-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", i === activeIndex ? "true" : "false");
        li.textContent = label;
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
          selectValue(label);
        });
        listbox.appendChild(li);
      });
    }

    function openWithQuery(query) {
      const q = query.trim().toLowerCase();
      const matches = q === "" ? [] : stations.map((s) => s.label).filter((label) => label.toLowerCase().includes(q));
      activeIndex = -1;
      renderOptions(matches);
      const shouldOpen = q !== "";
      listbox.hidden = !shouldOpen;
      input.setAttribute("aria-expanded", shouldOpen ? "true" : "false");
    }

    function close() {
      listbox.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      activeIndex = -1;
    }

    function selectValue(label) {
      input.value = label;
      close();
      onChange(label);
      input.blur();
    }

    function moveActive(delta) {
      if (options.length === 0) return;
      activeIndex = (activeIndex + delta + options.length) % options.length;
      Array.from(listbox.children).forEach((li, i) => li.setAttribute("aria-selected", i === activeIndex ? "true" : "false"));
      const activeEl = listbox.children[activeIndex];
      if (activeEl) {
        input.setAttribute("aria-activedescendant", activeEl.id);
        activeEl.scrollIntoView({ block: "nearest" });
      }
    }

    input.addEventListener("input", () => {
      openWithQuery(input.value);
      onChange(input.value.trim());
    });
    input.addEventListener("focus", () => openWithQuery(input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (listbox.hidden) openWithQuery(input.value);
        moveActive(1);
      } else if (e.key === "ArrowUp") {
        if (!listbox.hidden) { e.preventDefault(); moveActive(-1); }
      } else if (e.key === "Enter") {
        if (!listbox.hidden && activeIndex >= 0 && options[activeIndex]) {
          e.preventDefault();
          selectValue(options[activeIndex]);
        }
      } else if (e.key === "Escape") {
        close();
      }
    });
    input.addEventListener("blur", close);
  }

  initStationCombobox(stationInput, stationListbox, () => { renderWizardStep(); render(); });

  function currentStationLabel() {
    return stationInput ? stationInput.value.trim() : "";
  }

  /** Whether mode's own sub-choice is resolved. */
  function modeSubChoiceConfirmed() {
    if (mode === "subway") return subwayTierConfirmed;
    if (mode === "rail") return !!mghGetStation(currentStationLabel());
    if (mode === "ferry") return ferryRouteConfirmed;
    return false;
  }

  function employeeRailPassId() {
    const station = mghGetStation(currentStationLabel());
    return station ? station.zoneId : "";
  }

  function currentPassId() {
    if (mode === "subway") return passTier;
    if (mode === "ferry") return ferryRouteId;
    return employeeRailPassId();
  }

  // ---- Park-and-ride (2026-12 restore): "will you drive and park at a
  // station?" for Subway & Bus (any MBTA_RAPID_STATIONS entry), Commuter
  // Rail (the already-picked station, if it has a confirmed MBTA lot),
  // and Ferry (Hingham/Hull's own confirmed $2/day rate). All three
  // mirror BU's fork exactly, minus the 50% subsidy line — see
  // mghCalcStationParking()'s doc comment for why. ----
  const stationParkingField = rootEl.querySelector("[data-abc-station-parking-field]");
  const stationParkingButtons = rootEl.querySelectorAll("[data-abc-station-parking-select]");
  const stationParkingDaysField = rootEl.querySelector("[data-abc-station-parking-days-field]");

  function updateStationParkingFieldVisibility() {
    if (!stationParkingField) return;
    const station = mode === "rail" ? mghGetStation(currentStationLabel()) : null;
    const hasParking = !!(station && station.parkingRate != null);
    const onStep = WIZARD_STEPS[currentStepIndex] === "parkride" && mode === "rail";
    setStepVisible(stationParkingField, onStep && hasParking, "block");
    if (!hasParking && stationParking) {
      stationParking = false;
      stationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcStationParkingSelect === "no"));
    }
    setStepVisible(stationParkingDaysField, onStep && hasParking && stationParking, "block");
  }

  stationParkingButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      stationParking = btn.dataset.abcStationParkingSelect === "yes";
      stationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      updateStationParkingFieldVisibility();
      if (stationParkingDaysStepper) stationParkingDaysStepper.repaint();
      render();
    });
  });

  const rapidStationParkingField = rootEl.querySelector("[data-abc-rapid-station-parking-field]");
  const rapidStationParkingButtons = rootEl.querySelectorAll("[data-abc-rapid-station-parking-select]");
  const rapidStationField = rootEl.querySelector("[data-abc-rapid-station-field]");
  const rapidStationInput = rootEl.querySelector("[data-abc-rapid-station-input]");
  const rapidStationListbox = rootEl.querySelector("[data-abc-rapid-station-listbox]");
  const rapidStationParkingDaysField = rootEl.querySelector("[data-abc-rapid-station-parking-days-field]");
  initStationCombobox(rapidStationInput, rapidStationListbox, render, MBTA_RAPID_STATIONS);

  function currentRapidStationLabel() {
    return rapidStationInput ? rapidStationInput.value.trim() : "";
  }

  function updateRapidStationParkingFieldVisibility() {
    if (!rapidStationParkingField) return;
    const show = mode === "subway";
    const onStep = WIZARD_STEPS[currentStepIndex] === "parkride" && show;
    setStepVisible(rapidStationParkingField, onStep, "block");
    if (!show && rapidStationParking) {
      rapidStationParking = false;
      rapidStationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcRapidStationParkingSelect === "no"));
    }
    setStepVisible(rapidStationField, onStep && rapidStationParking, "block");
    setStepVisible(rapidStationParkingDaysField, onStep && rapidStationParking, "block");
  }

  rapidStationParkingButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      rapidStationParking = btn.dataset.abcRapidStationParkingSelect === "yes";
      rapidStationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      updateRapidStationParkingFieldVisibility();
      if (rapidStationParkingDaysStepper) rapidStationParkingDaysStepper.repaint();
      render();
    });
  });

  const ferryParkingField = rootEl.querySelector("[data-abc-ferry-parking-field]");
  const ferryParkingButtons = rootEl.querySelectorAll("[data-abc-ferry-parking-select]");
  const ferryParkingDaysField = rootEl.querySelector("[data-abc-ferry-parking-days-field]");

  function updateFerryParkingFieldVisibility() {
    if (!ferryParkingField) return;
    const route = mghGetPassOption(ferryRouteId);
    const hasParking = mode === "ferry" && !!(route && route.parkingRate != null);
    const onStep = WIZARD_STEPS[currentStepIndex] === "parkride" && hasParking;
    setStepVisible(ferryParkingField, onStep, "block");
    if (!hasParking && ferryParking) {
      ferryParking = false;
      ferryParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcFerryParkingSelect === "no"));
    }
    setStepVisible(ferryParkingDaysField, onStep && ferryParking, "block");
  }

  ferryParkingButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      ferryParking = btn.dataset.abcFerryParkingSelect === "yes";
      ferryParkingButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      updateFerryParkingFieldVisibility();
      if (ferryParkingDaysStepper) ferryParkingDaysStepper.repaint();
      render();
    });
  });

  const stationParkingDaysStepper = initStepper(
    "data-abc-station-parking-days-stepper", 1, () => stationParkingDays, (v) => { stationParkingDays = v; }, 1,
    parkRideDaysCap
  );
  const rapidStationParkingDaysStepper = initStepper(
    "data-abc-rapid-station-parking-days-stepper", 1, () => rapidStationParkingDays, (v) => { rapidStationParkingDays = v; }, 1,
    parkRideDaysCap
  );
  const ferryParkingDaysStepper = initStepper(
    "data-abc-ferry-parking-days-stepper", 1, () => ferryParkingDays, (v) => { ferryParkingDays = v; }, 1,
    parkRideDaysCap
  );

  /** Max days/week you could plausibly need to drive-and-park at a
   * station — mirrors BU's parkRideDaysCap() exactly: Driving's own
   * trips field is already a direct day count; Pay-Per-Ride's is
   * round-trips/week, assumed to cover up to 2 round-trips per
   * park-and-ride day. */
  function parkRideDaysCap() {
    return topMode === "driving" ? Math.min(7, tripsPerWeek) : Math.min(7, Math.ceil(tripsPerWeek / 2));
  }

  function clampParkingDaysToTrips() {
    const cap = parkRideDaysCap();
    if (stationParkingDays > cap) stationParkingDays = Math.max(1, cap);
    if (rapidStationParkingDays > cap) rapidStationParkingDays = Math.max(1, cap);
    if (ferryParkingDays > cap) ferryParkingDays = Math.max(1, cap);
    if (stationParkingDaysStepper) stationParkingDaysStepper.repaint();
    if (rapidStationParkingDaysStepper) rapidStationParkingDaysStepper.repaint();
    if (ferryParkingDaysStepper) ferryParkingDaysStepper.repaint();
  }

  const tierButtons = rootEl.querySelectorAll("[data-abc-pass-tier-select]");
  tierButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      passTier = btn.dataset.abcPassTierSelect;
      subwayTierConfirmed = true;
      tierButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      renderWizardStep();
      render();
    });
  });

  const ferryRouteButtons = rootEl.querySelectorAll("[data-abc-ferry-route-select]");
  ferryRouteButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      ferryRouteId = btn.dataset.abcFerryRouteSelect;
      ferryRouteConfirmed = true;
      ferryRouteButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      renderWizardStep();
      render();
    });
  });

  const reducedFareCheckbox = rootEl.querySelector("[data-abc-reduced-fare-select]");
  if (reducedFareCheckbox) {
    reducedFareCheckbox.addEventListener("change", () => {
      reducedFare = reducedFareCheckbox.checked;
      render();
    });
  }

  const bluebikesCheckbox = rootEl.querySelector("[data-abc-bluebikes-select]");
  if (bluebikesCheckbox) {
    bluebikesCheckbox.addEventListener("change", () => {
      bluebikesAdded = bluebikesCheckbox.checked;
      render();
    });
  }

  // ---- Driving: one flat garage picker (no campus split — 55 Fruit
  // Street is one site, unlike BU's two campuses). ----
  const garageButtons = rootEl.querySelectorAll("[data-abc-garage-select]");
  garageButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      garageId = btn.dataset.abcGarageSelect;
      garageButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      render();
    });
  });

  function currentGarage() {
    return MGH_PARKING_CONFIG.locations.find((l) => l.id === garageId);
  }

  function wizardStepApplies(id) {
    if (id === "driving") return topMode === "driving";
    if (id === "distance") return topMode === "driving";
    if (id === "parkride") {
      if (mode === "subway") return true; // MBTA_RAPID_STATIONS only lists stations with real parking data
      if (mode === "rail") {
        const station = mghGetStation(currentStationLabel());
        return !!(station && station.parkingRate != null);
      }
      if (mode === "ferry") {
        const route = mghGetPassOption(ferryRouteId);
        return !!(route && route.parkingRate != null); // Hingham/Hull has a confirmed rate
      }
      return false;
    }
    return true;
  }

  function clampStepIndex(i) {
    return Math.max(0, Math.min(WIZARD_STEPS.length - 1, i));
  }

  function nextApplicableIndex(fromIndex, direction) {
    let i = clampStepIndex(fromIndex + direction);
    while (i > 0 && i < WIZARD_STEPS.length - 1 && !wizardStepApplies(WIZARD_STEPS[i])) {
      i = clampStepIndex(i + direction);
    }
    return i;
  }

  function advanceStep() {
    currentStepIndex = nextApplicableIndex(currentStepIndex, 1);
    renderWizardStep();
  }

  function breadcrumbStepInfo(stepId) {
    switch (stepId) {
      case "topmode": {
        const touched = gridTouchedFor("[data-abc-top-mode-select]");
        return { label: "Get to work", value: touched ? (topMode === "driving" ? "Drive" : "Transit") : "—" };
      }
      case "driving": {
        if (!gridTouchedFor("[data-abc-garage-select]")) return { label: "Parking", value: "—" };
        const garage = currentGarage();
        return { label: "Parking", value: garage ? garage.label.replace(/ Garage$/, "") : "—" };
      }
      case "distance": {
        // No "touched" gating — same reasoning as the trips stepper's
        // own breadcrumb info: steppers have no unclicked-default
        // concept, so the live value is always the real answer once
        // this step is reachable.
        return { label: "Distance", value: `${commuteMiles} mi` };
      }
      case "mode": {
        const touched = gridTouchedFor("[data-abc-mode-select]");
        return { label: "Mode", value: touched ? { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode] : "—" };
      }
      case "parkride": {
        if (mode === "subway") {
          if (!gridTouchedFor("[data-abc-rapid-station-parking-select]")) return { label: "Park & Ride", value: "—" };
          return { label: "Park & Ride", value: rapidStationParking ? "Yes" : "No" };
        }
        if (mode === "rail") {
          if (!gridTouchedFor("[data-abc-station-parking-select]")) return { label: "Park & Ride", value: "—" };
          return { label: "Park & Ride", value: stationParking ? "Yes" : "No" };
        }
        if (!gridTouchedFor("[data-abc-ferry-parking-select]")) return { label: "Park & Ride", value: "—" };
        return { label: "Park & Ride", value: ferryParking ? "Yes" : "No" };
      }
      case "reduced": {
        return { label: "Add-ons", value: `${bluebikesAdded ? "Yes" : "No"} · ${reducedFare ? "Yes" : "No"}` };
      }
      default:
        return null;
    }
  }

  function renderBreadcrumb() {
    if (!breadcrumbChips || !breadcrumbBus || !estimateAmt1 || !estimateAmt2) return;
    const applicableIds = WIZARD_STEPS.filter((id) => id !== "results" && wizardStepApplies(id));
    const currentId = WIZARD_STEPS[currentStepIndex];
    const currentPos = applicableIds.indexOf(currentId);

    breadcrumbChips.innerHTML = "";
    applicableIds.forEach((id, pos) => {
      const info = breadcrumbStepInfo(id);
      if (!info) return;
      const state = currentId === "results" ? "done" : pos < currentPos ? "done" : pos === currentPos ? "current" : "upcoming";
      const chip = document.createElement(state === "upcoming" ? "div" : "button");
      if (state !== "upcoming") chip.type = "button";
      chip.className = "abc-farecalc-breadcrumb-chip";
      chip.dataset.state = state;
      const labelEl = document.createElement("span");
      labelEl.className = "abc-farecalc-breadcrumb-chip-label";
      labelEl.textContent = info.label;
      const valueEl = document.createElement("span");
      valueEl.className = "abc-farecalc-breadcrumb-chip-value";
      valueEl.textContent = state === "upcoming" ? "—" : info.value;
      chip.appendChild(labelEl);
      chip.appendChild(valueEl);
      if (state === "done") {
        chip.addEventListener("click", () => {
          currentStepIndex = WIZARD_STEPS.indexOf(id);
          renderWizardStep();
          render();
        });
      }
      breadcrumbChips.appendChild(chip);
    });

    const chipEls = Array.from(breadcrumbChips.children);
    let targetX = 0;
    if (currentId === "results") {
      const last = chipEls[chipEls.length - 1];
      if (last) targetX = last.offsetLeft + last.offsetWidth;
    } else {
      const activeChip = chipEls[currentPos];
      if (activeChip) targetX = activeChip.offsetLeft;
    }
    breadcrumbBus.style.left = `${Math.max(4, targetX - 4)}px`;

    // Auto-scroll the strip so the active (or, on Results, the last)
    // chip is always fully visible (2026-12 fix) — the track has
    // always been overflow-x: auto once enough chips are showing at
    // once, but nothing ever moved its scroll position, so a later
    // chip's value could render fully off-screen with zero visual hint
    // it was scrollable (a real fade-mask hint already existed, but
    // only below 560px width — this covers every width instead).
    if (breadcrumbTrack) {
      const activeChipEl = currentId === "results" ? chipEls[chipEls.length - 1] : chipEls[currentPos];
      if (activeChipEl) {
        const chipRight = activeChipEl.offsetLeft + activeChipEl.offsetWidth;
        const chipLeft = activeChipEl.offsetLeft;
        if (chipRight > breadcrumbTrack.scrollLeft + breadcrumbTrack.clientWidth) {
          breadcrumbTrack.scrollLeft = chipRight - breadcrumbTrack.clientWidth + 8;
        } else if (chipLeft < breadcrumbTrack.scrollLeft) {
          breadcrumbTrack.scrollLeft = Math.max(0, chipLeft - 8);
        }
      }
      updateBreadcrumbEdgeFade();
    }

    const zero = abcFormatCurrencyWhole(0);
    let ready1 = false;
    let ready2 = false;
    if (topMode === "driving") {
      estimateLabel1.textContent = "Driving";
      ready1 = drivingEstimateReady();
      if (ready1) {
        const driveTotalEl = rootEl.querySelector("[data-abc-drive-total]");
        estimateAmt1.textContent = driveTotalEl ? driveTotalEl.textContent : zero;
      } else {
        estimateAmt1.textContent = zero;
      }
      ready2 = modeConfirmed && modeSubChoiceConfirmed();
      if (ready2) {
        const modeLabel = { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode];
        estimateLabel2.textContent = modeLabel;
        const passFinalEl = rootEl.querySelector("[data-abc-pass-final]");
        estimateAmt2.textContent = passFinalEl ? passFinalEl.textContent : zero;
      } else {
        estimateLabel2.textContent = "Transit";
        estimateAmt2.textContent = zero;
      }
    } else {
      estimateLabel1.textContent = "MGH Pass";
      estimateLabel2.textContent = "Per-Ride Total";
      ready1 = ready2 = modeConfirmed && modeSubChoiceConfirmed();
      if (ready1) {
        const passFinalEl = rootEl.querySelector("[data-abc-pass-final]");
        const rideFinalEl = rootEl.querySelector("[data-abc-ride-final]");
        estimateAmt1.textContent = passFinalEl ? passFinalEl.textContent : zero;
        estimateAmt2.textContent = rideFinalEl ? rideFinalEl.textContent : zero;
      } else {
        estimateAmt1.textContent = zero;
        estimateAmt2.textContent = zero;
      }
    }

    estimateSide1.classList.remove("abc-farecalc-estimate-winner", "abc-farecalc-estimate-loser");
    estimateSide2.classList.remove("abc-farecalc-estimate-winner", "abc-farecalc-estimate-loser");
    let haveWinner = false;
    if (ready1 && ready2) {
      const v1 = parseFloat(estimateAmt1.textContent.replace(/[^0-9.-]/g, ""));
      const v2 = parseFloat(estimateAmt2.textContent.replace(/[^0-9.-]/g, ""));
      if (!Number.isNaN(v1) && !Number.isNaN(v2) && v1 !== v2) {
        haveWinner = true;
        const side1Wins = v1 < v2;
        const winnerSide = side1Wins ? estimateSide1 : estimateSide2;
        const loserSide = side1Wins ? estimateSide2 : estimateSide1;
        winnerSide.classList.add("abc-farecalc-estimate-winner");
        loserSide.classList.add("abc-farecalc-estimate-loser");
        if (estimateHighlight) {
          estimateHighlight.style.opacity = "1";
          estimateHighlight.classList.toggle("abc-farecalc-estimate-highlight-right", !side1Wins);
        }
      }
    }
    if (!haveWinner && estimateHighlight) {
      estimateHighlight.style.opacity = "0";
    }
  }

  function drivingEstimateReady() {
    return gridTouchedFor("[data-abc-garage-select]") && !!currentGarage();
  }

  function goBackStep() {
    currentStepIndex = nextApplicableIndex(currentStepIndex, -1);
    renderWizardStep();
  }

  function buildSelectionSummary() {
    const rows = [];
    rows.push(["How do you currently get to work?", topMode === "driving" ? "I drive" : "I take transit"]);

    if (topMode === "driving") {
      const garage = currentGarage();
      rows.push(["Where do you usually park?", garage ? garage.label : ""]);
      rows.push(["About how many miles is your one-way commute?", `${commuteMiles} mi`]);
      rows.push(["How many days a week do you drive to work?", String(tripsPerWeek)]);
    } else {
      rows.push(["How many round-trips do you take per week?", String(tripsPerWeek)]);
    }

    const modeLabel = { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode];
    rows.push([topMode === "driving" ? "Which MGH transit pass do you want to compare driving to?" : "Which mode do you take?", modeLabel]);

    if (mode === "subway") {
      const tier = mghGetPassOption(passTier);
      rows.push(["Which subway or bus pass do you want to compare?", tier ? tier.label : ""]);
      rows.push(["Will you drive and park at a T station?", rapidStationParking
        ? `Yes — ${currentRapidStationLabel()} (${rapidStationParkingDays} day${rapidStationParkingDays === 1 ? "" : "s"}/week)`
        : "No"]);
    } else if (mode === "rail") {
      rows.push(["Which station do you commute from?", currentStationLabel()]);
      const station = mghGetStation(currentStationLabel());
      if (station && station.parkingRate != null) {
        rows.push(["Will you drive and park at this station?", stationParking
          ? `Yes (${stationParkingDays} day${stationParkingDays === 1 ? "" : "s"}/week)`
          : "No"]);
      }
    } else {
      const route = mghGetPassOption(ferryRouteId);
      rows.push(["Which ferry route do you take?", route ? route.label : ""]);
      if (route && route.parkingRate != null) {
        rows.push(["Will you drive and park at the ferry terminal?", ferryParking
          ? `Yes (${ferryParkingDays} day${ferryParkingDays === 1 ? "" : "s"}/week)`
          : "No"]);
      }
    }

    rows.push(["I qualify for Reduced Fare", reducedFare ? "Yes" : "No"]);
    rows.push(["I also want MGH's discounted Bluebikes membership", bluebikesAdded ? "Yes" : "No"]);
    return rows;
  }

  function renderPrintSummary() {
    if (!printSummaryList) return;
    printSummaryList.innerHTML = "";
    buildSelectionSummary().forEach(([label, value]) => {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = `${label}: `;
      li.appendChild(strong);
      li.appendChild(document.createTextNode(value));
      printSummaryList.appendChild(li);
    });
  }

  function renderWizardStep() {
    const stepId = WIZARD_STEPS[currentStepIndex];

    setStepVisible(topModeField, stepId === "topmode", "");
    const tripsBundled = stepId === "topmode" && topModeConfirmed;
    setStepVisible(tripsField, tripsBundled, "");
    if (topModeField) topModeField.style.minHeight = tripsBundled ? "0" : "";
    setStepVisible(driveFields, stepId === "driving", "");
    setStepVisible(distanceField, stepId === "distance", "");
    setStepVisible(modeField, stepId === "mode", "");
    const subchoiceBundled = stepId === "mode" && modeConfirmed;
    setStepVisible(subwayTierField, subchoiceBundled && mode === "subway");
    setStepVisible(railZoneField, subchoiceBundled && mode === "rail");
    setStepVisible(ferryRouteField, subchoiceBundled && mode === "ferry");
    if (modeField) modeField.style.minHeight = subchoiceBundled ? "0" : "";
    setStepVisible(reducedFareField, stepId === "reduced", "");
    setStepVisible(cardsEl, stepId === "results", "flex");

    updateStationParkingFieldVisibility();
    updateRapidStationParkingFieldVisibility();
    updateFerryParkingFieldVisibility();
    updatePromoUI();

    if (tripsField) {
      const label = tripsField.querySelector("[data-abc-trips-label]");
      if (label) {
        label.textContent = topMode === "driving"
          ? "How many days a week do you drive to work?"
          : "How many round-trips do you take per week?";
      }
    }
    const modeLabel = rootEl.querySelector("[data-abc-mode-label]");
    if (modeLabel) {
      modeLabel.textContent = topMode === "driving"
        ? "Which MGH transit pass do you want to compare driving to?"
        : "Which mode do you take?";
    }
    rootEl.classList.toggle("abc-theme-rail", mode === "rail");
    rootEl.classList.toggle("abc-theme-ferry", mode === "ferry");
    rootEl.querySelectorAll('[data-abc-mode-card="transit"]').forEach((el) => {
      el.style.display = topMode === "pay-per-ride" ? "" : "none";
    });
    rootEl.querySelectorAll('[data-abc-mode-card="drive"]').forEach((el) => {
      el.style.display = topMode === "driving" ? "" : "none";
    });

    if (backBtn) backBtn.style.display = currentStepIndex > 0 ? "" : "none";
    if (continueBtn) {
      continueBtn.style.display = stepId !== "results" ? "" : "none";
      continueBtn.disabled = (stepId === "topmode" && !topModeConfirmed) || (stepId === "mode" && (
        !modeConfirmed || !modeSubChoiceConfirmed()
      ));
    }
    if (resetBtn) resetBtn.style.display = currentStepIndex > 0 ? "" : "none";
    if (printBtn) printBtn.style.display = stepId === "results" ? "inline-flex" : "none";
    if (bluebikesCta) bluebikesCta.style.display = (stepId === "results" && bluebikesAdded) ? "block" : "none";
    if (assumptionsDetails) assumptionsDetails.style.display = stepId === "results" ? "block" : "none";
    if (stepId === "results") renderPrintSummary();
    renderBreadcrumb();
  }

  function resetWizard() {
    topMode = "pay-per-ride";
    mode = "subway";
    passTier = "linkpass";
    ferryRouteId = "ferry-winthrop-quincy";
    reducedFare = false;
    tripsPerWeek = MGH_CONFIG.defaultTripsPerWeek;
    garageId = "museum-of-science";
    commuteMiles = 10;
    topModeConfirmed = false;
    modeConfirmed = false;
    subwayTierConfirmed = false;
    ferryRouteConfirmed = false;
    stationParking = false;
    stationParkingDays = 3;
    rapidStationParking = false;
    rapidStationParkingDays = 3;
    ferryParking = false;
    ferryParkingDays = 3;
    bluebikesAdded = false;
    currentStepIndex = 0;
    rootEl.querySelectorAll(".abc-choice-grid[data-abc-touched]").forEach((g) => { delete g.dataset.abcTouched; });

    topModeButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcTopModeSelect === topMode));
    modeButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcModeSelect === mode));
    tierButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcPassTierSelect === passTier));
    ferryRouteButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcFerryRouteSelect === ferryRouteId));
    garageButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcGarageSelect === garageId));
    if (stationInput) stationInput.value = "";
    if (reducedFareCheckbox) reducedFareCheckbox.checked = false;
    if (bluebikesCheckbox) bluebikesCheckbox.checked = false;
    stationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcStationParkingSelect === "no"));
    rapidStationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcRapidStationParkingSelect === "no"));
    ferryParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcFerryParkingSelect === "no"));
    if (rapidStationInput) rapidStationInput.value = "";
    setStepVisible(tripsHint, topMode !== "driving");
    if (tripsStepper) tripsStepper.repaint();
    if (distanceStepper) distanceStepper.repaint();
    if (stationParkingDaysStepper) stationParkingDaysStepper.repaint();
    if (rapidStationParkingDaysStepper) rapidStationParkingDaysStepper.repaint();
    if (ferryParkingDaysStepper) ferryParkingDaysStepper.repaint();

    renderWizardStep();
    render();
  }

  if (resetBtn) resetBtn.addEventListener("click", resetWizard);
  if (backBtn) backBtn.addEventListener("click", goBackStep);
  if (continueBtn) continueBtn.addEventListener("click", () => { advanceStep(); render(); });
  if (printBtn) printBtn.addEventListener("click", () => window.print());

  topModeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      topMode = btn.dataset.abcTopModeSelect;
      topModeConfirmed = true;
      topModeButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      if (topMode === "driving" && tripsPerWeek > MGH_CONFIG.driveTripsMax) {
        tripsPerWeek = MGH_CONFIG.driveTripsMax;
      }
      clampParkingDaysToTrips();
      if (tripsStepper) tripsStepper.repaint();
      setStepVisible(tripsHint, topMode !== "driving");
      renderWizardStep();
      render();
    });
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.abcModeSelect;
      modeConfirmed = true;
      modeButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      renderWizardStep();
      render();
    });
  });
  renderWizardStep();

  function initStepper(rootAttr, step, getValue, setValue, min, max) {
    const stepperEl = rootEl.querySelector(`[${rootAttr}]`);
    if (!stepperEl) return null;
    const input = stepperEl.querySelector("[data-abc-stepper-value]");
    const minusBtn = stepperEl.querySelector("[data-abc-stepper-minus]");
    const plusBtn = stepperEl.querySelector("[data-abc-stepper-plus]");

    function currentMax() { return typeof max === "function" ? max() : max; }
    function paint() {
      input.value = getValue();
      const max = currentMax();
      if (Number.isFinite(max)) input.setAttribute("max", max); else input.removeAttribute("max");
    }
    minusBtn.addEventListener("click", () => { setValue(Math.max(min, getValue() - step)); paint(); render(); });
    plusBtn.addEventListener("click", () => { setValue(Math.min(currentMax(), getValue() + step)); paint(); render(); });
    input.addEventListener("input", () => {
      const raw = Number(input.value);
      if (!Number.isNaN(raw)) { setValue(Math.min(currentMax(), Math.max(min, raw))); render(); }
    });
    input.addEventListener("blur", paint);
    paint();
    return { repaint: paint };
  }

  const tripsHint = rootEl.querySelector("[data-abc-trips-hint]");
  const tripsStepper = initStepper(
    "data-abc-trips-stepper", MGH_CONFIG.tripsStep, () => tripsPerWeek,
    (v) => {
      tripsPerWeek = v;
      clampParkingDaysToTrips();
      setStepVisible(tripsHint, topMode !== "driving");
    }, 1,
    () => (topMode === "driving" ? MGH_CONFIG.driveTripsMax : MGH_CONFIG.tripsMax)
  );

  const distanceStepper = initStepper(
    "data-abc-distance-stepper", 1, () => commuteMiles,
    (v) => { commuteMiles = v; }, 1, 150
  );

  // ---- Fuel price (2026-12): starts at the fallback, upgrades to a
  // real cached/live EIA price once loadGasPrice() resolves — see
  // MGH_CONFIG.fuel's own doc comment. Never blocks the first render;
  // re-renders once if the live price actually changes anything. ----
  let gasPricePerGallon = MGH_CONFIG.fuel.fallbackPricePerGallon;

  function loadGasPrice() {
    try {
      const cached = JSON.parse(localStorage.getItem(MGH_CONFIG.fuel.cacheKey) || "null");
      if (cached && typeof cached.price === "number" && Date.now() - cached.at < MGH_CONFIG.fuel.cacheHours * 3600000) {
        gasPricePerGallon = cached.price;
        render();
        return;
      }
    } catch (err) {
      /* localStorage can throw (private browsing, blocked storage) — fall through to a live fetch */
    }

    // Confirmed by hand, 2026-12: EIA's /data/ endpoint currently
    // 503s on basically any param beyond the bare minimum (length=1,
    // nothing else) — facets, sort, AND a plain start= date all 503
    // independently, with or without array-bracket encoding, even
    // though a bare request succeeds every time. That points to a
    // real outage/capacity problem on EIA's own filtering backend
    // right now, not a malformed request on this end — so this uses
    // the architecturally correct, officially documented facet query
    // (URLSearchParams handles the array-bracket encoding correctly)
    // rather than contorting the request to dodge a problem that
    // turned out not to be parameter-specific. Once EIA's service
    // recovers this should just start working, unchanged.
    const params = new URLSearchParams();
    params.set("api_key", MGH_CONFIG.fuel.eiaApiKey);
    params.set("frequency", "weekly");
    params.append("data[0]", "value");
    params.append("facets[duoarea][]", "NUS");
    params.append("facets[product][]", "EPM0");
    params.append("facets[process][]", "PTE");
    params.append("sort[0][column]", "period");
    params.append("sort[0][direction]", "desc");
    params.set("length", "1");
    const url = `${MGH_CONFIG.fuel.eiaEndpoint}?${params.toString()}`;
    fetch(url)
      .then((res) => res.json())
      .then((json) => {
        const rows = json && json.response && json.response.data;
        const price = Array.isArray(rows) && rows.length && Number(rows[0].value);
        if (!price || Number.isNaN(price)) return; // keep the fallback rather than show a bad number
        gasPricePerGallon = price;
        try {
          localStorage.setItem(MGH_CONFIG.fuel.cacheKey, JSON.stringify({ price, at: Date.now() }));
        } catch (err) {
          /* caching is a nice-to-have, never let it break the fetch */
        }
        render();
      })
      .catch(() => {
        /* never let a failed fetch break the tool — stays on the fallback price */
      });
  }
  loadGasPrice();

  function roundAndShow(selector, rawAmount, isDeduction) {
    const el = rootEl.querySelector(selector);
    const rounded = abcRoundToDollar(Math.abs(rawAmount));
    if (el) el.textContent = `${isDeduction ? "-" : ""}${abcFormatCurrencyWhole(rounded)}`;
    return isDeduction ? -rounded : rounded;
  }

  /** Drops the border-bottom on whichever .abc-farecalc-line is
   * genuinely the LAST one still visible inside this card's accordion
   * (rows toggle via inline style.display, so a plain CSS :last-child
   * would sometimes target a hidden row while a visible one above it
   * keeps its own line) — avoids the redundant faint line sitting right
   * above the bold total-row border. Call once per card, after that
   * card's own rows have all had their final display state set. */
  function trimTrailingLineBorder(detailsBody) {
    if (!detailsBody) return;
    let lastVisible = null;
    detailsBody.querySelectorAll(".abc-farecalc-line").forEach((el) => {
      el.classList.remove("abc-farecalc-line-trailing");
      if (el.style.display !== "none") lastVisible = el;
    });
    if (lastVisible) lastVisible.classList.add("abc-farecalc-line-trailing");
  }

  function render() {
    updatePromoUI();
    updateBusPilotUI();
    renderResults();
    renderBreadcrumb();
    scheduleAnalyticsFlush();
  }

  function renderResults() {
    const oneWayTripsPerWeek = tripsPerWeek * 2;
    const currentStation = mode === "rail" ? mghGetStation(currentStationLabel()) : null;
    const includeSubwayLeg = mode === "rail" && !!currentStation && currentStation.line !== "fw";

    const result = mghCalcAll(currentPassId(), oneWayTripsPerWeek, reducedFare, includeSubwayLeg);

    // Park-and-ride add-on (2026-12 restore) — same real MBTA rate on
    // BOTH cards when relevant (no subsidy to make them asymmetric, see
    // mghCalcStationParking()'s doc comment), so a photo-finish still
    // reflects the real total either way.
    let parkingInfo = null;
    if (mode === "rail" && stationParking && currentStation && currentStation.parkingRate != null) {
      parkingInfo = mghCalcStationParking(currentStation.parkingRate, stationParkingDays);
    } else if (mode === "subway" && rapidStationParking) {
      const rapidStation = mghGetRapidStation(currentRapidStationLabel());
      if (rapidStation) parkingInfo = mghCalcStationParking(rapidStation.parkingRate, rapidStationParkingDays);
    } else if (mode === "ferry" && ferryParking) {
      const route = mghGetPassOption(ferryRouteId);
      if (route && route.parkingRate != null) parkingInfo = mghCalcStationParking(route.parkingRate, ferryParkingDays);
    }
    const parkingAddonCost = parkingInfo ? parkingInfo.monthlyCost : 0;
    const parkingLabel = parkingInfo
      ? `MBTA station parking (${abcFormatCurrency(parkingInfo.rate)}/day × ${parkingInfo.daysPerWeek} day${parkingInfo.daysPerWeek === 1 ? "" : "s"}/week × ${MGH_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`
      : "";

    // Bluebikes: MBTA-independent flat monthly cost, folded onto the
    // Pass card always and the Ride card when topMode is Pay-Per-Ride —
    // never onto the Driving card, same as BU's fork (irrelevant to
    // someone who's driving).
    const bluebikesMonthlyCost = bluebikesAdded ? MGH_CONFIG.bluebikesAnnualPrice / 12 : 0;

    const subtitleEl = rootEl.querySelector("[data-abc-pass-subtitle]");
    if (subtitleEl) {
      subtitleEl.textContent = result.pass
        ? (result.pass.label.toLowerCase().includes("pass") ? `Monthly ${result.pass.label}` : `Monthly ${result.pass.label} Pass`)
        : "Monthly Pass";
    }
    const totalLabelEl = rootEl.querySelector("[data-abc-pass-total-label]");
    if (totalLabelEl) {
      totalLabelEl.textContent = (mode === "rail" && result.pass) ? `Total monthly cost (${result.pass.label})` : "Total monthly cost";
    }
    let passRemaining = roundAndShow("[data-abc-pass-total]", result.passRegularTotal, false);
    const passReducedRow = rootEl.querySelector("[data-abc-pass-reduced-row]");
    if (reducedFare && result.reducedFareDiscount > 0.005) {
      passRemaining += roundAndShow("[data-abc-pass-reduced-amt]", result.reducedFareDiscount, true);
      passReducedRow.style.display = "flex";
    } else {
      passReducedRow.style.display = "none";
    }
    const promoRow = rootEl.querySelector("[data-abc-pass-promo-row]");
    if (result.promoApplies) {
      const promoAmt = result.promoOriginalPrice - result.passBreakdown.total;
      rootEl.querySelector("[data-abc-pass-promo-label]").textContent = `Commuter Rail promo (${MGH_CONFIG.promo.discountPct}%)`;
      passRemaining += roundAndShow("[data-abc-pass-promo-amt]", promoAmt, true);
      promoRow.style.display = "flex";
    } else {
      promoRow.style.display = "none";
    }
    passRemaining += roundAndShow("[data-abc-pass-subsidy-amt]", result.passBreakdown.subsidyAmt, true);

    const passParkingRow = rootEl.querySelector("[data-abc-pass-station-parking-row]");
    if (parkingInfo) {
      rootEl.querySelector("[data-abc-pass-station-parking-label]").textContent = parkingLabel;
      passRemaining += roundAndShow("[data-abc-pass-station-parking-amt]", parkingInfo.monthlyCost, false);
      if (passParkingRow) passParkingRow.style.display = "flex";
    } else if (passParkingRow) {
      passParkingRow.style.display = "none";
    }

    const passBikeRow = rootEl.querySelector("[data-abc-pass-bluebikes-row]");
    if (bluebikesAdded) {
      passRemaining += roundAndShow("[data-abc-pass-bluebikes-amt]", bluebikesMonthlyCost, false);
      if (passBikeRow) passBikeRow.style.display = "flex";
    } else if (passBikeRow) {
      passBikeRow.style.display = "none";
    }

    trimTrailingLineBorder(rootEl.querySelector("[data-abc-card-pass] .abc-details-body"));
    rootEl.querySelector("[data-abc-pass-final]").textContent = abcFormatCurrencyWhole(passRemaining);
    const passFinalCost = result.passEffectiveCost + parkingAddonCost + bluebikesMonthlyCost;
    const passCard = rootEl.querySelector("[data-abc-card-pass]");

    let card2FinalCost, card2Card, card2WinLabel, card1WinLabel;

    if (topMode === "pay-per-ride") {
      lastFuelCost = null;
      const rideTotalLabelEl = rootEl.querySelector("[data-abc-ride-total-label]");
      if (rideTotalLabelEl && result.pass) {
        const fareDescription = includeSubwayLeg
          ? `${abcFormatCurrency(result.pass.oneWayFare)} CR + ${abcFormatCurrency(mghGetPassOption("linkpass").oneWayFare)} subway`
          : abcFormatCurrency(result.pass.oneWayFare);
        rideTotalLabelEl.textContent =
          `Total monthly cost (${fareDescription}/trip × ${oneWayTripsPerWeek} one-way trip${oneWayTripsPerWeek === 1 ? "" : "s"}/week × ${MGH_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`;
      }
      let rideRemaining = roundAndShow("[data-abc-ride-total]", result.rideRegularTotal, false);
      const rideReducedRow = rootEl.querySelector("[data-abc-ride-reduced-row]");
      if (reducedFare && result.rideReducedFareDiscount > 0.005) {
        rideRemaining += roundAndShow("[data-abc-ride-reduced-amt]", result.rideReducedFareDiscount, true);
        rideReducedRow.style.display = "flex";
      } else {
        rideReducedRow.style.display = "none";
      }
      const rideParkingRow = rootEl.querySelector("[data-abc-ride-station-parking-row]");
      if (parkingInfo) {
        rootEl.querySelector("[data-abc-ride-station-parking-label]").textContent = parkingLabel;
        rideRemaining += roundAndShow("[data-abc-ride-station-parking-amt]", parkingInfo.monthlyCost, false);
        if (rideParkingRow) rideParkingRow.style.display = "flex";
      } else if (rideParkingRow) {
        rideParkingRow.style.display = "none";
      }
      const rideBikeRow = rootEl.querySelector("[data-abc-ride-bluebikes-row]");
      if (bluebikesAdded) {
        rideRemaining += roundAndShow("[data-abc-ride-bluebikes-amt]", bluebikesMonthlyCost, false);
        if (rideBikeRow) rideBikeRow.style.display = "flex";
      } else if (rideBikeRow) {
        rideBikeRow.style.display = "none";
      }
      trimTrailingLineBorder(rootEl.querySelector("[data-abc-card-ride] .abc-details-body"));
      rootEl.querySelector("[data-abc-ride-final]").textContent = abcFormatCurrencyWhole(rideRemaining);

      card2FinalCost = result.rideFinalCost + parkingAddonCost + bluebikesMonthlyCost;
      card2Card = rootEl.querySelector("[data-abc-card-ride]");
      card2WinLabel = "purchasing a monthly pass";
      card1WinLabel = "paying per ride";
    } else {
      const garage = currentGarage();
      const parking = mghCalcParking(garage, tripsPerWeek);

      const labelEl = rootEl.querySelector("[data-abc-drive-label]");
      const rateLabelEl = rootEl.querySelector("[data-abc-drive-rate-label]");
      if (labelEl) labelEl.textContent = parking ? parking.label : "Driving to Work";

      let driveRemaining = 0;
      if (rateLabelEl && parking) {
        rateLabelEl.textContent = `Daily rate (${abcFormatCurrency(parking.rate)}/day × ${parking.daysPerWeek} day${parking.daysPerWeek === 1 ? "" : "s"}/week × ${MGH_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`;
        driveRemaining += roundAndShow("[data-abc-drive-rate-amt]", parking.monthlyCost, false);
      }

      // Fuel (2026-12): round-trip miles × days/week × weeks/month ÷
      // assumed MPG × live (or cached/fallback) price/gallon.
      const roundTripMiles = commuteMiles * 2;
      const fuelMonthlyCost = (roundTripMiles * tripsPerWeek * MGH_CONFIG.weeksPerMonth / MGH_CONFIG.fuel.assumedMpg) * gasPricePerGallon;
      lastFuelCost = fuelMonthlyCost;
      const fuelRow = rootEl.querySelector("[data-abc-drive-fuel-row]");
      if (fuelRow) {
        rootEl.querySelector("[data-abc-drive-fuel-label]").textContent =
          `Estimated fuel (${roundTripMiles} mi round trip × ${tripsPerWeek} day${tripsPerWeek === 1 ? "" : "s"}/week × ${MGH_CONFIG.weeksPerMonth.toFixed(2)} weeks/month ÷ ${MGH_CONFIG.fuel.assumedMpg} mpg × ${abcFormatCurrency(gasPricePerGallon)}/gal)`;
        driveRemaining += roundAndShow("[data-abc-drive-fuel-amt]", fuelMonthlyCost, false);
        fuelRow.style.display = "flex";
      }

      trimTrailingLineBorder(rootEl.querySelector('[data-abc-mode-card="drive"] .abc-details-body'));
      rootEl.querySelector("[data-abc-drive-total]").textContent = abcFormatCurrencyWhole(driveRemaining);

      const parkingCost = parking ? parking.monthlyCost : 0;
      card2FinalCost = parkingCost + fuelMonthlyCost;
      card2Card = rootEl.querySelector('[data-abc-mode-card="drive"]');
      card2WinLabel = {
        subway: passTier === "local-bus" ? "taking the bus" : "taking Subway & Bus",
        rail: "taking Commuter Rail",
        ferry: "taking the ferry",
      }[mode];
      card1WinLabel = "driving";
    }

    if (passCard && card2Card) {
      const passWins = passFinalCost <= card2FinalCost;
      passCard.classList.toggle("abc-card-winner", passWins);
      card2Card.classList.toggle("abc-card-winner", !passWins);
      passCard.querySelector("[data-abc-badge]").style.visibility = passWins ? "visible" : "hidden";
      card2Card.querySelector("[data-abc-badge]").style.visibility = !passWins ? "visible" : "hidden";

      const winnerCard = passWins ? passCard : card2Card;
      const loserCard = passWins ? card2Card : passCard;
      const diff = Math.abs(passFinalCost - card2FinalCost);
      const otherOptionLabel = passWins ? card1WinLabel : card2WinLabel;

      lastWinner = passWins ? "pass" : (topMode === "driving" ? "drive" : "ride");
      lastPassCost = passFinalCost;
      lastOtherCost = card2FinalCost;
      lastAnnualSavings = diff * 12;

      winnerCard.querySelector("[data-abc-savings-line]").style.display = diff > 0.5 ? "block" : "none";
      winnerCard.querySelector("[data-abc-savings-amt]").textContent = abcFormatCurrencyWhole(abcRoundToDollar(diff * 12));
      winnerCard.querySelector("[data-abc-savings-vs]").textContent = otherOptionLabel;
      const caveatEl = winnerCard.querySelector("[data-abc-savings-caveat]");
      if (caveatEl) {
        caveatEl.textContent = (topMode === "driving" && !passWins)
          ? ", not taking into account tolls and vehicle wear and tear"
          : "";
      }
      loserCard.querySelector("[data-abc-savings-line]").style.display = "none";
    }
  }

  // ---- Analytics: one column per wizard question/output (2026-12,
  // same schema design as BU's fork), same Cloudflare Worker endpoint
  // as this project's other calculators — the Worker routes to this
  // org's own table itself, server-side, based on the `org` string
  // below, never on anything else the client sends. ----
  const analyticsEndpoint = (MGH_CONFIG.analytics && MGH_CONFIG.analytics.endpoint) || "";
  const sessionOrg = "Massachusetts General Hospital";
  let sessionRecordId = null;
  let analyticsTimer = null;
  let pendingFeedback = ""; // set once by the feedback popover's Send button, sent with the next snapshot, then cleared

  /** The specific resolved pass/ferry route name only — mode/garage
   * context travel separately (same one-column-per-question design as
   * BU's fork). */
  function currentProductLabel() {
    if (mode === "subway") {
      const opt = mghGetPassOption(passTier);
      return opt ? opt.label : "";
    }
    if (mode === "ferry") {
      const opt = mghGetPassOption(ferryRouteId);
      return opt ? opt.label : "";
    }
    const opt = mghGetPassOption(employeeRailPassId());
    return opt ? opt.label : "";
  }

  function currentTransitModeLabel() {
    return { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode] || "";
  }

  function currentParkAndRide() {
    if (mode === "subway") return { on: rapidStationParking, days: rapidStationParkingDays };
    if (mode === "rail") return { on: stationParking, days: stationParkingDays };
    if (mode === "ferry") return { on: ferryParking, days: ferryParkingDays };
    return { on: false, days: null };
  }

  function analyticsPayload() {
    const parkAndRide = currentParkAndRide();
    const garage = topMode === "driving" ? currentGarage() : null;
    return {
      org: sessionOrg,
      recordId: sessionRecordId,
      topMode: topMode === "driving" ? "Driving" : "Pay-Per-Ride",
      product: currentProductLabel(),
      transitMode: currentTransitModeLabel(),
      garage: garage ? garage.label : "",
      distanceMiles: topMode === "driving" ? commuteMiles : null,
      tripsPerWeek,
      parkAndRide: parkAndRide.on,
      parkAndRideDays: parkAndRide.on ? parkAndRide.days : null,
      reducedFare,
      bluebikesAdded,
      winner: lastWinner === "pass" ? "Pass" : lastWinner === "drive" ? "Drive" : lastWinner === "ride" ? "Ride" : null,
      passMonthlyCost: lastPassCost != null ? Math.round(lastPassCost) : null,
      otherMonthlyCost: lastOtherCost != null ? Math.round(lastOtherCost) : null,
      fuelMonthlyCost: lastFuelCost != null ? Math.round(lastFuelCost) : null,
      annualSavings: lastAnnualSavings != null ? Math.round(lastAnnualSavings) : null,
      feedback: pendingFeedback || undefined,
      source: (typeof window !== "undefined") ? window.location.href : "",
    };
  }

  function sendAnalyticsSnapshot() {
    if (!analyticsEndpoint) return;
    const hadFeedback = !!pendingFeedback;
    try {
      fetch(analyticsEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(analyticsPayload()),
        keepalive: true,
      })
        .then((res) => res.json())
        .then((data) => {
          if (data && data.recordId) sessionRecordId = data.recordId;
          if (hadFeedback) pendingFeedback = ""; // sent (or at least attempted) — don't resend on the next periodic snapshot
        })
        .catch(() => { if (hadFeedback) pendingFeedback = ""; });
    } catch (err) {
      /* never let logging break the tool */
    }
  }

  function scheduleAnalyticsFlush() {
    if (!analyticsEndpoint) return;
    clearTimeout(analyticsTimer);
    analyticsTimer = setTimeout(sendAnalyticsSnapshot, 1500);
  }

  function flushAnalyticsOnHide() {
    if (!analyticsEndpoint || !analyticsTimer) return;
    clearTimeout(analyticsTimer);
    analyticsTimer = null;
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([JSON.stringify(analyticsPayload())], { type: "application/json" });
      navigator.sendBeacon(analyticsEndpoint, blob);
    } else {
      sendAnalyticsSnapshot();
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAnalyticsOnHide();
  });
  window.addEventListener("pagehide", flushAnalyticsOnHide);

  // ---- Feedback (2026-12): reuses the session's existing upsert record
  // (same recordId) rather than filing a separate row, so feedback lands
  // on the same line as the rest of that visit's answers. Sends right
  // away rather than waiting for the debounce, since this is a deliberate
  // "submit" action, not an incidental answer change.
  //
  // A second submission in the same session APPENDS to the first rather
  // than overwriting it (feedbackLog holds every string submitted this
  // session; the Feedback field always carries the full joined text) —
  // this has its own success/failure handling, unlike the periodic
  // snapshot's fire-and-forget send, since "Thanks!" should only appear
  // once the write has actually been confirmed. ----
  const feedbackTextarea = rootEl.querySelector("[data-abc-feedback-text]");
  const feedbackSubmitBtn = rootEl.querySelector("[data-abc-feedback-submit]");
  const feedbackSentMsg = rootEl.querySelector("[data-abc-feedback-sent]");
  let feedbackLog = [];
  function submitFeedback(text) {
    feedbackLog.push(text);
    pendingFeedback = feedbackLog.join("\n\n---\n\n");
    if (!analyticsEndpoint) return;
    feedbackSubmitBtn.disabled = true;
    fetch(analyticsEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(analyticsPayload()),
    })
      .then((res) => {
        if (!res.ok) throw new Error("feedback send failed");
        return res.json();
      })
      .then((data) => {
        if (data && data.recordId) sessionRecordId = data.recordId;
        pendingFeedback = "";
        feedbackTextarea.value = "";
        feedbackSubmitBtn.disabled = false;
        if (feedbackSentMsg) {
          feedbackSentMsg.style.display = "block";
          setTimeout(() => { feedbackSentMsg.style.display = "none"; }, 4000);
        }
      })
      .catch(() => {
        // Didn't actually send — roll back the log entry and leave the
        // typed text in the box so the user can just hit Send again.
        feedbackLog.pop();
        pendingFeedback = feedbackLog.join("\n\n---\n\n");
        feedbackSubmitBtn.disabled = false;
      });
  }
  if (feedbackSubmitBtn && feedbackTextarea) {
    feedbackSubmitBtn.addEventListener("click", () => {
      const text = feedbackTextarea.value.trim();
      if (!text) return;
      submitFeedback(text);
    });
  }

  render();
}

document.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector("[data-abc-farecalc-root]");
  if (root) mghInitCalculator(root);
});
