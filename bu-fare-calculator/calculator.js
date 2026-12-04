/* ============================================================
   BU Fare Calculator
   Bespoke Boston University fork of the MBTA Fare Calculator.
   Split into four sections: CONFIG, STATIONS, CALC LOGIC, UI/RENDER.
   Depends on shared/utils/format.js being loaded first.

   Fork note: this file intentionally does NOT track mbta-fare-calculator's
   calculator.js going forward. BU's benefit structure is materially
   different (fixed subsidy, Edenred not Perq, Reduced Fare, driving
   comparison), so this is a separate codebase that happens to share its
   starting architecture, not a variant kept in lockstep with it.
   ============================================================ */

/* ------------------------------------------------------------
   1. CONFIG
   ------------------------------------------------------------ */
const BU_CONFIG = {
  fareSource: {
    url: "https://www.mbta.com/fares",
    lastVerified: "2026-10-01",
    note:
      "Local Bus and LinkPass prices pulled from mbta.com/fares/bus-fares " +
      "and mbta.com/fares/subway-fares. Note: Express Bus fares merged into " +
      "Local Bus pricing on a pilot basis starting 2026-09-01, so there is " +
      "no separate Express Bus tier here. Commuter Rail one-way and monthly " +
      "pass prices, and every zone's one-way Reduced Fare price (zones 1-9 " +
      "included), are confirmed against stations-zones_fares_10.8.26.xlsx " +
      "(the user's/Amir's dataset, round 7) — this replaced the original " +
      "ratio-extrapolated zone 1-9 reduced one-way figures with the real " +
      "published ones (small corrections, a few cents each). Reduced Fare " +
      "MONTHLY pass prices for zones 1-9 are the one field that dataset " +
      "doesn't cover and are STILL the original ratio-extrapolated " +
      "estimates from the two confirmed endpoints (zone 1A and zone 10) — " +
      "verify against MBTA's official tariff before relying on those for " +
      "anything official.",
  },

  // BU covers a fixed 50% of the pass cost, administered through Edenred
  // (not Perq — confirmed on bu.edu/transportation/public-transit/
  // employee-mbta-benefits/). There is no subsidy question in this build;
  // every calculation below uses this constant directly. BU does NOT
  // subsidize single-ride fares (confirmed by Carl Larson, BU Transportation
  // Services, 2026-10) — only Monthly Pass gets this subsidy, never
  // Pay-Per-Ride. See buCalcAll() below.
  subsidyPct: 50,

  // Estimated pre-tax savings on top of BU's subsidy, since Monthly Pass
  // deductions run through payroll pre-tax. Per Carl Larson (BU
  // Transportation Services, 2026-10): the exact rate depends on an
  // individual's federal bracket (10-37%) plus MA state tax (5.0%), FICA
  // (6.2%), and PFML (0.5%) — at least 22.7%, usually 30-35%. 30% is used
  // here as a representative average, disclosed as an estimate in the
  // footer, and (like the subsidy above) only ever applied to Monthly
  // Pass, never Pay-Per-Ride.
  preTaxSavingsPct: 30,

  enrollment: {
    platform: "Edenred",
    url: "https://www.bu.edu/transportation/public-transit/employee-mbta-benefits/",
    note: "Enroll, modify, or cancel by the 10th of the month for the following month, through Edenred.",
  },

  // No visible org field in this build (it's always Boston University) —
  // see the hardcoded sessionOrg in buInitCalculator below.
  analytics: {
    endpoint: "https://airtable-calc-automation.oouadani.workers.dev/",
  },

  // 52 weeks in a year ÷ 12 months — the plainest version of this number
  // to explain to someone looking at the math (vs. the more precise but
  // harder-to-explain 365.25/7/12 = 4.345, which only differs by a
  // fraction of a percent). Stated explicitly in the footer accordion.
  weeksPerMonth: 52 / 12,

  // Trip frequency is a direct numeric input (typed or +/-1 stepper), not a
  // button grid — wide enough to cover weekend-only, midday-only, or more-
  // than-5-round-trip patterns that a 1-5 day grid couldn't capture. This
  // value is ROUND-TRIPS/week when topMode is Pay-Per-Ride (doubled to
  // one-way trips before it reaches buCalcAll — see renderResults()); the
  // exact same shared variable is reused as literal DAYS DRIVEN when
  // topMode is Driving, since the two never show at once. No upper bound
  // for Pay-Per-Ride: unlike a day count, a ride count has
  // no real-world ceiling (multiple trips a day, business travel around
  // the city), so tripsMax is intentionally unbounded rather than an
  // arbitrary round number. Drive's day-based question is a separate, real
  // constraint (a week only has 7 days), capped on its own below.
  tripsStep: 1,
  tripsMax: Infinity,
  driveTripsMax: 7, // a week only has 7 days to drive to campus on
  // 5 round-trips/week (2026-11 follow-up, Carl Larson feedback — raised
  // from 3): remote work isn't available to all BU employees, so a
  // near-full-time in-office commute is the more representative default
  // than a hybrid 3-day week.
  defaultTripsPerWeek: 5,

  // Temporary Commuter Rail promo: 50% off monthly passes, Zone 1A
  // excluded. Still applies to BU employees same as everyone else; BU's
  // subsidy and the promo stack (promo first, then BU's 50%).
  // `enabled: false` archives this entire feature (badge, callout,
  // countdown pill, pricing discount) without deleting any of it — the
  // single choke point is mbtaPromoIsActive() below, which this flag
  // short-circuits regardless of endDate. Flip it back to true (and
  // update discountPct/endDate/excludeZoneIds/infoUrl) to resurface this
  // promo or stand up a similar future one.
  promo: {
    enabled: false,
    discountPct: 50,
    endDate: "2026-11-30",
    excludeZoneIds: ["cr-zone-1a"],
    infoUrl: "https://www.mbta.com/fares/commuter-rail-summer-promotions",
  },

  // MBTA's Express Bus fare pilot: Express fares eliminated, every bus
  // route now charges the Local Bus rate. Six months from its 2026-09-01
  // start, per MBTA (mbta.com/FallFarePilots doesn't itself publish an
  // end date, so this is computed from the stated pilot length, not
  // quoted directly from MBTA). Same `enabled` choke-point pattern as
  // the Commuter Rail promo above.
  busPilot: {
    enabled: true,
    startDate: "2026-09-01",
    endDate: "2027-03-01",
    infoUrl: "https://www.mbta.com/FallFarePilots",
  },

  // First two entries are the Subway & Bus tier choices (pop-out pills).
  // Everything else is Commuter Rail, shown only when that route is
  // selected. No Interzone entries — BU's own benefits page and the
  // station dataset both only cover the 11 standard zones (1A, 1-10).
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

    // Ferry: one-way and monthly prices re-confirmed live on
    // mbta.com/fares/ferry-fares and mbta.com/fares/reduced (2026-11).
    // MBTA fare-integrates ferry monthly passes with the equivalent
    // Commuter Rail zone where one exists, which is exactly why Inner
    // Harbor's/Winthrop-Quincy's/Lynn's prices below match cr-zone-1a/
    // cr-zone-1/cr-zone-2 above dollar-for-dollar (not a coincidence) —
    // their Reduced Fare prices are reused from those confirmed zones
    // for the same reason, including Inner Harbor's reduced MONTHLY
    // ($30, confirmed, not estimated — it fare-integrates with zone 1A
    // same as the other two). Hingham/Hull has no CR-zone equivalent;
    // both its regular AND reduced prices are now directly confirmed on
    // mbta.com (2026-11 re-check corrected monthlyPrice from a stale
    // $329 to the real $319, and reducedMonthlyPrice from a round-9
    // ~50%-ratio ESTIMATE of $161 to the real, now-published $164 —
    // don't re-estimate this one, it's confirmed).
    { id: "ferry-inner-harbor", label: "Inner Harbor Ferry", group: "ferry", oneWayFare: 2.40, monthlyPrice: 90.00, reducedOneWayFare: 1.10, reducedMonthlyPrice: 30.00 },
    { id: "ferry-winthrop-quincy", label: "Winthrop/Quincy Ferry", group: "ferry", oneWayFare: 6.50, monthlyPrice: 214.00, reducedOneWayFare: 3.25, reducedMonthlyPrice: 105.00,
      // Winthrop Landing's MBTA lot is free (mbta.com/parking/stations-
      // and-rates, 2026-11) — Quincy's own ferry-dock parking wasn't
      // separately found/verified, so this represents Winthrop's lot
      // only; flagged here the same way a shared CR station's "largest
      // lot" pick is flagged elsewhere in this file.
      parkingRate: 0.00 },
    // Lynn's FERRY terminal parking rate is NOT confirmed — the only
    // "Lynn" rows on mbta.com/parking/stations-and-rates are Commuter
    // Rail facilities (a different physical location from the ferry
    // dock), so no parkingRate is set here rather than guessing with
    // the wrong station's number. Revisit once the real ferry-terminal
    // rate is found.
    { id: "ferry-lynn", label: "Lynn Ferry", group: "ferry", oneWayFare: 7.00, monthlyPrice: 232.00, reducedOneWayFare: 3.50, reducedMonthlyPrice: 114.00 },
    // Hingham Shipyard (the Hingham/Hull route's actual ferry terminal)
    // is $2/day on mbta.com/parking/stations-and-rates (2026-11) —
    // deliberately NOT Pemberton Point/"Hull" (free with a Hull
    // resident sticker only, and not a route terminus per the user).
    { id: "ferry-hingham-hull", label: "Hingham/Hull Ferry", group: "ferry", oneWayFare: 9.75, monthlyPrice: 319.00, reducedOneWayFare: 4.85, reducedMonthlyPrice: 164.00, parkingRate: 2.00 },
  ],

  // Bluebikes membership add-on: optional, independent of transit choice,
  // folded as a flat line into both cards' monthly totals when checked.
  // $75.50+tax/year is NOT the generic retail price (that's $133.50/year,
  // this repo's bluebikes-membership-calculator's BIKE_CONFIG.
  // retailAnnualPrice) — it's BU's own discounted rate for faculty, staff,
  // and students, confirmed on bu.edu/transportation/bicycling/
  // bluebikes-discount/ (2026-10). Correction from an earlier round of
  // this file, which had used the generic retail price by mistake.
  bluebikesAnnualPrice: 75.50,
};

/* Charles River Campus: two flat daily-rate zones (not per-lot pricing —
 * every lot within a zone costs the same). Source: BU's own "Employee FLEX
 * PERMIT" zone map (2026-08), placed in the project folder. Zone 1 has a
 * cheaper weekend rate; this tool uses the weekday rate for the trips-based
 * estimate and surfaces the weekend rate as a note rather than asking for a
 * weekday/weekend trip split, which would reintroduce the same complexity
 * the trip-frequency question was just simplified away from. */
const BU_PARKING_CONFIG = {
  charlesRiver: {
    permitName: "Employee FLEX Permit",
    preTax: true,
    zones: [
      {
        id: "crc-zone-1",
        label: "Zone 1 (east of BU Bridge)",
        weekdayRate: 14.00,
        weekendRate: 10.00,
        lots: ["Lower Bridge Lot", "Upper Bridge Lot", "CAS Lot", "Warren Towers Garage", "575 Commonwealth Avenue", "Rafik B. Hariri Building Garage", "Kenmore Lot", "730/750 Commonwealth Avenue", "766 Commonwealth Avenue"],
      },
      {
        id: "crc-zone-2",
        label: "Zone 2 (west of BU Bridge + Fenway Campus)",
        weekdayRate: 10.00,
        weekendRate: 10.00,
        lots: ["Agganis Arena Garage & Lot", "Langsam Garage", "Agganis Way Lot", "Buick Street Garage & Lot", "CFA Lot", "Essex Street Garage & Lot", "890 Commonwealth Avenue", "25/55/65 Pilgrim Road (Fenway Campus)", "43 Hawes Street Lot"],
      },
    ],
  },
  // Source: Carl Larson (BU Transportation Services) email, 2026. BU's own
  // lots-and-locations page also lists a separate 710 Albany Street Garage
  // (and a 720 Harrison Avenue DOB lot open to the public) on the Medical
  // Campus — those aren't modeled here because no rate for them was ever
  // provided, not because they were deliberately excluded. Add them once a
  // rate is confirmed.
  medical: {
    locations: [
      { id: "crosstown", label: "Crosstown Garage", daily: { rate: 25.00, preTax: false }, monthly: { rate: 249.00, preTax: true } },
      { id: "610-albany", label: "610 Albany Street Garage", monthly: { rate: 181.00, preTax: true } },
    ],
  },
};

/* ------------------------------------------------------------
   2. STATIONS
   Commuter Rail station names, individual/employee mode only — a
   friendlier front end over the same zone pricing, so someone picks
   "Natick Center" instead of knowing it's "Zone 4". Employer mode keeps
   the zone-based dropdown (an employer sets a policy per zone, not per
   station). Source: station dataset the user placed in the project
   folder (Stations_April_2025). Only the station name -> zone mapping is
   used; that file's own per-station price columns are NOT used here, see
   README note in the project memory for why.
   parkingRate is each station's MBTA-published daily park-and-ride fee
   (BU separately subsidizes 50% of this, a different benefit than the
   on-campus parking modeled in Drive mode) — see buCalcStationParkingSubsidy()
   below. Sourced from the user's mbta-CR-parking-lot-rates.csv, joined to
   this station list by name (the CSV doesn't use these common names, e.g.
   "Abington Parking Lot" / stop_id place-PB-0194 -> "Abington"). Where a
   station has more than one MBTA-affiliated lot, the largest by capacity
   is used as the representative rate. Stations with no MBTA parking
   facility in that dataset keep parkingRate: null and simply never show
   the "Will you drive and park at this station?" checkbox.

   line: "fw" flags the 18 stations on the Framingham/Worcester Line
   (South Station through Worcester, confirmed against the official MBTA
   timetable, mbta.com/schedules/CR-Worcester/timetable, 2026-10). Per
   Carl Larson (BU Transportation Services): this is the only CR line
   whose riders can reach Charles River Campus directly — via Lansdowne
   or Boston Landing — without a subway/bus transfer. Every other CR
   zone's Pay-Per-Ride estimate needs an added one-way LinkPass leg (see
   buCalcAll's subwayLegIncluded parameter) to reflect that reality;
   Monthly Pass holders don't, since a CR monthly pass already includes
   unlimited subway/bus system-wide. This assumes a Charles River Campus
   destination throughout — Medical Campus commuters on the F/W line
   would actually still need a transfer, a known simplification since
   this tool's transit comparison doesn't ask which campus (only Drive
   mode does), worth revisiting if Medical Campus transit commuters
   become a focus.
   ------------------------------------------------------------ */
const BU_STATIONS = [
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

/* Rapid transit (subway/bus) park-and-ride stations, Subway & Bus route
 * only — separate from BU_STATIONS above since it's a different question
 * (no zone/fare to resolve, parking is the only thing this list is for)
 * and a different BU policy scope: per Carl Larson (BU Transportation
 * Services, 2026-10), BU's parking subsidy works with ANY BU-subsidized
 * monthly pass, not just Commuter Rail — "we want it to work for folks
 * who park at Alewife, for instance, not just CR riders." Weekday daily
 * rates confirmed live on mbta.com/parking/stations-and-rates (2026-10).
 * Limited to stations with a real flat daily rate; excludes a handful of
 * small metered/hourly-only lots (Beaconsfield, Brookline Hills, Longwood)
 * and the downtown hourly garages (North Station, South Station,
 * Haymarket) that don't fit this tool's "daily rate × days/week" model
 * and aren't realistic all-day commuter parking anyway. Where a station
 * has more than one lot, the larger-capacity garage (not a surface lot)
 * is used as the representative rate, same convention BU_STATIONS uses. */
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

function buGetRapidStation(label) {
  return MBTA_RAPID_STATIONS.find((s) => s.label === label);
}

/* ------------------------------------------------------------
   3. CALC LOGIC
   Pure functions: config + inputs in, numbers out. No DOM access.
   ------------------------------------------------------------ */

function buGetPassOption(passId) {
  return BU_CONFIG.passOptions.find((p) => p.id === passId);
}

function buGetStation(label) {
  return BU_STATIONS.find((s) => s.label === label);
}

/** Resolves whichever pass's one-way/monthly price applies right now,
 * swapping to the Reduced Fare schedule when reducedFare is true. Subway &
 * Bus has only one reduced product ($30/mo, $1.10 one-way) regardless of
 * Local Bus vs LinkPass — MBTA doesn't sell a separate reduced bus-only
 * pass — so both tiers resolve to the same reduced numbers. */
function buResolvePassPrice(pass, reducedFare) {
  if (!pass) return { oneWayFare: 0, monthlyPrice: 0 };
  if (!reducedFare) return { oneWayFare: pass.oneWayFare, monthlyPrice: pass.monthlyPrice };
  return { oneWayFare: pass.reducedOneWayFare, monthlyPrice: pass.reducedMonthlyPrice };
}

/** Total monthly pay-per-ride cost: one-way fare × one-way trips/week ×
 * weeks/month. Takes ONE-WAY trips — callers with a round-trips/week input
 * (the employee transit question) must double it before calling this. */
function buCalcPayPerRideTotal(oneWayFare, oneWayTripsPerWeek, weeksPerMonth) {
  return oneWayFare * oneWayTripsPerWeek * weeksPerMonth;
}

/** Applies BU's fixed 50% subsidy to a monthly total. No pre-tax step —
 * BU doesn't publish a separate adjustable pre-tax estimate the way Perq's
 * page does, so the subsidized price is just stated plainly. */
function buCalcBreakdown(total, subsidyPct) {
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

/** Days left until the next Edenred order deadline (the 10th of this
 * month, or next month's if today is already past the 10th) — the
 * actionable countdown for the callout, rather than the promo's own
 * end date, since the 10th is the date that actually forces a decision. */
function buEdenredDeadlineDaysLeft(today) {
  const now = today || new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  let target = new Date(year, month, 10, 23, 59, 59);
  if (now.getTime() > target.getTime()) {
    target = new Date(year, month + 1, 10, 23, 59, 59);
  }
  const ms = target.getTime() - now.getTime();
  return Math.max(0, Math.ceil(ms / 86400000));
}

function mbtaPromoApplies(config, passId, today) {
  const pass = buGetPassOption(passId);
  if (!pass || pass.group !== "rail") return false;
  if (config.promo.excludeZoneIds.includes(passId)) return false;
  return mbtaPromoIsActive(config, today);
}

/** MBTA park-and-ride cost at the selected station, for someone who drives
 * and parks there instead of walking/biking/getting dropped off. This is
 * an ADD-ON to the pass/ride cost, not a discount on it — BU's 50%
 * subsidy applies to it the same way it applies to the pass itself,
 * itemized the same two-line way (full cost, then the subsidy deducted
 * from it). Takes a rate directly rather than a station lookup, so the
 * same function serves both BU_STATIONS (Commuter Rail) and
 * MBTA_RAPID_STATIONS (Subway & Bus) — any BU-subsidized monthly pass
 * qualifies for this subsidy, not just Commuter Rail (Carl Larson, BU
 * Transportation Services, 2026-10: "we want it to work for folks who
 * park at Alewife, for instance, not just CR riders"). daysPerWeek is its
 * own direct question (0-7), not derived from the trips/week number —
 * that number is intentionally unbounded (any ride pattern, no real
 * ceiling), so dividing it to infer a day count used to produce nonsense
 * like "10 days/week". */
function buCalcStationParkingSubsidy(parkingRate, daysPerWeek) {
  if (parkingRate == null || !daysPerWeek) return null;
  const fullMonthlyCost = parkingRate * daysPerWeek * BU_CONFIG.weeksPerMonth;
  const subsidyAmt = fullMonthlyCost * 0.5;
  return { rate: parkingRate, daysPerWeek, fullMonthlyCost, subsidyAmt, netCost: fullMonthlyCost - subsidyAmt };
}

/** Bundles every derived number the employee Pay-Per-Ride vs Monthly Pass
 * comparison needs. tripsPerWeek here is in ONE-WAY units (callers with a
 * round-trips/week input must double it first — see renderResults()).
 * BU's 50% subsidy and the pre-tax savings estimate both apply ONLY to
 * Monthly Pass, never Pay-Per-Ride — confirmed by Carl Larson (BU
 * Transportation Services, 2026-10): BU does not subsidize single-ride
 * fares, so rideFinalCost is always the full (Reduced-Fare-adjusted, if
 * applicable) sticker cost with no deduction.
 *
 * includeSubwayLeg (Commuter Rail only, see BU_STATIONS' "line: 'fw'" doc
 * comment): a CR Monthly Pass already includes unlimited subway/bus
 * system-wide, but paying per-ride on CR does not — someone without an
 * F/W-line one-seat ride to Charles River Campus also pays a one-way
 * LinkPass fare (regular or reduced, matching their own Reduced Fare
 * status) to complete the trip. Added to Pay-Per-Ride only, never
 * Monthly Pass, per that same real policy difference. */
function buCalcAll(passId, tripsPerWeek, reducedFare, includeSubwayLeg) {
  const pass = buGetPassOption(passId);
  if (!pass) {
    const zeroBreakdown = buCalcBreakdown(0, BU_CONFIG.subsidyPct);
    return {
      pass: null, passBreakdown: zeroBreakdown, rideFinalCost: 0, winner: "pass", passEffectiveCost: 0,
      annualSavings: 0, promoApplies: false, promoOriginalPrice: 0,
      passRegularTotal: 0, rideRegularTotal: 0, reducedFareDiscount: 0, rideReducedFareDiscount: 0,
      preTaxSavingsAmt: 0,
    };
  }
  // "Total monthly cost" always shows the regular (non-reduced) sticker
  // price, same as it always shows the pre-promo price — Reduced Fare is
  // then its own itemized deduction, exactly like the Commuter Rail promo
  // is, rather than silently swapping the sticker price shown.
  const regular = buResolvePassPrice(pass, false);
  const resolved = reducedFare ? buResolvePassPrice(pass, true) : regular;

  const linkpass = includeSubwayLeg ? buGetPassOption("linkpass") : null;
  const subwayLegRegular = linkpass ? linkpass.oneWayFare : 0;
  const subwayLegResolved = linkpass ? (reducedFare ? linkpass.reducedOneWayFare : linkpass.oneWayFare) : 0;

  const rideRegularTotal = buCalcPayPerRideTotal(regular.oneWayFare + subwayLegRegular, tripsPerWeek, BU_CONFIG.weeksPerMonth);
  const rideReducedTotal = buCalcPayPerRideTotal(resolved.oneWayFare + subwayLegResolved, tripsPerWeek, BU_CONFIG.weeksPerMonth);
  const rideFinalCost = rideReducedTotal;

  const promoApplies = mbtaPromoApplies(BU_CONFIG, passId);
  const passPrice = promoApplies
    ? resolved.monthlyPrice * (1 - BU_CONFIG.promo.discountPct / 100)
    : resolved.monthlyPrice;

  const passBreakdown = buCalcBreakdown(passPrice, BU_CONFIG.subsidyPct);
  const preTaxSavingsAmt = passBreakdown.finalCost * (BU_CONFIG.preTaxSavingsPct / 100);
  // The headline number Monthly Pass actually competes on — per Carl
  // Larson's explicit request, pre-tax savings now reduce the same
  // final figure the subsidy does, not just an informational footnote.
  const passEffectiveCost = passBreakdown.finalCost - preTaxSavingsAmt;

  const winner = passEffectiveCost <= rideFinalCost ? "pass" : "ride";
  const monthlyDiff = Math.abs(passEffectiveCost - rideFinalCost);

  return {
    pass, passBreakdown, rideFinalCost, winner, passEffectiveCost,
    annualSavings: monthlyDiff * 12, promoApplies, promoOriginalPrice: resolved.monthlyPrice,
    passRegularTotal: regular.monthlyPrice,
    rideRegularTotal,
    reducedFareDiscount: regular.monthlyPrice - resolved.monthlyPrice,
    rideReducedFareDiscount: rideRegularTotal - rideReducedTotal,
    preTaxSavingsAmt,
  };
}

/** Driving-to-campus monthly estimate. For daily-rate products (Charles
 * River zones, Medical Crosstown daily), multiplies by the number of days
 * a week someone drives in. Flat monthly permits ignore trip frequency
 * entirely — a permit costs the same whether you drive 2 days or 5. */
function buCalcParking(selection, daysPerWeek) {
  if (!selection) return null;
  if (selection.rateType === "monthly") {
    return { label: selection.label, monthlyCost: selection.rate, preTax: selection.preTax, isFlat: true, rate: selection.rate, daysPerWeek: null };
  }
  return { label: selection.label, monthlyCost: selection.rate * daysPerWeek * BU_CONFIG.weeksPerMonth, preTax: selection.preTax, isFlat: false, rate: selection.rate, daysPerWeek };
}

/* ------------------------------------------------------------
   4. UI / RENDER
   ------------------------------------------------------------ */

function buInitCalculator(rootEl) {
  // Carl Larson's whiteboard restructure (2026-11): Step 1 asks whether
  // someone currently pays per ride or drives (topMode); Step 2 asks which
  // mode (mode) regardless of topMode's answer — it's the fare basis when
  // paying per ride, and the BU-subsidized comparison pass when driving.
  // One shared mode picker instead of a second one buried in a result card.
  let topMode = "pay-per-ride"; // "pay-per-ride" | "driving" — Step 1
  let mode = "subway"; // "subway" | "rail" | "ferry" — Step 2
  let passTier = "linkpass"; // "local-bus" | "linkpass" — Subway & Bus sub-choice
  let ferryRouteId = "ferry-winthrop-quincy"; // Ferry sub-choice
  let reducedFare = false;
  let tripsPerWeek = BU_CONFIG.defaultTripsPerWeek; // round-trips/week (pay-per-ride) or days/week (driving) — see BU_CONFIG.tripsStep comment
  let campus = "charles-river"; // "charles-river" | "medical", Driving only
  let crcZoneId = "crc-zone-1";
  let medicalLocationId = "crosstown";
  let medicalDaily = false; // only meaningful when medicalLocationId === "crosstown"
  let stationParking = false; // Commuter Rail only — "Will you drive and park at this station?"
  let stationParkingDays = 3; // capped at parkRideDaysCap() — see clampParkingDaysToTrips()
  let rapidStationParking = false; // Subway & Bus only — same question, MBTA_RAPID_STATIONS instead of BU_STATIONS
  let rapidStationParkingDays = 3; // capped at parkRideDaysCap() — see clampParkingDaysToTrips()
  let ferryParking = false; // Ferry only — same question, keyed off the route's own parkingRate (no station search needed)
  let ferryParkingDays = 3; // capped at parkRideDaysCap() — see clampParkingDaysToTrips()
  let bluebikesAdded = false; // optional Bluebikes membership add-on, folded into both cards

  // ---- True one-step-at-a-time pagination (2026-11, "I want to see each
  // step replace the one before it" follow-up) — supersedes the earlier
  // "everything confirmed so far stays stacked" reveal. Only the step
  // named by WIZARD_STEPS[currentStepIndex] is ever visible; Back/
  // Continue move between them (see advanceStep()/goBackStep()/
  // renderWizardStep() further down). Button-grid steps (topMode, mode,
  // the subway tier or ferry route pick) are a single unambiguous click,
  // so that click both answers the step AND advances past it; a default-
  // active button still needs an actual click before it counts, so these
  // flags start false and are set true only inside a real click handler,
  // never by the default alone. They never reset back to false — going
  // Back and changing an earlier answer updates content, it doesn't
  // un-confirm anything. Non-button steps (the frequency stepper, the
  // park-ride/Reduced Fare/Bluebikes checkboxes) have no flag at all and
  // use an explicit Continue button instead, since there's no single
  // click to hang "I'm done with this one" off of; the Commuter Rail
  // combobox is the one exception that's checked live (station resolved
  // or not) rather than flagged, since typing is itself an action with
  // no pre-existing default to need confirming. ----
  let topModeConfirmed = false;
  let modeConfirmed = false;
  let subwayTierConfirmed = false;
  let ferryRouteConfirmed = false;

  // "freq" is no longer its own step (2026-11) — the frequency stepper
  // now rides along on the SAME page as "topmode" (conditionally shown
  // once a topMode choice is made), so a real trips-per-week value is
  // already available by the time "driving"'s garage/zone or "mode"'s
  // pass/station is picked, letting the breadcrumb's running estimate
  // compute a real number right then instead of waiting for a further
  // separate frequency page.
  // "subquestion" is gone as its own step (2026-11 follow-up) — the
  // mode's sub-choice (Bus/Link pills, station input, or ferry routes)
  // now rides along on the SAME page as picking the mode itself, for
  // further compactness. Park-and-ride, previously bundled onto that
  // same sub-choice page, moves to its OWN dedicated "parkride" page in
  // exchange — applies only for Subway & Bus and Commuter Rail (see
  // wizardStepApplies(), which also skips it for a rail station with no
  // MBTA parking lot); Ferry has no block yet (no parking-lot data).
  const WIZARD_STEPS = ["topmode", "driving", "mode", "parkride", "reduced", "results"];
  let currentStepIndex = 0;

  /** Sets an element's display, and — if it's newly becoming visible
   * (was hidden a moment ago, now shown) — plays a short fade/slide-in
   * animation once via the .abc-farecalc-reveal class (see
   * calculator.css for the keyframes). This is the "semi-pagination"
   * feel asked for (2026-11): each step visibly arrives as it becomes
   * relevant, without removing the sensible defaults that let every
   * card show an instant ballpark estimate from first render — every
   * step is still technically "answered" by its default the moment
   * it appears, this just makes that appearance a real visual event
   * instead of silently popping into place. Tracked via a data
   * attribute rather than reading style.display back, since the
   * attribute is cheap and exact where a style/computed-style read
   * would force a layout. Re-entrant: calling this every render with
   * the same visible=true does nothing after the first time. */
  function setStepVisible(el, visible, display) {
    if (!el) return;
    const wasVisible = el.dataset.abcRevealed === "1";
    el.style.display = visible ? (display || "") : "none";
    if (visible && !wasVisible) {
      el.classList.remove("abc-farecalc-reveal");
      void el.offsetWidth; // restart the animation even if it's mid-run from a rapid toggle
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
  const printSummaryList = rootEl.querySelector("[data-abc-print-summary-list]");
  const cardsEl = rootEl.querySelector(".abc-farecalc-cards");
  const railZoneField = rootEl.querySelector("[data-abc-rail-zone-field]");
  const subwayTierField = rootEl.querySelector("[data-abc-subway-tier-field]");
  const ferryRouteField = rootEl.querySelector("[data-abc-ferry-route-field]");
  const driveFields = rootEl.querySelector("[data-abc-drive-fields]");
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

  const promoActive = mbtaPromoIsActive(BU_CONFIG);
  const promoBadge = rootEl.querySelector("[data-abc-promo-badge]");
  if (promoBadge) promoBadge.style.display = promoActive ? "" : "none";

  // Static (doesn't depend on any answer), so set once here rather than
  // every render() — computed from BU_CONFIG.bluebikesAnnualPrice so the
  // question text can't drift out of sync if that price ever changes.
  const bluebikesPriceEl = rootEl.querySelector("[data-abc-bluebikes-price]");
  if (bluebikesPriceEl) bluebikesPriceEl.textContent = abcFormatCurrencyWhole(BU_CONFIG.bluebikesAnnualPrice / 12);

  function updatePromoUI() {
    const callout = rootEl.querySelector("[data-abc-promo-callout]");
    if (!callout) return;
    // Rail's station input (where picking a zone actually happens) now
    // lives on the "mode" step, not a separate "subquestion" step
    // (2026-11 follow-up) — this callout follows it there.
    const onModeStep = WIZARD_STEPS[currentStepIndex] === "mode";
    const applies = onModeStep && promoActive && mode === "rail" && !BU_CONFIG.promo.excludeZoneIds.includes(currentPassId());
    setStepVisible(callout, applies, "block");
    if (applies) {
      const days = buEdenredDeadlineDaysLeft();
      rootEl.querySelector("[data-abc-promo-days]").textContent = `${days} day${days === 1 ? "" : "s"} left to order`;
    }
  }

  // ---- Express Bus fare pilot: collapsed into a lightbulb icon beside
  // the title (2026-11, "calm and clean" direction) rather than a
  // full-width banner. The icon itself is gated purely on whether the
  // pilot is still running; the message panel underneath it is a
  // separate open/closed state the user controls (click to open, the
  // X or clicking outside to close) — relevant everywhere regardless of
  // which mode/topMode is selected, so neither gate depends on those. ----
  const busPilotToggle = rootEl.querySelector("[data-abc-bus-pilot-toggle]");
  const busPilotPanel = rootEl.querySelector("[data-abc-bus-pilot-callout]");
  const busPilotClose = rootEl.querySelector("[data-abc-bus-pilot-close]");
  let busPilotOpen = false;

  function updateBusPilotUI() {
    if (!busPilotToggle || !busPilotPanel) return;
    const applies = mbtaBusPilotIsActive(BU_CONFIG);
    busPilotToggle.style.display = applies ? "flex" : "none";
    if (!applies) busPilotOpen = false;
    busPilotPanel.style.display = applies && busPilotOpen ? "block" : "none";
    busPilotToggle.setAttribute("aria-expanded", busPilotOpen ? "true" : "false");
    if (applies) {
      const days = mbtaBusPilotDaysLeft(BU_CONFIG);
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
  // Click-outside-to-close: only wires up when the panel is actually
  // open, so it never fights the toggle button's own click (which also
  // bubbles to document, but by the time this fires busPilotOpen/the
  // display style already reflect the NEW state from the handler above).
  document.addEventListener("click", (e) => {
    if (!busPilotOpen || !busPilotPanel) return;
    if (busPilotPanel.contains(e.target) || e.target === busPilotToggle || (busPilotToggle && busPilotToggle.contains(e.target))) return;
    busPilotOpen = false;
    updateBusPilotUI();
  });

  // ---- Per-question hint lightbulbs (2026-11): same open/close
  // mechanics as the title's "Did you know?" bulb above, generalized
  // to however many [data-abc-hint] wrappers exist in the page — each
  // one gets its own independent open state via its own closure, so
  // opening one never affects any other. Replaces the plain gray
  // .abc-field-hint caption text everywhere it used to appear. ----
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

  // ---- "Touched" tracking for choice-grid defaults (2026-11): a
  // default selection (LinkPass, "No", Subway & Bus, etc.) still feeds
  // the math immediately, same cascade-default philosophy this tool has
  // always used, but no longer PAINTS as mint-chosen until its own
  // grid has actually been clicked — a fresh page (or one just reset)
  // shouldn't look like it already has answers nobody gave it. One
  // delegated listener marks the clicked grid (not the whole tool at
  // once), which calculator.css's `.abc-choice-grid[data-abc-touched]`
  // selectors key off of; renderBreadcrumb() reads the same attribute
  // so a chip's value only appears once its own on-page grid agrees. */
  // Capture phase (not bubble): each button's OWN click handler calls
  // render()/renderBreadcrumb() synchronously as part of the same
  // click, and that handler runs in the bubble phase once the event
  // reaches the button — a bubble-phase listener here would still fire
  // AFTER that render() call, one click too late. Capture fires on the
  // way down, before the button's own handler, so data-abc-touched is
  // already set by the time anything reads it this same click.
  rootEl.addEventListener("click", (e) => {
    const grid = e.target.closest(".abc-choice-grid");
    if (grid) grid.dataset.abcTouched = "1";
  }, true);

  /** Whether the .abc-choice-grid containing the button matched by
   * `buttonSelector` has been clicked yet — walks up from the button
   * rather than guessing a grid selector directly, so it stays correct
   * regardless of how many choice-grids share a field-group (e.g.
   * Reduced Fare and Bluebikes are two separate grids one page apart). */
  function gridTouchedFor(buttonSelector) {
    const btn = rootEl.querySelector(buttonSelector);
    const grid = btn ? btn.closest(".abc-choice-grid") : null;
    return !!(grid && grid.dataset.abcTouched === "1");
  }

  // ---- Ferry route pop-out (Winthrop/Quincy / Lynn / Hingham/Hull) ----
  const ferryRouteButtons = rootEl.querySelectorAll("[data-abc-ferry-route-select]");
  ferryRouteButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      ferryRouteId = btn.dataset.abcFerryRouteSelect;
      ferryRouteConfirmed = true;
      ferryRouteButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      // No advanceStep() here (2026-11 follow-up) — ferry's route pick
      // now rides along on the same page as the mode picker itself, so
      // this click just unlocks Continue rather than moving on by itself.
      renderWizardStep();
      render();
    });
  });

  // ---- Bluebikes membership add-on: a real opt-in checkbox again
  // (2026-11 follow-up, Carl Larson feedback — reverses the prior
  // Yes/No-pill-pair pass) — unchecked is both the honest default AND
  // visually obvious as "skip this," so there's nothing to click to move
  // on if you don't want it. ----
  const bluebikesCheckbox = rootEl.querySelector("[data-abc-bluebikes-select]");
  if (bluebikesCheckbox) {
    bluebikesCheckbox.addEventListener("change", () => {
      bluebikesAdded = bluebikesCheckbox.checked;
      render();
    });
  }

  /** W3C ARIA "combobox with list autocomplete" pattern — the documented
   * accessible way to build a type-ahead search field with a popup list
   * (https://www.w3.org/WAI/ARIA/apg/patterns/combobox/), not a bespoke
   * invention. Used instead of a native <input list> datalist because a
   * datalist's suggestion popup is drawn entirely by the browser/OS, so
   * this tool has no real styling control over it — on at least one real
   * Windows/Chrome combination that showed up as unreadable white-on-
   * white text while scrolling through it. This listbox is a plain <ul>
   * this file fully owns, so that class of bug can't happen regardless of
   * OS or browser. onChange(value) fires on every value change (typed or
   * selected), same as the old datalist's plain "input" listener did, so
   * callers don't need to know which widget is underneath. stationList
   * defaults to BU_STATIONS (Commuter Rail); the rapid-transit parking
   * combobox passes MBTA_RAPID_STATIONS instead. */
  function initStationCombobox(input, listbox, onChange, stationList) {
    if (!input || !listbox) return;
    const stations = stationList || BU_STATIONS;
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
        // mousedown (not click) + preventDefault so the input never
        // blurs before the selection is handled — the classic listbox
        // race condition, and also directly what makes the station field
        // visibly "done" the instant you click rather than leaving the
        // cursor blinking in a focused-but-ambiguous state.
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

  // ---- Station picker: resolves to a zone under the hood via the
  // combobox above. ----
  const stationInput = rootEl.querySelector("[data-abc-station-input]");
  const stationListbox = rootEl.querySelector("[data-abc-station-listbox]");
  initStationCombobox(stationInput, stationListbox, () => { renderWizardStep(); render(); });

  function currentStationLabel() {
    return stationInput ? stationInput.value.trim() : "";
  }

  /** Whether `mode`'s own sub-choice (tier pills / typed station / ferry
   * route) has actually been resolved — the same per-mode rule
   * `continueBtn.disabled` already uses to gate advancing off the "mode"
   * step, factored out so renderBreadcrumb()'s estimate gating can reuse
   * it exactly instead of keeping a second, looser copy. Needed because
   * `modeConfirmed` alone only means "the top-level Subway/Rail/Ferry
   * button was clicked" — it says nothing about whether the SPECIFIC
   * bus-vs-link tier or ferry route is a real pick or still just sitting
   * on its default (2026-11 bug fix: Subway & Bus and Ferry both have a
   * pre-selected default sub-choice, so clicking just the top-level mode
   * button was enough to "preload" a real dollar figure in the estimate
   * bubble from that still-unconfirmed default — Commuter Rail never hit
   * this, since its station combobox starts empty with no default to
   * leak). */
  function modeSubChoiceConfirmed() {
    if (mode === "subway") return subwayTierConfirmed;
    if (mode === "rail") return !!buGetStation(currentStationLabel());
    if (mode === "ferry") return ferryRouteConfirmed;
    return false;
  }

  /** Resolves the Commuter Rail pass id from the selected station, when
   * one matches a real station; otherwise unresolved (nothing priced yet). */
  function employeeRailPassId() {
    const station = buGetStation(currentStationLabel());
    return station ? station.zoneId : "";
  }

  // ---- Station parking Yes/No pair + its own direct "how many days a
  // week" question: only shown for a station that actually has an MBTA
  // park-and-ride lot — nested inside [data-abc-rail-zone-field] now
  // (2026-11: rides along on the same page as "which station," not a
  // separate step), so it's automatically hidden whenever that field
  // is (wrong mode, wrong wizard step) without needing its own check.
  // Reset to "No" whenever the station itself stops having parking —
  // the same "don't let a hidden control silently keep affecting the
  // price" rule the rest of this tool follows. The days question only
  // appears once "Yes" is picked; its max is capped by parkRideDaysCap()
  // (see clampParkingDaysToTrips()) since you can't park-and-ride more
  // days a week than you actually make the trip. ----
  const stationParkingField = rootEl.querySelector("[data-abc-station-parking-field]");
  const stationParkingButtons = rootEl.querySelectorAll("[data-abc-station-parking-select]");
  const stationParkingDaysField = rootEl.querySelector("[data-abc-station-parking-days-field]");

  // Now a top-level field-group on its own "parkride" page (2026-11
  // follow-up — was nested inside the rail station field, riding along
  // on the sub-choice page). Promoted out of that nesting, so its own
  // visibility must explicitly check the current step too — nothing
  // else hides it now. The reset-to-"No" below stays keyed on
  // hasParking alone (not the step), so a stale "Yes" clears the
  // instant the eligibility itself changes, even before ever visiting
  // this page.
  function updateStationParkingFieldVisibility() {
    if (!stationParkingField) return;
    const station = mode === "rail" ? buGetStation(currentStationLabel()) : null;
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

  const stationParkingDaysStepper = initStepper(
    "data-abc-station-parking-days-stepper", 1, () => stationParkingDays, (v) => { stationParkingDays = v; }, 1,
    parkRideDaysCap
  );

  // ---- Rapid-transit (Subway & Bus) park-and-ride: same BU parking
  // subsidy, same two-line itemization, but MBTA_RAPID_STATIONS instead
  // of BU_STATIONS, and no fare to resolve (Local Bus/LinkPass pricing
  // doesn't depend on which station you park at). Its own top-level
  // field-group on the dedicated "parkride" page (2026-11 follow-up —
  // was nested inside the subway tier field, riding along on the
  // sub-choice page before mode+sub-choice were merged onto one page
  // of their own), independent of which tier is picked. ----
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

  const rapidStationParkingDaysStepper = initStepper(
    "data-abc-rapid-station-parking-days-stepper", 1, () => rapidStationParkingDays, (v) => { rapidStationParkingDays = v; }, 1,
    parkRideDaysCap
  );

  // ---- Ferry park-and-ride (2026-11): same BU parking subsidy, same
  // two-line itemization, but keyed off the FERRY ROUTE's own
  // parkingRate directly (no station search needed — the route itself
  // already determines the one terminal, unlike Subway & Bus/Commuter
  // Rail which have many possible stations). Only shown when the
  // current route actually has a confirmed rate (Winthrop/Quincy,
  // Hingham/Hull) — see wizardStepApplies("parkride") for Lynn/Inner
  // Harbor's exclusion. ----
  const ferryParkingField = rootEl.querySelector("[data-abc-ferry-parking-field]");
  const ferryParkingButtons = rootEl.querySelectorAll("[data-abc-ferry-parking-select]");
  const ferryParkingDaysField = rootEl.querySelector("[data-abc-ferry-parking-days-field]");

  function updateFerryParkingFieldVisibility() {
    if (!ferryParkingField) return;
    const route = buGetPassOption(ferryRouteId);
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

  const ferryParkingDaysStepper = initStepper(
    "data-abc-ferry-parking-days-stepper", 1, () => ferryParkingDays, (v) => { ferryParkingDays = v; }, 1,
    parkRideDaysCap
  );

  /** Max days/week you could plausibly need to drive-and-park at a
   * station. Driving's own trips field is already a direct day count
   * (0-7), used as-is. Pay-Per-Ride's is round-trips/week, which doesn't
   * map 1:1 to days — per the user's explicit call, each park-and-ride
   * day is assumed to cover up to 2 round-trips, rounded up (e.g. 3
   * round-trips -> a 2-day cap, 4 round-trips -> a 2-day cap). */
  function parkRideDaysCap() {
    return topMode === "driving" ? Math.min(7, tripsPerWeek) : Math.min(7, Math.ceil(tripsPerWeek / 2));
  }

  /** Keeps both park-and-ride days steppers from outliving the cap above —
   * you can't park-and-ride more days a week than parkRideDaysCap() allows.
   * Called whenever tripsPerWeek or topMode changes, from any of their
   * entry points (the trips stepper itself, or the topMode switch forcing
   * tripsPerWeek down to BU_CONFIG.driveTripsMax). */
  function clampParkingDaysToTrips() {
    const cap = parkRideDaysCap();
    if (stationParkingDays > cap) stationParkingDays = Math.max(1, cap);
    if (rapidStationParkingDays > cap) rapidStationParkingDays = Math.max(1, cap);
    if (ferryParkingDays > cap) ferryParkingDays = Math.max(1, cap);
    // Repaint unconditionally, not just when a value actually got clamped —
    // otherwise each stepper's own `max` attribute (and native spinner/
    // validity state) can go stale when the cap only RISES, since nothing
    // else touches these two steppers in that case.
    if (stationParkingDaysStepper) stationParkingDaysStepper.repaint();
    if (rapidStationParkingDaysStepper) rapidStationParkingDaysStepper.repaint();
    if (ferryParkingDaysStepper) ferryParkingDaysStepper.repaint();
  }

  function currentPassId() {
    if (mode === "subway") return passTier;
    if (mode === "ferry") return ferryRouteId;
    return employeeRailPassId();
  }

  // ---- Subway & Bus pass-tier pop-out (Local Bus / LinkPass) ----
  const tierButtons = rootEl.querySelectorAll("[data-abc-pass-tier-select]");
  tierButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      passTier = btn.dataset.abcPassTierSelect;
      subwayTierConfirmed = true;
      tierButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      // No advanceStep() here — this page's own mode pick already needs
      // an explicit Continue (see the "Wizard chrome" comment in
      // renderWizardStep()), since mode+sub-choice are bundled onto one
      // page (2026-11 follow-up); picking a tier just unlocks it.
      renderWizardStep();
      render();
    });
  });

  // ---- Reduced Fare: applies across Subway & Bus, Commuter Rail, and
  // Ferry alike (MBTA's reduced program spans all of them), and feeds
  // Card 1 (the BU-subsidized pass) regardless of topMode, since
  // Driving still needs Reduced Fare to price the pass it's compared
  // against. A real opt-in checkbox again (2026-11 follow-up, Carl
  // Larson feedback — same reasoning as the Bluebikes checkbox above),
  // always on the "reduced" step. Subway & Bus resolves to the same $30
  // reduced product regardless of which tier pill was picked (MBTA
  // doesn't sell a separate reduced bus-only pass), but that pick stays
  // fully independent of this one either way. ----
  const reducedFareCheckbox = rootEl.querySelector("[data-abc-reduced-fare-select]");
  if (reducedFareCheckbox) {
    reducedFareCheckbox.addEventListener("change", () => {
      reducedFare = reducedFareCheckbox.checked;
      render();
    });
  }

  // ---- Drive mode: campus -> lot/garage fields ----
  const campusButtons = rootEl.querySelectorAll("[data-abc-campus-select]");
  const crcZoneButtons = rootEl.querySelectorAll("[data-abc-crc-zone-select]");
  const medicalLocationButtons = rootEl.querySelectorAll("[data-abc-medical-location-select]");
  const medicalDailyField = rootEl.querySelector("[data-abc-medical-daily-field]");
  const medicalDailyButtons = rootEl.querySelectorAll("[data-abc-medical-daily-select]");
  const crcFields = rootEl.querySelector("[data-abc-crc-fields]");
  const medicalFields = rootEl.querySelector("[data-abc-medical-fields]");

  campusButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      campus = btn.dataset.abcCampusSelect;
      campusButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      if (crcFields) crcFields.style.display = campus === "charles-river" ? "block" : "none";
      if (medicalFields) medicalFields.style.display = campus === "medical" ? "block" : "none";
      render();
    });
  });

  crcZoneButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      crcZoneId = btn.dataset.abcCrcZoneSelect;
      crcZoneButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      render();
    });
  });

  /** Only Crosstown Garage has both a daily and a monthly rate; 610 Albany
   * only has the monthly permit, so the daily/monthly checkbox only makes
   * sense (and only shows) when Crosstown is the selected location. */
  function updateMedicalDailyFieldVisibility() {
    if (!medicalDailyField) return;
    const location = BU_PARKING_CONFIG.medical.locations.find((l) => l.id === medicalLocationId);
    const hasDailyOption = !!(location && location.daily);
    // Gated on an explicit click, not just the default value (2026-11
    // fix) — Crosstown is the pre-selected garage, so without this the
    // daily-vs-monthly question appeared immediately on page load, even
    // though it's irrelevant to a 610 Albany parker who never actually
    // chose Crosstown.
    const touched = gridTouchedFor("[data-abc-medical-location-select]");
    setStepVisible(medicalDailyField, hasDailyOption && touched, "block");
    if (!hasDailyOption) {
      medicalDaily = false;
      medicalDailyButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcMedicalDailySelect === "monthly"));
    }
  }

  medicalLocationButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      medicalLocationId = btn.dataset.abcMedicalLocationSelect;
      medicalLocationButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      updateMedicalDailyFieldVisibility();
      render();
    });
  });

  medicalDailyButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      medicalDaily = btn.dataset.abcMedicalDailySelect === "daily";
      medicalDailyButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      render();
    });
  });
  updateMedicalDailyFieldVisibility();

  function wizardStepApplies(id) {
    if (id === "driving") return topMode === "driving";
    if (id === "parkride") {
      if (mode === "subway") return true; // MBTA_RAPID_STATIONS only lists stations that already have real parking data
      if (mode === "rail") {
        const station = buGetStation(currentStationLabel());
        return !!(station && station.parkingRate != null);
      }
      if (mode === "ferry") {
        const route = buGetPassOption(ferryRouteId);
        return !!(route && route.parkingRate != null); // only Winthrop/Quincy and Hingham/Hull have a confirmed rate
      }
      return false;
    }
    return true; // topmode, mode, reduced, results always apply once reached
  }

  function clampStepIndex(i) {
    return Math.max(0, Math.min(WIZARD_STEPS.length - 1, i));
  }

  /** Walks from fromIndex in `direction` (+1/-1), skipping any step
   * whose wizardStepApplies() is currently false — e.g. "driving" when
   * Pay-Per-Ride, or "parkride" for Ferry — in either direction, so
   * Back and Continue land on the same set of real steps. */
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

  /** Short label/value for one breadcrumb chip. A button-grid piece
   * only shows its real value once gridTouchedFor() says that specific
   * grid has actually been clicked — same "don't paint a default as if
   * it were chosen" rule the buttons themselves now follow (2026-11),
   * so the breadcrumb can never show an answer the page itself doesn't
   * yet visually show as picked. The frequency stepper (folded into
   * the "topmode" chip, not a step of its own) is the one exception —
   * no button grid, no concept of "unclicked," so its current number is
   * always the real live value once topmode itself is touched, same
   * cascade-default philosophy this tool has always used for non-
   * button inputs. */
  function breadcrumbStepInfo(stepId) {
    switch (stepId) {
      case "topmode": {
        // Kept deliberately bare (2026-11, "keep simple" ask) — just
        // "Transit"/"Drive", no frequency detail folded in anymore; the
        // full sentence and the day count are both still visible on the
        // page itself, the chip is just a compact breadcrumb now.
        const touched = gridTouchedFor("[data-abc-top-mode-select]");
        return { label: "Get to campus", value: touched ? (topMode === "driving" ? "Drive" : "Transit") : "—" };
      }
      case "driving": {
        // Gated on the zone/garage grid alone, NOT campus (2026-11 fix —
        // this briefly also accepted the campus grid being touched
        // instead, so clicking "Charles River Campus" (already the
        // default, nothing new chosen) was enough to show a real zone's
        // price before any zone was actually picked; same bug for
        // Medical Campus + 610 Albany, which has no daily/monthly
        // sub-question to catch it either). The campus pick only tells
        // you WHICH zone/garage grid is showing, never a price by
        // itself — only the zone/garage grid touched actually resolves
        // one. Clicking a zone/garage directly, skipping the already-
        // correct-default campus button, still works fine (that's the
        // ONLY grid this checks now).
        if (campus === "charles-river") {
          if (!gridTouchedFor("[data-abc-crc-zone-select]")) return { label: "Parking", value: "—" };
          const zone = currentCrcZone();
          return { label: "Parking", value: zone ? `CRC, ${zone.label.replace(/ \(.*\)$/, "")}` : "—" };
        }
        if (!gridTouchedFor("[data-abc-medical-location-select]")) return { label: "Parking", value: "—" };
        const location = currentMedicalLocation();
        // "Street" -> "St." for this compact chip only (2026-11 ask) —
        // the full question/garage picker elsewhere keeps the real name.
        return { label: "Parking", value: location ? location.label.replace(/\bStreet\b/g, "St.") : "—" };
      }
      case "mode": {
        // Kept deliberately bare (2026-11, "keep simple" ask) — just the
        // mode category ("Commuter Rail", not "Commuter Rail · South
        // Station"); the sub-choice itself is still fully visible on the
        // page, this chip no longer repeats it.
        const touched = gridTouchedFor("[data-abc-mode-select]");
        return { label: "Mode", value: touched ? { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode] : "—" };
      }
      case "parkride": {
        // Kept deliberately bare (2026-11, same "keep simple" ask as
        // the other chips) — just Yes/No, no station name, even though
        // one exists here (unlike the Mode chip's rail case, where a
        // resolved station IS the whole answer, there's nothing simpler
        // to fall back to).
        if (mode === "subway") {
          if (!gridTouchedFor("[data-abc-rapid-station-parking-select]")) return { label: "Park & Ride", value: "—" };
          return { label: "Park & Ride", value: rapidStationParking ? "Yes" : "No" };
        }
        if (mode === "rail") {
          if (!gridTouchedFor("[data-abc-station-parking-select]")) return { label: "Park & Ride", value: "—" };
          return { label: "Park & Ride", value: stationParking ? "Yes" : "No" };
        }
        // Ferry — only reachable at all when wizardStepApplies() already
        // confirmed the route has a real parkingRate (Winthrop/Quincy or
        // Hingham/Hull); Lynn/Inner Harbor skip this step entirely.
        if (!gridTouchedFor("[data-abc-ferry-parking-select]")) return { label: "Park & Ride", value: "—" };
        return { label: "Park & Ride", value: ferryParking ? "Yes" : "No" };
      }
      case "reduced": {
        // No "touched" gating here (2026-11 follow-up) — now that both
        // are real checkboxes, unchecked IS the honest, unambiguous
        // value from first render onward, unlike a pre-active "No"
        // button, which needed its own click before the chip could
        // trust it as a real answer rather than a leftover default.
        // Bluebikes first, Reduced Fare second (2026-11 follow-up, Carl
        // Larson catch) — matches the actual on-page checkbox order
        // (index.html: Bluebikes checkbox, then Reduced Fare nested
        // below it); this chip had them reversed, a leftover from when
        // Reduced Fare was built before Bluebikes in an earlier round.
        return { label: "Add-ons", value: `${bluebikesAdded ? "Yes" : "No"} · ${reducedFare ? "Yes" : "No"}` };
      }
      default:
        return null;
    }
  }

  /** Rebuilds the breadcrumb strip: one chip per step on the CURRENT
   * path (skipping ones wizardStepApplies() rules out, e.g. "driving"
   * while Pay-Per-Ride), the bus icon's position along the track, and
   * the running cost estimate. Called from both renderWizardStep()
   * (step changed) and render() (an answer changed) — cheap, and
   * idempotent either way. */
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

    // Bus aligns to the LEADING edge of the current chip (not a
    // generic index/count percentage) — measured from the actual
    // rendered chips, so it lands precisely at "the start of this
    // chip" regardless of how wide any chip's text makes it (2026-11,
    // "should jump to the beginning of the next bubble, not the end").
    // On Results (no chip of its own), it rides past the last chip's
    // right edge instead, since there's nowhere further to align to.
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

    // ---- Running estimate: BOTH sides of the comparison, each read
    // straight from its own ALREADY-PAINTED, already-correctly-rounded
    // card total in the DOM — renderResults() keeps [data-abc-pass-final]/
    // [data-abc-ride-final]/[data-abc-drive-total] up to date on every
    // render() call regardless of which step is current — rather than
    // recomputing either dollar amount independently. A prior version
    // recomputed from raw numbers and rounded the exact sum once at the
    // very end, while every card itself rounds each line individually and
    // sums the ALREADY-ROUNDED pieces (the "round each line, let the final
    // equal exactly what's printed above it" waterfall every card in this
    // tool follows) — the two methods can land a dollar apart on an
    // unlucky split (2026-11 bug fix: found via a live $17 breadcrumb vs.
    // $16 card mismatch). Reading the same text the card already shows
    // makes that kind of divergence structurally impossible, not just
    // unlikely, and needs no "keep these two calcs in sync" upkeep.
    // Which two sides, and their labels (2026-11 follow-up — replaces the
    // single "Net cost so far" number, since a lone net figure couldn't
    // show which mode it was even comparing against): Pay-Per-Ride always
    // compares the BU Pass to paying per ride; Driving compares Driving to
    // whichever transit mode was picked as the stand-in (dynamic label,
    // since that mode is a choice, not a fixed thing to pay per ride
    // against). $0 / a placeholder sublabel until the relevant side's own
    // page is actually answered, same gating as the old single number. ----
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
        // "Transit" until a specific mode is picked (2026-11 — "Comparison"
        // read as unclear jargon); once modeConfirmed, the branch above
        // swaps this to the real mode name (Subway & Bus/Commuter Rail/
        // Ferry), which is the label the user actually prefers once it's
        // known.
        estimateLabel2.textContent = "Transit";
        estimateAmt2.textContent = zero;
      }
    } else {
      estimateLabel1.textContent = "BU Pass";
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

    // Highlight whichever side is currently cheaper (2026-11 follow-up —
    // "I want the mint green bubble to be the equivalent to the white
    // toggle part [of an iPhone settings toggle], and the background to
    // be the current duller gray"): the track (the bubble itself) is
    // always that gray now — see its own CSS rule — and a mint-green
    // "knob" SLIDES (via CSS transition on left/width) to fill whichever
    // side is cheaper, full bleed to that side's own edge of the track,
    // rounded only on the outer end to match the track's own cap. Same
    // sliding-indicator idea as the breadcrumb's own bus icon elsewhere
    // in this file. Only applied once BOTH sides are actually ready (not
    // a placeholder $0 — a not-yet-computed side would otherwise always
    // look "cheaper" than a real number next to it) and never on an
    // exact tie (nobody wins a tie, so the knob just stays hidden, same
    // as the not-yet-comparable state — both sides read as plain dark
    // ink on the gray track either way, no separate "neutral" styling
    // needed). Parses the already-rounded DISPLAY text back into a
    // number purely to compare the two — not a recompute, no drift risk
    // with the DOM-read values set above.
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
          // Just a left/right position toggle now (2026-11 follow-up) —
          // the bubble and its two sides are a fixed 50/50 width, so the
          // knob only ever needs to sit in one of two fixed spots, no
          // per-render offsetLeft/offsetWidth measurement needed anymore.
          estimateHighlight.style.opacity = "1";
          estimateHighlight.classList.toggle("abc-farecalc-estimate-highlight-right", !side1Wins);
        }
      }
    }
    if (!haveWinner && estimateHighlight) {
      estimateHighlight.style.opacity = "0";
    }
  }

  /** Card 2's own calc for the Driving branch (days × garage/zone rate,
   * minus pre-tax savings where it applies) — mirrors renderResults()'s
   * driving-card block exactly, gated on the SAME grids being touched
   * (campus, then zone/garage, then the daily-vs-monthly toggle only
   * when that choice actually exists for the picked garage) so the
   * number never appears ahead of what the page itself shows as picked. */
  /** Whether Driving's own campus/zone/garage selection is complete
   * enough for [data-abc-drive-total] to already hold a real number —
   * mirrors the exact gates renderResults()'s driving branch depends on
   * (a resolved selection, feeding buCalcParking()), factored out so
   * renderBreadcrumb() can decide whether to show that DOM value or $0. */
  function drivingEstimateReady() {
    // Gated on the zone/garage grid alone, NOT campus — same fix as
    // breadcrumbStepInfo()'s "driving" case above (2026-11): clicking
    // "Charles River Campus" or "Medical Campus" themselves resolves
    // nothing price-wise, since both campuses have more than one
    // possible zone/garage and neither pick, by itself, says which one.
    // A prior version also accepted the campus grid as a stand-in for
    // "touched," which let the estimate jump to a real dollar figure
    // (using whichever zone/garage happened to be the default) the
    // instant campus was clicked, before a zone/garage was ever chosen —
    // reported live as "$127 appears just from picking Charles River,
    // with no zone selected" and the same for Medical + 610 Albany
    // (which has no daily/monthly sub-question to catch it either, the
    // way Crosstown's does below). Clicking a zone/garage directly,
    // skipping the already-correct-default campus button, still works
    // fine — that's the only grid this checks now.
    if (campus === "charles-river") {
      return gridTouchedFor("[data-abc-crc-zone-select]") && !!currentCrcZone();
    }
    if (!gridTouchedFor("[data-abc-medical-location-select]")) return false;
    const location = currentMedicalLocation();
    if (!location) return false;
    if (location.daily && !gridTouchedFor("[data-abc-medical-daily-select]")) return false;
    return true;
  }

  function goBackStep() {
    currentStepIndex = nextApplicableIndex(currentStepIndex, -1);
    renderWizardStep();
  }

  /** Plain-text recap of every answer that led to the cards — printed
   * (see @media print in calculator.css), never shown on screen, so a
   * printed page stands on its own instead of being just two cards
   * with no context (2026-11, "print should show all the options they
   * selected" ask). Reuses the exact same state the cards themselves
   * are computed from, so it can never drift out of sync with them. */
  function buildSelectionSummary() {
    const rows = [];
    rows.push(["How do you currently get to campus?", topMode === "driving" ? "I drive" : "I take transit"]);

    if (topMode === "driving") {
      rows.push(["Which campus do you drive to?", campus === "charles-river" ? "Charles River Campus" : "Medical Campus"]);
      if (campus === "charles-river") {
        const zone = currentCrcZone();
        rows.push(["In which Flex Permit Zone do you usually park?", zone ? zone.label : ""]);
      } else {
        const location = currentMedicalLocation();
        rows.push(["In which garage do you usually park?", location ? location.label : ""]);
        if (location && location.daily) {
          rows.push(["Monthly permit or daily rate?", medicalDaily ? "Daily Rate" : "Monthly Permit"]);
        }
      }
      rows.push(["How many days a week do you drive to campus?", String(tripsPerWeek)]);
    } else {
      rows.push(["How many round-trips do you take per week?", String(tripsPerWeek)]);
    }

    const modeLabel = { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode];
    rows.push([topMode === "driving" ? "Which BU transit pass do you want to compare driving to?" : "Which mode do you take?", modeLabel]);

    if (mode === "subway") {
      const tier = buGetPassOption(passTier);
      rows.push(["Which subway or bus pass do you want to compare?", tier ? tier.label : ""]);
      rows.push(["Will you drive to and park at a T station?", rapidStationParking
        ? `Yes — ${currentRapidStationLabel()} (${rapidStationParkingDays} day${rapidStationParkingDays === 1 ? "" : "s"}/week)`
        : "No"]);
    } else if (mode === "rail") {
      rows.push(["Which station do you commute from?", currentStationLabel()]);
      const station = buGetStation(currentStationLabel());
      if (station && station.parkingRate != null) {
        rows.push(["Will you drive to and park at this station?", stationParking
          ? `Yes (${stationParkingDays} day${stationParkingDays === 1 ? "" : "s"}/week)`
          : "No"]);
      }
    } else {
      const route = buGetPassOption(ferryRouteId);
      rows.push(["Which ferry route do you take?", route ? route.label : ""]);
      if (route && route.parkingRate != null) {
        rows.push(["Will you drive to and park at the ferry terminal?", ferryParking
          ? `Yes (${ferryParkingDays} day${ferryParkingDays === 1 ? "" : "s"}/week)`
          : "No"]);
      }
    }

    rows.push(["I qualify for Reduced Fare", reducedFare ? "Yes" : "No"]);
    rows.push(["I also want BU's discounted Bluebikes membership", bluebikesAdded ? "Yes" : "No"]);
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

  /** Shows only the single step named by WIZARD_STEPS[currentStepIndex]
   * — true one-step-at-a-time pagination (2026-11), each step replacing
   * the one before it rather than stacking underneath it. See the big
   * comment above topModeConfirmed's declaration for the button-grid
   * vs. Continue-button distinction this relies on. */
  function renderWizardStep() {
    const stepId = WIZARD_STEPS[currentStepIndex];

    setStepVisible(topModeField, stepId === "topmode", "");
    // Rides along on the SAME page as topmode now (2026-11), revealed
    // only once a real choice has been made there — before that, no
    // stepper default should be showing on a page where nothing's
    // been picked yet (same "don't paint an unmade choice" rule the
    // buttons themselves follow).
    const tripsBundled = stepId === "topmode" && topModeConfirmed;
    setStepVisible(tripsField, tripsBundled, "");
    // topModeField's own CSS min-height (for when it's the page's SOLE
    // content, before anything's picked) would otherwise stack with
    // tripsField's own spacing the moment both are visible together,
    // compounding into a large dead gap between the buttons and the
    // revealed question below them — cleared by inline style once a
    // sibling appears, restored (by clearing the override back to "")
    // once it's alone again (2026-11, "tight to its parent" fix).
    if (topModeField) topModeField.style.minHeight = tripsBundled ? "0" : "";
    setStepVisible(driveFields, stepId === "driving", "");
    setStepVisible(modeField, stepId === "mode", "");
    // Rides along on the SAME page as the mode picker now (2026-11
    // follow-up), gated on modeConfirmed too — nothing appears until
    // a real click happens, same "don't paint an unmade choice" rule
    // every other step follows (park-and-ride, previously bundled in
    // here, now lives on its own "parkride" step instead).
    const subchoiceBundled = stepId === "mode" && modeConfirmed;
    setStepVisible(subwayTierField, subchoiceBundled && mode === "subway");
    setStepVisible(railZoneField, subchoiceBundled && mode === "rail");
    setStepVisible(ferryRouteField, subchoiceBundled && mode === "ferry");
    // Same min-height clearing as topModeField above, for the same reason.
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
          ? "How many days a week do you drive to campus?"
          : "How many round-trips do you take per week?";
      }
    }
    const modeLabel = rootEl.querySelector("[data-abc-mode-label]");
    if (modeLabel) {
      modeLabel.textContent = topMode === "driving"
        ? "Which BU transit pass do you want to compare driving to?"
        : "Which mode do you take?";
    }
    // Theme tracks mode (the pass being priced or compared against), not
    // topMode — Driving while comparing against Commuter Rail should still
    // pick up the rail accent, same as Pay-Per-Ride does.
    rootEl.classList.toggle("abc-theme-rail", mode === "rail");
    rootEl.classList.toggle("abc-theme-ferry", mode === "ferry");
    rootEl.querySelectorAll('[data-abc-mode-card="transit"]').forEach((el) => {
      el.style.display = topMode === "pay-per-ride" ? "" : "none";
    });
    rootEl.querySelectorAll('[data-abc-mode-card="drive"]').forEach((el) => {
      el.style.display = topMode === "driving" ? "" : "none";
    });

    // ---- Wizard chrome: Back / Continue / Reset / Print ----
    // No step auto-advances on a single click anymore (2026-11 follow-
    // up) — topMode carries the frequency stepper, and "mode" now
    // carries its own sub-choice (tier pills / station input / ferry
    // routes), so every button-grid step has at least one more thing
    // to answer on the same page, same reasoning Subway & Bus/Commuter
    // Rail's bundled sub-questions already established. Continue always
    // shows except on Results.
    if (backBtn) backBtn.style.display = currentStepIndex > 0 ? "" : "none";
    if (continueBtn) {
      continueBtn.style.display = stepId !== "results" ? "" : "none";
      // Nothing's been explicitly answered until a real click happens
      // (a default isn't a confirmed choice) — don't let Continue move
      // past topMode, or "mode" + whichever sub-choice it carries,
      // with nothing actually picked yet.
      continueBtn.disabled = (stepId === "topmode" && !topModeConfirmed) || (stepId === "mode" && (
        !modeConfirmed || !modeSubChoiceConfirmed()
      ));
    }
    if (resetBtn) resetBtn.style.display = currentStepIndex > 0 ? "" : "none";
    // Print takes Continue's spot in the SAME row (2026-11 — the two
    // never show together: Continue hides on Results, Print only shows
    // there), rather than a separately-positioned/styled element.
    if (printBtn) printBtn.style.display = stepId === "results" ? "inline-flex" : "none";
    // "Where we got these numbers" explains the figures in the cards,
    // so it only makes sense once they're actually showing (2026-11 —
    // was previously visible the whole time, even on Step 1).
    if (assumptionsDetails) assumptionsDetails.style.display = stepId === "results" ? "block" : "none";
    if (stepId === "results") renderPrintSummary();
    renderBreadcrumb();
  }

  /** Puts every answer back to its initial default and returns to Step
   * 1 — the "start over" the Reset button offers once you've moved past
   * it. Rebuilds DOM state (checked boxes, active pills, input text)
   * to match, not just the underlying JS variables, since nothing else
   * in this tool ever needs to un-set a control once it's been touched. */
  function resetWizard() {
    topMode = "pay-per-ride";
    mode = "subway";
    passTier = "linkpass";
    ferryRouteId = "ferry-winthrop-quincy";
    reducedFare = false;
    tripsPerWeek = BU_CONFIG.defaultTripsPerWeek;
    campus = "charles-river";
    crcZoneId = "crc-zone-1";
    medicalLocationId = "crosstown";
    medicalDaily = false;
    stationParking = false;
    stationParkingDays = 3;
    rapidStationParking = false;
    rapidStationParkingDays = 3;
    ferryParking = false;
    ferryParkingDays = 3;
    bluebikesAdded = false;
    topModeConfirmed = false;
    modeConfirmed = false;
    subwayTierConfirmed = false;
    ferryRouteConfirmed = false;
    currentStepIndex = 0;
    // Reset means "back to exactly how this looked on first load" — no
    // grid should look already-answered, same as a fresh page.
    rootEl.querySelectorAll(".abc-choice-grid[data-abc-touched]").forEach((g) => { delete g.dataset.abcTouched; });

    topModeButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcTopModeSelect === topMode));
    modeButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcModeSelect === mode));
    tierButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcPassTierSelect === passTier));
    ferryRouteButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcFerryRouteSelect === ferryRouteId));
    campusButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcCampusSelect === campus));
    crcZoneButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcCrcZoneSelect === crcZoneId));
    medicalLocationButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcMedicalLocationSelect === medicalLocationId));
    if (crcFields) crcFields.style.display = "block";
    if (medicalFields) medicalFields.style.display = "none";
    medicalDailyButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcMedicalDailySelect === "monthly"));
    if (stationInput) stationInput.value = "";
    if (reducedFareCheckbox) reducedFareCheckbox.checked = false;
    if (bluebikesCheckbox) bluebikesCheckbox.checked = false;
    stationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcStationParkingSelect === "no"));
    rapidStationParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcRapidStationParkingSelect === "no"));
    ferryParkingButtons.forEach((b) => b.classList.toggle("abc-active", b.dataset.abcFerryParkingSelect === "no"));
    if (rapidStationInput) rapidStationInput.value = "";
    // topMode is reset to "pay-per-ride" above, so the hint should be
    // showing again after reset, same as on first load once that mode's
    // picked — not force-hidden the way a pre-touch default used to be.
    setStepVisible(tripsHint, topMode !== "driving");
    updateMedicalDailyFieldVisibility();
    if (tripsStepper) tripsStepper.repaint();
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
      // A value valid for Pay-Per-Ride (round-trips/week, uncapped) can be
      // invalid the moment Driving is selected (at most 7 days/week) — clamp
      // it down immediately rather than leaving a stale over-the-cap number
      // sitting in the field.
      if (topMode === "driving" && tripsPerWeek > BU_CONFIG.driveTripsMax) {
        tripsPerWeek = BU_CONFIG.driveTripsMax;
      }
      clampParkingDaysToTrips();
      if (tripsStepper) tripsStepper.repaint();
      // Shows/hides the round-trips hint based on topMode alone (2026-11
      // follow-up, Carl Larson: someone who accepts the default 5
      // round-trips/week never touches the stepper, so gating the hint
      // on "has this been changed" meant the people most likely to need
      // the reminder — errands, weekend trips, anything beyond a
      // straight commute — were the ones least likely to ever see it).
      // Round-trip wording only makes sense for Pay-Per-Ride, never
      // Driving's "days a week" framing.
      setStepVisible(tripsHint, topMode !== "driving");
      // No longer auto-advances (2026-11) — the frequency stepper now
      // rides along on this same page, so this click only reveals it;
      // Continue (now unlocked by topModeConfirmed) does the advancing.
      renderWizardStep();
      render();
    });
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.abcModeSelect;
      modeConfirmed = true;
      modeButtons.forEach((b) => b.classList.toggle("abc-active", b === btn));
      // No advanceStep() here (2026-11 follow-up) — the mode's own
      // sub-choice now rides along on this same page, so this click
      // just reveals it; Continue does the advancing.
      renderWizardStep();
      render();
    });
  });
  renderWizardStep();

  // ---- Generic stepper (trips/week, parking days): typed or +/- ----
  // max can be a plain number or a function, so the trips stepper's cap
  // can depend on the current route (a week only has 7 days to drive,
  // but up to 20 one-way transit trips is a real weekly pattern).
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

  // "Include all your round-trips, from daily commutes..." — shown
  // permanently whenever topMode is Pay-Per-Ride (2026-11 follow-up,
  // Carl Larson feedback), not just revealed after the stepper is
  // touched as an earlier round had it: someone who keeps the default
  // value never triggers a "changed" event, so gating visibility on
  // that meant the hint was least likely to reach exactly the people
  // who'd benefit from the reminder. The actual show/hide toggle still
  // lives on topMode's own click handler and this stepper's onChange
  // below (both call setStepVisible with the same topMode-based
  // condition) — Round-trip-specific wording, so it only makes sense
  // for Pay-Per-Ride, not Driving's "days a week" framing.
  const tripsHint = rootEl.querySelector("[data-abc-trips-hint]");
  const tripsStepper = initStepper(
    "data-abc-trips-stepper", BU_CONFIG.tripsStep, () => tripsPerWeek,
    (v) => {
      tripsPerWeek = v;
      clampParkingDaysToTrips();
      setStepVisible(tripsHint, topMode !== "driving");
    }, 1,
    () => (topMode === "driving" ? BU_CONFIG.driveTripsMax : BU_CONFIG.tripsMax)
  );

  /** Rounds one line to a whole dollar, writes it (with an optional "-"
   * prefix) to the given element, and returns the signed rounded amount.
   * Every card total in this tool is built by chaining calls to this and
   * accumulating the return values into a running remainder, so the final
   * line a card shows is always the exact sum of the rounded lines printed
   * above it — none of the underlying math (weeksPerMonth, 50% splits,
   * promo percentages) produces round numbers on its own, but what's on
   * screen should still visibly add up rather than needing a calculator
   * to double check. */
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
    // tripsPerWeek is round-trips/week for Pay-Per-Ride and days/week for
    // Driving; either way, Card 1 (the comparison pass) needs ONE-WAY
    // trips, so it gets doubled right here, the single place that
    // conversion happens — "driving N days/week" is treated as "would make
    // N round trips/week if using transit instead", same conversion the
    // old Drive-compare card used.
    const oneWayTripsPerWeek = tripsPerWeek * 2;
    // CR needs an added subway/bus leg unless this station is on the
    // Framingham/Worcester Line (see BU_STATIONS' "line: 'fw'" doc
    // comment) — not relevant for Subway & Bus or Ferry, which have no
    // transfer-to-campus question to begin with. Only affects the ride
    // (Pay-Per-Ride) side of buCalcAll, never the pass side, so it's safe
    // to always compute regardless of topMode.
    const currentStation = mode === "rail" ? buGetStation(currentStationLabel()) : null;
    const includeSubwayLeg = mode === "rail" && !!currentStation && currentStation.line !== "fw";

    // ---- Card 1: BU Subsidized MBTA Pass — always computed from the
    // shared mode/passTier/ferryRouteId picks, regardless of topMode. This
    // is the comparison pass whether someone's paying per ride on this
    // exact mode, or driving and sizing up what they'd pay on it instead. ----
    const result = buCalcAll(currentPassId(), oneWayTripsPerWeek, reducedFare, includeSubwayLeg);
    // Station parking subsidy: BU_STATIONS for Commuter Rail,
    // MBTA_RAPID_STATIONS for Subway & Bus, or the ferry route's own
    // parkingRate (2026-11 — only Winthrop/Quincy and Hingham/Hull have
    // a confirmed rate; Lynn and Inner Harbor stay null, same "don't
    // show the feature where there's no real data" rule every other
    // mode already follows). Same subsidy either way, just a different
    // dataset depending on mode (see buCalcStationParkingSubsidy's doc
    // comment).
    let parkingSubsidy = null;
    if (mode === "rail" && stationParking && currentStation && currentStation.parkingRate != null) {
      parkingSubsidy = buCalcStationParkingSubsidy(currentStation.parkingRate, stationParkingDays);
    } else if (mode === "subway" && rapidStationParking) {
      const rapidStation = buGetRapidStation(currentRapidStationLabel());
      if (rapidStation) parkingSubsidy = buCalcStationParkingSubsidy(rapidStation.parkingRate, rapidStationParkingDays);
    } else if (mode === "ferry" && ferryParking) {
      const route = buGetPassOption(ferryRouteId);
      if (route && route.parkingRate != null) parkingSubsidy = buCalcStationParkingSubsidy(route.parkingRate, ferryParkingDays);
    }
    const bluebikesMonthlyCost = bluebikesAdded ? BU_CONFIG.bluebikesAnnualPrice / 12 : 0;
    // Parking is asymmetric (ride pays the full rate, pass gets the
    // subsidized net rate), so it can flip which option is actually
    // cheaper — the winner/savings comparison below must account for it,
    // not just result.winner/.annualSavings, which buCalcAll computes
    // before parking or Bluebikes exist.
    const rideParkingAddon = parkingSubsidy ? parkingSubsidy.fullMonthlyCost : 0;
    const passParkingAddon = parkingSubsidy ? parkingSubsidy.netCost : 0;

    // Every card total below is built the same way: round each line to a
    // whole dollar as it's painted, and keep a running "remaining" value
    // that the final line is set from — so what's on screen always adds
    // up exactly, even though none of the underlying math (the 4.33
    // weeks/month conversion, 50% splits, promo percentages) produces
    // round numbers on its own.

    // Subtitle names the actual pass, e.g. "Monthly Local Bus Pass" or
    // "Monthly LinkPass (Subway & Bus)" — the latter skips the trailing
    // "Pass" since LinkPass already has one in its own name. The card's
    // own h3 is the static "BU Subsidized MBTA Pass" (see index.html).
    const subtitleEl = rootEl.querySelector("[data-abc-pass-subtitle]");
    if (subtitleEl) {
      subtitleEl.textContent = result.pass
        ? (result.pass.label.toLowerCase().includes("pass") ? `Monthly ${result.pass.label}` : `Monthly ${result.pass.label} Pass`)
        : "Monthly Pass";
    }
    // Spells out the zone in parentheses once a Commuter Rail station
    // resolves to one, so someone who picked "Four Corners/Geneva" can
    // still see it's billed as Zone 1A.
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
      rootEl.querySelector("[data-abc-pass-promo-label]").textContent = `Commuter Rail promo (${BU_CONFIG.promo.discountPct}%)`;
      passRemaining += roundAndShow("[data-abc-pass-promo-amt]", promoAmt, true);
      promoRow.style.display = "flex";
    } else {
      promoRow.style.display = "none";
    }
    passRemaining += roundAndShow("[data-abc-pass-subsidy-amt]", result.passBreakdown.subsidyAmt, true);

    // ---- Pre-tax savings: Monthly Pass only (see BU_CONFIG.
    // preTaxSavingsPct's doc comment). Per Carl Larson's explicit request,
    // this is now a proper itemized deduction feeding "Your estimated
    // monthly cost" directly, the same treatment BU subsidy gets, not a
    // separate footnoted figure. ----
    const pretaxLine = rootEl.querySelector("[data-abc-pretax-line]");
    if (result.preTaxSavingsAmt > 0.5) {
      passRemaining += roundAndShow("[data-abc-pretax-amt]", result.preTaxSavingsAmt, true);
      pretaxLine.style.display = "flex";
    } else {
      pretaxLine.style.display = "none";
    }

    // ---- MBTA station parking: an ADD-ON to the pass cost (not a
    // discount on it), only applied when the checkbox is on. BU's 50%
    // parking subsidy requires a BU-subsidized Monthly Pass (confirmed by
    // Carl Larson, BU Transportation Services, 2026-10), so the pass gets
    // the full cost plus the subsidy deducted from it. ----
    const passParkingRow = rootEl.querySelector("[data-abc-pass-station-parking-row]");
    const passParkingSubsidyRow = rootEl.querySelector("[data-abc-pass-station-parking-subsidy-row]");
    // Winthrop Landing's MBTA lot is free (ferry/Winthrop-Quincy route) —
    // a genuine perk worth surfacing plainly rather than as an itemized
    // "$0.00 x $0.00" double row that would just read as noise (2026-11,
    // "promote awareness" ask). Every other parking rate still gets the
    // normal itemized rate + subsidy breakdown.
    const parkingIsFree = parkingSubsidy && parkingSubsidy.rate === 0;
    let parkingLabel = "";
    if (parkingSubsidy) {
      parkingLabel = parkingIsFree
        ? "Parking is free at Winthrop Landing"
        : `MBTA station parking (${abcFormatCurrency(parkingSubsidy.rate)}/day × ${parkingSubsidy.daysPerWeek} day${parkingSubsidy.daysPerWeek === 1 ? "" : "s"}/week × ${BU_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`;
      rootEl.querySelector("[data-abc-pass-station-parking-label]").textContent = parkingLabel;
      passRemaining += roundAndShow("[data-abc-pass-station-parking-amt]", parkingSubsidy.fullMonthlyCost, false);
      if (!parkingIsFree) passRemaining += roundAndShow("[data-abc-pass-station-parking-subsidy-amt]", parkingSubsidy.subsidyAmt, true);
      if (passParkingRow) passParkingRow.style.display = "flex";
      if (passParkingSubsidyRow) passParkingSubsidyRow.style.display = parkingIsFree ? "none" : "flex";
    } else {
      if (passParkingRow) passParkingRow.style.display = "none";
      if (passParkingSubsidyRow) passParkingSubsidyRow.style.display = "none";
    }

    // ---- Bluebikes membership add-on: MBTA-independent flat monthly cost. ----
    const passBikeRow = rootEl.querySelector("[data-abc-pass-bluebikes-row]");
    if (bluebikesAdded) {
      passRemaining += roundAndShow("[data-abc-pass-bluebikes-amt]", bluebikesMonthlyCost, false);
      if (passBikeRow) passBikeRow.style.display = "flex";
    } else {
      if (passBikeRow) passBikeRow.style.display = "none";
    }

    trimTrailingLineBorder(rootEl.querySelector("[data-abc-card-pass] .abc-details-body"));
    rootEl.querySelector("[data-abc-pass-final]").textContent = abcFormatCurrencyWhole(passRemaining);
    // Unrounded, addon-inclusive — same "display rounds, the winner/
    // savings math underneath doesn't" rule every card in this tool follows.
    const passFinalCost = result.passEffectiveCost + passParkingAddon + bluebikesMonthlyCost;
    const passCard = rootEl.querySelector("[data-abc-card-pass]");

    // ---- Card 2: Pay-Per-Ride (same mode as Card 1) when topMode is
    // "pay-per-ride", or Driving to Campus when topMode is "driving". ----
    let card2FinalCost, card2Card, card2WinLabel, card1WinLabel;

    if (topMode === "pay-per-ride") {
      // No BU subsidy here, ever — BU doesn't subsidize single-ride fares
      // (see buCalcAll's doc comment).
      const rideTotalLabelEl = rootEl.querySelector("[data-abc-ride-total-label]");
      if (rideTotalLabelEl && result.pass) {
        const fareDescription = includeSubwayLeg
          ? `${abcFormatCurrency(result.pass.oneWayFare)} CR + ${abcFormatCurrency(buGetPassOption("linkpass").oneWayFare)} subway`
          : abcFormatCurrency(result.pass.oneWayFare);
        rideTotalLabelEl.textContent =
          `Total monthly cost (${fareDescription}/trip × ${oneWayTripsPerWeek} one-way trip${oneWayTripsPerWeek === 1 ? "" : "s"}/week × ${BU_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`;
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
      if (parkingSubsidy) {
        rootEl.querySelector("[data-abc-ride-station-parking-label]").textContent = parkingLabel;
        rideRemaining += roundAndShow("[data-abc-ride-station-parking-amt]", parkingSubsidy.fullMonthlyCost, false);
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

      card2FinalCost = result.rideFinalCost + rideParkingAddon + bluebikesMonthlyCost;
      card2Card = rootEl.querySelector("[data-abc-card-ride]");
      card2WinLabel = "purchasing a monthly pass";
      card1WinLabel = "paying per ride";
    } else {
      let selection;
      if (campus === "charles-river") {
        const zone = currentCrcZone();
        selection = zone ? { label: `Charles River Campus, ${zone.label.replace(/ \(.*\)$/, "")}`, rateType: "daily", rate: zone.weekdayRate, preTax: BU_PARKING_CONFIG.charlesRiver.preTax, weekendRate: zone.weekendRate } : null;
      } else {
        const location = currentMedicalLocation();
        if (location) {
          const useDaily = medicalDaily && location.daily;
          const rateInfo = useDaily ? location.daily : location.monthly;
          selection = { label: `Medical Campus, ${location.label}`, rateType: useDaily ? "daily" : "monthly", rate: rateInfo.rate, preTax: rateInfo.preTax };
        }
      }

      const parking = buCalcParking(selection, tripsPerWeek);
      // On-campus parking isn't BU-subsidized, but the monthly permits
      // (and Crosstown's monthly option) ARE pre-tax, same payroll-
      // deduction mechanism Monthly Pass benefits from — per Carl
      // Larson's explicit ask, parking gets the same pre-tax treatment
      // transit does, so the two sides of this comparison stay apples-
      // to-apples. Crosstown's daily rate is post-tax (parking.preTax is
      // false there), so no pre-tax line shows for that specific option.
      const parkingPreTaxSavings = parking && parking.preTax ? parking.monthlyCost * (BU_CONFIG.preTaxSavingsPct / 100) : 0;

      const labelEl = rootEl.querySelector("[data-abc-drive-label]");
      const contextNoteEl = rootEl.querySelector("[data-abc-drive-context-note]");
      const rateLabelEl = rootEl.querySelector("[data-abc-drive-rate-label]");
      if (labelEl) labelEl.textContent = parking ? parking.label : "Driving to Campus";

      // Context bullets: pre-tax/post-tax and the weekend-rate note (when
      // it applies) are two distinct facts, each its own bullet rather
      // than one run-on paragraph — easier to scan than undifferentiated
      // gray text.
      if (contextNoteEl && parking) {
        contextNoteEl.innerHTML = "";
        const notes = [
          parking.preTax
            ? "Pre-tax: deducted from your paycheck before taxes are withheld."
            : "Post-tax: paid after taxes are withheld.",
        ];
        const showWeekend = campus === "charles-river" && selection && selection.weekendRate != null && selection.weekendRate !== selection.rate;
        if (showWeekend) notes.push(`Weekend rate is lower (${abcFormatCurrency(selection.weekendRate)}/day); this estimate uses the weekday rate.`);
        notes.forEach((text) => {
          const li = document.createElement("li");
          li.textContent = text;
          contextNoteEl.appendChild(li);
        });
      }

      // Itemized rate line, then (when pre-tax) the savings deduction,
      // same running-remainder waterfall every other card in this tool
      // uses, so the final bold number always equals exactly what's
      // printed above it.
      let driveRemaining = 0;
      if (rateLabelEl && parking) {
        if (parking.isFlat) {
          rateLabelEl.textContent = "Monthly permit rate";
        } else {
          rateLabelEl.textContent = `Daily rate (${abcFormatCurrency(parking.rate)}/day × ${parking.daysPerWeek} day${parking.daysPerWeek === 1 ? "" : "s"}/week × ${BU_CONFIG.weeksPerMonth.toFixed(2)} weeks/month)`;
        }
        driveRemaining += roundAndShow("[data-abc-drive-rate-amt]", parking.monthlyCost, false);
      }
      const drivePretaxRow = rootEl.querySelector("[data-abc-drive-pretax-row]");
      if (parking && parking.preTax && parkingPreTaxSavings > 0.5) {
        driveRemaining += roundAndShow("[data-abc-drive-pretax-amt]", parkingPreTaxSavings, true);
        drivePretaxRow.style.display = "flex";
      } else {
        drivePretaxRow.style.display = "none";
      }
      trimTrailingLineBorder(rootEl.querySelector('[data-abc-mode-card="drive"] .abc-details-body'));
      rootEl.querySelector("[data-abc-drive-total]").textContent = abcFormatCurrencyWhole(driveRemaining);

      const parkingCost = parking ? parking.monthlyCost : 0;
      card2FinalCost = parkingCost - parkingPreTaxSavings;
      card2Card = rootEl.querySelector('[data-abc-mode-card="drive"]');
      card2WinLabel = {
        subway: passTier === "local-bus" ? "taking the bus" : "taking Subway & Bus",
        rail: "taking Commuter Rail",
        ferry: "taking the ferry",
      }[mode];
      card1WinLabel = "driving";
    }

    // ---- Shared winner/savings highlight between Card 1 and Card 2.
    // finalCost on both sides stays on the precise, unrounded math — only
    // display is rounded, so a photo-finish still picks the actual
    // cheaper option. ----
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
      // Driving's own total only ever covers parking — no fuel, tolls, or
      // wear and tear — so whenever Driving comes out ahead, that specific
      // savings figure understates driving's real cost; flagged right
      // in the sentence (2026-11 ask), not shown when the PASS wins
      // (irrelevant there) or in the Pay-Per-Ride branch (no driving
      // involved at all). Deliberately NOT "insurance" (2026-11 follow-up,
      // Carl Larson feedback) — someone switching to transit would
      // realistically keep their car and keep paying for insurance either
      // way, so insurance isn't a real savings; fuel/tolls/wear-and-tear
      // are the costs that actually track with fewer driving days.
      const caveatEl = winnerCard.querySelector("[data-abc-savings-caveat]");
      if (caveatEl) {
        caveatEl.textContent = (topMode === "driving" && !passWins)
          ? ", not taking into account fuel, tolls, and vehicle wear and tear"
          : "";
      }
      loserCard.querySelector("[data-abc-savings-line]").style.display = "none";

      // ---- Enroll CTAs (2026-11): up to 3 real BU enrollment links, each
      // gated on the specific thing it's for, not on which card won —
      // Transit Station Parking and Bluebikes are both things the user
      // opted INTO regardless of which side came out cheaper, so those
      // two stay independent of passWins; only the Pass benefit itself is
      // gated on passWins, since enrolling in BU's subsidized pass only
      // makes sense as a recommendation when the pass is the actual
      // winner. Hidden individually, and the whole section collapses to
      // nothing if none apply, rather than ever showing an empty "Ready
      // to enroll?" header. Also gated on actually being on the "results"
      // step (2026-11 follow-up, "only appear on the last page") — this
      // function recomputes on every answer change regardless of which
      // step you're currently on (e.g. checking Bluebikes on the add-ons
      // step), so without this check the section would pop up early,
      // underneath a still-earlier step's own content. ----
      const enrollSection = rootEl.querySelector("[data-abc-enroll-section]");
      if (enrollSection) {
        const onResultsStep = WIZARD_STEPS[currentStepIndex] === "results";
        const enrollPass = enrollSection.querySelector("[data-abc-enroll-pass]");
        const enrollPassText = enrollSection.querySelector("[data-abc-enroll-pass-text]");
        const enrollParking = enrollSection.querySelector("[data-abc-enroll-parking]");
        const enrollBluebikes = enrollSection.querySelector("[data-abc-enroll-bluebikes]");
        const showPass = passWins;
        const showParking = stationParking || rapidStationParking || ferryParking;
        const showBluebikes = bluebikesAdded;
        if (enrollPass) enrollPass.style.display = showPass ? "inline-flex" : "none";
        // Names the exact product to enroll in, baked INTO the button's
        // own text (2026-11 follow-up: a caption above the button threw
        // off the row's top alignment against the other 2 buttons; "lets
        // ... keep the top-aligned position of the buttons always
        // fixed... dynamically render their pass within the button").
        // Uses BU's own Edenred pass-type naming (bu.edu's pass-type
        // chart, the image the user supplied) rather than this tool's
        // own longer display labels — "Bus Pass"/"LinkPass" (2026-11
        // follow-up: "spell out Link Pass and Bus Pass" — the chart's own
        // row labels are the terser "Bus"/"Link", but spelled out here
        // per the user's explicit ask; matches this tool's own existing
        // BU_CONFIG.passOptions labels for these two IDs, just without
        // LinkPass's own "(Subway + Bus)" parenthetical, redundant next
        // to "Monthly BU Pass:"); bare "Zone 6" etc. for rail (no
        // "Commuter Rail" prefix — the chart doesn't use one, this is
        // assumed to be how Edenred's own product picker is worded); and
        // "Boat Pass" for every ferry route alike, since Edenred
        // apparently sells one generic boat pass rather than a separate
        // product per route — deliberately NOT this tool's own specific
        // route label ("Inner Harbor Ferry" etc.), which only matters for
        // pricing here, not for what to actually pick during enrollment.
        if (enrollPassText && showPass && result.pass) {
          let productName = "";
          if (result.pass.group === "subway") {
            productName = result.pass.id === "local-bus" ? "Bus Pass" : "LinkPass";
          } else if (result.pass.group === "rail") {
            productName = result.pass.label;
          } else if (result.pass.group === "ferry") {
            productName = "Boat Pass";
          }
          if (reducedFare) productName = `Reduced Fare ${productName}`;
          enrollPassText.textContent = `Monthly BU Pass: ${productName}`;
        }
        if (enrollParking) enrollParking.style.display = showParking ? "inline-flex" : "none";
        if (enrollBluebikes) enrollBluebikes.style.display = showBluebikes ? "inline-flex" : "none";
        enrollSection.style.display = (onResultsStep && (showPass || showParking || showBluebikes)) ? "block" : "none";
      }
    }
  }

  function currentCrcZone() {
    return BU_PARKING_CONFIG.charlesRiver.zones.find((z) => z.id === crcZoneId);
  }
  function currentMedicalLocation() {
    return BU_PARKING_CONFIG.medical.locations.find((l) => l.id === medicalLocationId);
  }


  // ---- Analytics: hardcoded to Boston University, no visible org field.
  // Session starts on first render (debounced) rather than on typing an
  // org name, since there's nothing to type here. ----
  const analyticsEndpoint = (BU_CONFIG.analytics && BU_CONFIG.analytics.endpoint) || "";
  const sessionOrg = "Boston University";
  let sessionRecordId = null;
  let analyticsTimer = null;
  let pendingFeedback = ""; // set once by the feedback popover's Send button, sent with the next snapshot, then cleared
  // Latest computed outputs (2026-12), set at the end of renderResults()'s
  // winner/savings block — analyticsPayload() reads these rather than
  // recomputing anything, so the two can never drift out of sync.
  let lastWinner = null; // "pass" | "ride" | "drive"
  let lastPassCost = null;
  let lastOtherCost = null;
  let lastAnnualSavings = null;

  /** The specific resolved pass/product name only — mode/campus/garage
   * context travel separately now (2026-12 schema redesign, one column
   * per question instead of one prefixed "Transit" string). */
  function currentProductLabel() {
    if (mode === "subway") {
      const opt = buGetPassOption(passTier);
      return opt ? opt.label : "";
    }
    if (mode === "ferry") {
      const opt = buGetPassOption(ferryRouteId);
      return opt ? opt.label : "";
    }
    const opt = buGetPassOption(employeeRailPassId());
    return opt ? opt.label : "";
  }

  function currentTransitModeLabel() {
    return { subway: "Subway & Bus", rail: "Commuter Rail", ferry: "Ferry" }[mode] || "";
  }

  /** Whichever of the 3 per-mode park-and-ride questions applies right
   * now — only one can ever be active at once, since they're gated on
   * `mode`. Returns nulls when none apply (topMode is driving, or the
   * current station/route has no park-and-ride data). */
  function currentParkAndRide() {
    if (mode === "subway") return { on: rapidStationParking, days: rapidStationParkingDays };
    if (mode === "rail") return { on: stationParking, days: stationParkingDays };
    if (mode === "ferry") return { on: ferryParking, days: ferryParkingDays };
    return { on: false, days: null };
  }

  function analyticsPayload() {
    const parkAndRide = currentParkAndRide();
    const campusLabel = campus === "charles-river" ? "Charles River" : "Medical";
    const parkingLocation = topMode === "driving"
      ? (campus === "charles-river"
          ? (currentCrcZone() ? currentCrcZone().label : "")
          : (currentMedicalLocation() ? currentMedicalLocation().label : ""))
      : "";
    return {
      org: sessionOrg,
      recordId: sessionRecordId,
      topMode: topMode === "driving" ? "Driving" : "Pay-Per-Ride",
      product: currentProductLabel(),
      transitMode: currentTransitModeLabel(),
      campus: topMode === "driving" ? campusLabel : "",
      parkingLocation,
      tripsPerWeek,
      parkAndRide: parkAndRide.on,
      parkAndRideDays: parkAndRide.on ? parkAndRide.days : null,
      reducedFare,
      bluebikesAdded,
      winner: lastWinner === "pass" ? "Pass" : lastWinner === "drive" ? "Drive" : lastWinner === "ride" ? "Ride" : null,
      passMonthlyCost: lastPassCost != null ? Math.round(lastPassCost) : null,
      otherMonthlyCost: lastOtherCost != null ? Math.round(lastOtherCost) : null,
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
  if (root) buInitCalculator(root);
});
