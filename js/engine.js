/*
 * Hardwood Synergy — team chemistry engine + game simulation.
 *
 * The core idea: a lineup is NOT the sum of its players. There is one ball,
 * a finite number of shots, and five spots on the floor. The engine scores a
 * lineup on how its pieces fit together:
 *   - Shot budget: usage demands above 100% are wasted unless the extra
 *     players can contribute off the ball (spacing, cutting, screening).
 *   - Spacing: paint-bound players lose efficiency without shooters around them.
 *   - Playmaking: the best passer matters most; a second creator helps less.
 *   - Rim protection & rebounding: one anchor is huge, a second adds less.
 *   - Perimeter defense: weakest link gets hunted.
 *   - Positional fit: playing people out of position costs value.
 *   - Chemistry badges: named combos (pick & roll, heliocentric + shooters,
 *     too many cooks, clogged paint...) that nudge the rating.
 */
(function (root) {
  const DATA = root.FVF_DATA || (typeof require !== "undefined" ? require("./data.js") : null);
  const ROSTERS = root.FVF_ROSTERS || (typeof require !== "undefined" ? require("./rosters.js") : null);

  const POSITIONS = ["PG", "SG", "SF", "PF", "C"];
  const ATTRS = ["sco", "sht", "pas", "reb", "pdf", "idf"];
  const ATTR_LABELS = { sco: "Scoring", sht: "Shooting", pas: "Playmaking", reb: "Rebounding", pdf: "Perimeter D", idf: "Rim Protection" };

  // Archetype templates, calibrated at OVR 85.
  // ball = share of a player's usage that starts with the ball in their hands
  // (initiating, isolation, pick & roll handling). The rest is finishing usage:
  // catch-and-shoot, rolls, cuts, post-ups off an entry pass, putbacks.
  const ARCHETYPES = {
    heli:     { label: "Heliocentric Creator", sco: 86, sht: 70, pas: 90, reb: 65, pdf: 58, idf: 38, usg: 32, ob: 48, ball: 0.9 },
    iso:      { label: "Volume Scorer",        sco: 90, sht: 70, pas: 60, reb: 50, pdf: 55, idf: 35, usg: 31, ob: 45, ball: 0.7 },
    pg:       { label: "Floor General",        sco: 70, sht: 72, pas: 92, reb: 45, pdf: 65, idf: 30, usg: 22, ob: 60, ball: 0.9 },
    combo:    { label: "Scoring Guard",        sco: 84, sht: 80, pas: 74, reb: 45, pdf: 55, idf: 30, usg: 28, ob: 62, ball: 0.75 },
    sniper:   { label: "Sharpshooter",         sco: 72, sht: 93, pas: 55, reb: 45, pdf: 60, idf: 32, usg: 20, ob: 95, ball: 0.25 },
    "3d":     { label: "3-and-D Wing",         sco: 60, sht: 82, pas: 50, reb: 50, pdf: 85, idf: 45, usg: 15, ob: 88, ball: 0.1 },
    stopper:  { label: "Perimeter Stopper",    sco: 62, sht: 58, pas: 62, reb: 52, pdf: 92, idf: 45, usg: 17, ob: 60, ball: 0.5 },
    slasher:  { label: "Slasher",              sco: 88, sht: 52, pas: 62, reb: 62, pdf: 62, idf: 45, usg: 29, ob: 55, ball: 0.65 },
    twoway:   { label: "Two-Way Wing",         sco: 86, sht: 74, pas: 66, reb: 62, pdf: 88, idf: 52, usg: 27, ob: 72, ball: 0.55 },
    pointfwd: { label: "Point Forward",        sco: 72, sht: 62, pas: 86, reb: 74, pdf: 82, idf: 62, usg: 22, ob: 70, ball: 0.8 },
    stretch:  { label: "Stretch Big",          sco: 80, sht: 86, pas: 58, reb: 74, pdf: 45, idf: 58, usg: 24, ob: 88, ball: 0.2 },
    post:     { label: "Post Scorer",          sco: 88, sht: 25, pas: 55, reb: 84, pdf: 40, idf: 72, usg: 28, ob: 45, ball: 0.35 },
    anchor:   { label: "Rim Protector",        sco: 52, sht: 15, pas: 48, reb: 90, pdf: 52, idf: 95, usg: 12, ob: 62, ball: 0.1 },
    glass:    { label: "Glass Cleaner",        sco: 48, sht: 20, pas: 48, reb: 97, pdf: 72, idf: 72, usg: 11, ob: 72, ball: 0.1 },
    lob:      { label: "Rim Runner",           sco: 72, sht: 12, pas: 42, reb: 86, pdf: 48, idf: 82, usg: 17, ob: 88, ball: 0.05 },
    bigall:   { label: "Two-Way Big",          sco: 85, sht: 42, pas: 68, reb: 88, pdf: 65, idf: 90, usg: 26, ob: 70, ball: 0.35 },
    playbig:  { label: "Playmaking Big",       sco: 80, sht: 55, pas: 88, reb: 88, pdf: 45, idf: 66, usg: 24, ob: 72, ball: 0.6 },
    sixth:    { label: "Microwave Scorer",     sco: 83, sht: 78, pas: 58, reb: 38, pdf: 42, idf: 25, usg: 28, ob: 58, ball: 0.7 },
    role:     { label: "Glue Guy",             sco: 60, sht: 72, pas: 68, reb: 62, pdf: 82, idf: 58, usg: 14, ob: 85, ball: 0.3 },
  };

  // Value multiplier by distance from a player's natural position. Adjacent
  // spots (SG<->SF, PF<->C...) are nearly interchangeable; two or more away hurts.
  const FIT = [1, 0.95, 0.86, 0.74, 0.62];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  // Player line: "Name|POS|OVR|archetype|overrides|first-last season|player id".
  // The last two fields come from data-build/build.py and are optional.
  function buildPlayer(raw, team, era) {
    const [name, posStr, ovrStr, arch, overrides, span, pid] = raw.split("|");
    const ovr = Number(ovrStr);
    const t = ARCHETYPES[arch];
    if (!t) throw new Error(`Unknown archetype ${arch} for ${name}`);
    const p = {
      id: `${team}-${era}-${pid || slug(name)}`,
      key: pid || name, // one real person, whichever stint of him was drafted
      name, team, era, ovr, arch,
      archLabel: t.label,
      pos: posStr.split("/").map((x) => POSITIONS.indexOf(x)),
      posLabel: posStr,
    };
    for (const k of ATTRS) {
      const base = t[k];
      p[k] = Math.round(clamp(base + (ovr - 85) * (base >= 70 ? 0.9 : 0.45), 5, 99));
    }
    p.usg = clamp(t.usg + (ovr - 85) * 0.35, 8, 40);
    if (overrides) {
      for (const o of overrides.split(",")) {
        const m = o.match(/^([a-z]+)(\d+)$/);
        if (m) p[m[1]] = Number(m[2]);
      }
    }
    p.ob = Math.round(clamp(Math.max(t.ob + (ovr - 85) * 0.4, p.sht * 0.85), 5, 99));
    p.usg = Math.round(p.usg);
    p.ball = p.ball != null ? p.ball / 100 : t.ball; // override given as a percent, e.g. ball85
    p.onUsg = p.usg * p.ball;
    p.finUsg = p.usg - p.onUsg;
    p.role = p.ball >= 0.7 ? "Ball handler" : p.ball <= 0.35 ? "Play finisher" : "Hybrid";
    if (span) [p.from, p.to] = span.split("-").map(Number);
    return p;
  }

  // ---------- Draft modes & player pools ----------
  // Each mode spins a different kind of roster: a franchise's all-time greats,
  // one franchise in one decade, or one franchise in one season.
  const MODES = {
    alltime: { label: "All-Time", rerolls: 0, blurb: "Spin a franchise and draft from its all-time greats, each at his best there." },
    decade: { label: "Decades", rerolls: 2, blurb: "Spin a franchise and a decade, and draft from that era's roster." },
    year: { label: "Single Year", rerolls: 5, blurb: "Spin a franchise and one season, and draft from that year's real rotation." },
  };
  const ALL_TIME = "All-Time";

  const BUCKETS = { alltime: [], decade: [], year: [] }; // {team, era, name, players[]}
  if (ROSTERS) {
    const add = (mode, team, era, b) => BUCKETS[mode].push({ team, era, name: b.n, players: b.p.map((r) => buildPlayer(r, team, era)) });
    for (const [team, b] of Object.entries(ROSTERS.alltime)) add("alltime", team, ALL_TIME, b);
    for (const [team, eras] of Object.entries(ROSTERS.decades)) for (const [era, b] of Object.entries(eras)) add("decade", team, era, b);
    for (const [team, years] of Object.entries(ROSTERS.seasons)) for (const [yr, b] of Object.entries(years)) add("year", team, yr, b);
  }
  const TEAM_ERAS = BUCKETS.decade;
  const POOL = TEAM_ERAS.flatMap((b) => b.players); // every decade stint (the demo and tests pick from these)
  const bucketNames = {};
  for (const mode in BUCKETS) for (const b of BUCKETS[mode]) bucketNames[`${b.team}|${b.era}`] = b.name;

  function teamName(team, era) {
    return bucketNames[`${team}|${era}`] || DATA.TEAMS[team].name;
  }

  /** "1990s", "All-Time", or "1995-96" for a single season. */
  function eraLabel(era) {
    return /^\d{4}$/.test(era) ? `${era - 1}-${era.slice(2)}` : era;
  }

  // Replacement-level fill for empty slots so partial lineups can be evaluated.
  const REPLACEMENTS = [
    buildPlayer("Replacement PG|PG|70|pg", "REP", "any"),
    buildPlayer("Replacement SG|SG|70|3d", "REP", "any"),
    buildPlayer("Replacement SF|SF|70|role", "REP", "any"),
    buildPlayer("Replacement PF|PF|70|glass", "REP", "any"),
    buildPlayer("Replacement C|C|70|lob", "REP", "any"),
  ];
  REPLACEMENTS.forEach((r) => (r.replacement = true));
  // For ranking where a player should go, every empty slot gets the same generic stand-in.
  // With the typed REPLACEMENTS above, a slot could win just because it bumped a less useful
  // stand-in (a center "fit best" at PF because the rim-running C stand-in stayed), which put
  // the recommended spot out of position about a quarter of the time.
  const NEUTRAL_FILL = POSITIONS.map((pos) => buildPlayer(`Replacement ${pos}|${pos}|70|role|sco58,sht58,pas58,reb58,pdf58,idf58`, "REP", "any"));
  NEUTRAL_FILL.forEach((r) => (r.replacement = true));

  function posDistance(p, slot) {
    return Math.min(...p.pos.map((x) => Math.abs(x - slot)));
  }

  // ---------- Evaluation ----------
  // Tunable weights (exported so test/calibrate.js can experiment).
  const TUNE = {
    talent: 0.42, offense: 0.36, defense: 0.22,
    onBudget: 65,       // % of possessions that can start with a handler; extra handlers get pushed off the ball
    onWaste: 0.25,      // penalty per point of surplus on-ball usage (scaled by how bad they are off the ball)
    finWaste: 0.1,      // same for surplus finishing usage
    scoringStretch: 1.4, // widens the averaged shot-quality number back out
    offenseStretch: 1.25, // offense ratings bunch together more than defense; widen them
    gravity: 0.2,       // share of the scoring weight given to all-five scoring threat
    starThreshold: 88,  // above this OVR, each point of talent counts extra...
    starPremium: 0.5,   // ...by this much (superstars are worth more than linear)
    adjacentFit: 0.98,  // value multiplier one position away from natural spot
    insideOut: 2.5,     // chemistry bonus: dominant interior scorer + 2 shooters
  };
  const topN = (arr, n) => [...arr].sort((a, b) => b - a).slice(0, n);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

  /**
   * Evaluate a lineup. `slots` is an array of 5 players (or null) in
   * PG, SG, SF, PF, C order. Empty slots are filled with replacement players.
   */
  function evaluate(slots, fill = REPLACEMENTS) {
    const ps = slots.map((p, i) => p || fill[i]);
    const eff = ps.map((p, i) => {
      const dist = posDistance(p, i);
      const fit = dist === 1 ? TUNE.adjacentFit : FIT[dist];
      const e = { p, slot: i, dist, fit, usg: p.usg, ob: p.ob * (0.5 + fit / 2) };
      // Position affects defense, rebounding and finishing — not jump shooting or passing.
      for (const k of ATTRS) e[k] = k === "sht" || k === "pas" ? p[k] : p[k] * fit;
      return e;
    });

    // --- Offense ---
    // Two pools share 100% of possessions: on-ball (a handler creates) and
    // finishing (someone ends a play another player created).
    const U = eff.reduce((s, e) => s + e.usg, 0);
    const ON = eff.reduce((s, e) => s + e.p.onUsg, 0);
    const FIN = U - ON;
    const onScale = ON > TUNE.onBudget ? TUNE.onBudget / ON : 1;
    const finBudget = 100 - Math.min(ON, TUNE.onBudget);
    const finScale = FIN > finBudget ? finBudget / FIN : 1;
    const leftover = Math.max(0, 100 - ON * onScale - FIN * finScale);
    for (const e of eff) {
      e.onActual = e.p.onUsg * onScale;
      e.finActual = e.p.finUsg * finScale;
      e.actual = e.onActual + e.finActual;
      if (e.sht < 50) {
        const spacers = eff.filter((o) => o !== e && o.sht >= 72).length;
        e.paintMult = [0.8, 0.88, 0.95, 1.0, 1.04][spacers];
      } else e.paintMult = 1;
      e.scoEff = e.sco * e.paintMult;
      // Finishers need someone to feed them: finishing shots lose up to 15%
      // without a good passer among their teammates.
      const feeder = Math.max(...eff.filter((o) => o !== e).map((o) => o.pas));
      e.feed = 0.85 + 0.15 * clamp((feeder - 60) / 30, 0, 1);
    }
    const creation = (eff.reduce((s, e) => s + e.scoEff * (e.onActual + e.finActual * e.feed), 0) + leftover * 42) / 100;

    // Excess usage is wasted unless the player helps off the ball. Surplus
    // handlers hurt much more than surplus finishers, who already play off the ball.
    const onWaste = eff.reduce((s, e) => s + (e.p.onUsg - e.onActual) * (1 - e.ob / 100), 0);
    const finWaste = eff.reduce((s, e) => s + (e.p.finUsg - e.finActual) * (1 - e.ob / 100), 0);
    const clash = onWaste * TUNE.onWaste + finWaste * TUNE.finWaste;

    const shts = topN(eff.map((e) => e.sht), 4);
    const spacing = 0.3 * shts[0] + 0.3 * shts[1] + 0.25 * shts[2] + 0.15 * shts[3];

    const pases = topN(eff.map((e) => e.pas), 5);
    const playmaking = 0.55 * pases[0] + 0.25 * pases[1] + 0.2 * avg(pases.slice(2));

    const obW = eff.map((e) => 100 - e.actual);
    const offBall = eff.reduce((s, e, i) => s + obW[i] * e.ob, 0) / obW.reduce((a, b) => a + b, 0);

    // Shot quality is an average across five players, which compresses real
    // differences in scoring talent — stretch it back out around 80.
    const scoring = 80 + (creation - 80) * TUNE.scoringStretch;
    // Gravity: every scoring threat on the floor keeps a defender home, even
    // without the ball. Two non-scorers let the defense play 3-on-5.
    const gravity = avg(eff.map((e) => e.sco));
    const offense = (0.48 - TUNE.gravity) * scoring + TUNE.gravity * gravity + 0.18 * spacing + 0.2 * playmaking + 0.14 * offBall - clash;

    // --- Defense ---
    const idfs = topN(eff.map((e) => e.idf), 2);
    const rim = 0.72 * idfs[0] + 0.28 * idfs[1];
    const perim = eff.slice(0, 3).map((e) => e.pdf);
    const bigsPdf = eff.slice(3).map((e) => e.pdf);
    const perimeter = 0.6 * avg(perim) + 0.25 * Math.min(...perim) + 0.15 * avg(bigsPdf);
    const rebs = topN(eff.map((e) => e.reb), 5);
    const rebounding = 0.4 * rebs[0] + 0.3 * rebs[1] + 0.3 * avg(rebs.slice(2));
    const defense = 0.36 * rim + 0.36 * perimeter + 0.28 * rebounding;

    const chemistry = chemistryBadges(eff, { U, ON, offense, defense });
    const chemTotal = chemistry.reduce((s, b) => s + b.value, 0);

    // Talent still matters — synergy decides how much of it shows up.
    const talent = avg(eff.map((e) => (e.p.ovr + Math.max(0, e.p.ovr - TUNE.starThreshold) * TUNE.starPremium) * e.fit));
    // Offense ratings bunch together more than defense ratings do; offenseStretch
    // widens them so both ends of the floor swing the result comparably.
    const offAdj = 75 + (offense - 75) * TUNE.offenseStretch;
    const rating = TUNE.talent * talent + TUNE.offense * offAdj + TUNE.defense * defense + chemTotal;
    const real = ps.filter((p) => !p.replacement);
    const rawTalent = real.length ? avg(real.map((p) => p.ovr)) : 0;

    return {
      players: ps,
      eff,
      rating,
      offense,
      defense,
      rawTalent,
      usageTotal: U,
      onBall: ON,
      finishing: FIN,
      onBudget: TUNE.onBudget,
      finBudget,
      chemistry,
      chemTotal,
      clash,
      components: {
        talent, creation, gravity, spacing, playmaking, offBall,
        rim, perimeter, rebounding,
      },
    };
  }

  function chemistryBadges(eff, { U, ON, offense, defense }) {
    const b = [];
    const add = (id, name, value, desc) => b.push({ id, name, value, desc });
    const real = eff.filter((e) => !e.p.replacement);
    const count = (fn) => eff.filter(fn).length;

    // Positive
    const passers = eff.filter((e) => e.pas >= 85);
    const finishers = eff.filter((e) => e.p.arch === "lob" || (e.idf >= 80 && e.sht < 50 && e.sco >= 70));
    if (passers.length && finishers.some((f) => !passers.includes(f) || passers.length > 1)) {
      add("pnr", "Pick & Roll", 2, `${passers[0].p.name} has a big to find rolling to the rim.`);
    }
    const snipers = count((e) => e.sht >= 88);
    if (snipers >= 3) add("splash", "Splash Zone", 2.5, "Three elite shooters bend every defense.");
    else if (snipers === 2) add("splash", "Splash Brothers", 1.5, "Two elite shooters keep the floor wide open.");

    const lock = count((e) => e.pdf >= 88);
    if (lock >= 3) add("lockdown", "Lockdown", 2.5, "Three elite perimeter defenders. Nobody gets an easy look.");
    else if (lock === 2) add("lockdown", "Point-of-Attack", 1, "Two stoppers to throw at the other team's best scorers.");

    const heliCands = eff.filter((e) => e.p.onUsg >= 24);
    if (heliCands.length === 1 && heliCands[0].pas >= 82) {
      const shooters = eff.filter((e) => e !== heliCands[0] && e.sht >= 75).length;
      if (shooters >= 3) add("helio", "Heliocentric", 2.5, `${heliCands[0].p.name} runs everything with shooters spotting up.`);
    }

    // A dominant interior scorer surrounded by shooters: double him and it's an open three.
    const hub = eff.filter((e) => e.sco >= 90 && e.sht < 50).sort((x, y) => y.sco - x.sco)[0];
    if (hub && count((e) => e !== hub && e.sht >= 78) >= 2) {
      add("insideout", "Inside-Out", TUNE.insideOut, `Double ${hub.p.name} and a shooter is wide open.`);
    }

    const glass = eff.find((e) => e.reb >= 93 && e.usg <= 15);
    if (glass && count((e) => e.usg >= 27) >= 2) {
      add("dirty", "Dirty Work", 1.5, `${glass.p.name} does the dirty work so the stars can star.`);
    }

    const anchor = eff.find((e) => e.idf >= 92);
    if (anchor && count((e) => e !== anchor && e.pdf >= 75) >= 3) {
      add("anchor", "Defensive System", 1.5, `Perimeter pressure funnels everyone into ${anchor.p.name}.`);
    }

    if (offense >= 72 && defense >= 72) add("twoway", "Two-Way Juggernaut", 1, "Elite on both ends.");

    if (real.length === 5 && ON >= 35 && ON <= TUNE.onBudget && U - ON <= (100 - ON) * 1.35) {
      add("roles", "Defined Roles", 1, "Handlers create, finishers finish — everyone knows their job.");
    }

    // Real teammates: same franchise with overlapping seasons there.
    let reunion = 0;
    for (let i = 0; i < real.length; i++) {
      for (let j = i + 1; j < real.length; j++) {
        const a = real[i].p, c = real[j].p;
        if (a.team === c.team && (a.from ? Math.max(a.from, c.from) <= Math.min(a.to, c.to) : a.era === c.era)) reunion++;
      }
    }
    if (reunion) add("reunion", "Reunited", Math.min(3, reunion), "Real-life teammates already know each other's games.");

    // Negative
    const cooks = count((e) => e.p.onUsg >= 20);
    if (cooks >= 3) add("cooks", "Too Many Cooks", -1.5 * (cooks - 2), `${cooks} players who need the ball in their hands. Somebody's standing in the corner.`);

    const oop = eff.filter((e) => e.dist >= 2 && !e.p.replacement);
    if (oop.length) add("oop", "Out of Position", -1 * oop.length, `${oop.map((e) => e.p.name).join(", ")} playing way out of position.`);

    // Lineup-structure penalties only once the lineup has real shape,
    // otherwise replacement-level fillers trigger them.
    if (real.length < 3) return b;
    const spacers = count((e) => e.sht >= 72);
    const paint = count((e) => e.sht < 50);
    if (spacers <= 1) add("clog", "Clogged Paint", -2.5, "No spacing — defenders can sag into the lane.");
    else if (spacers === 2 && paint >= 2) add("clog", "Cramped Floor", -1.5, "Two non-shooters share the paint.");

    if (Math.max(...eff.map((e) => e.pas)) < 72) add("nopg", "No Floor General", -2, "Nobody to organize the offense.");
    if (Math.max(...eff.map((e) => e.idf)) < 70) add("rimless", "Open Paint", -2, "No rim protection. Layup line.");
    if (Math.max(...eff.map((e) => e.reb)) < 75) add("glass", "Soft on the Glass", -1.5, "Opponents will feast on second chances.");
    const weak = eff.slice(0, 3).find((e) => e.pdf < 50);
    if (weak) add("sieve", "Target Practice", -1.5, `Opponents will hunt ${weak.p.name} on switches.`);


    if (real.length === 5 && ON < 30) add("nocreator", "No Shot Creator", -2, "All finishers, nobody to set them up. Plays die at the top of the key.");
    if (real.length === 5 && U < 85) add("idle", "Who Takes the Shot?", -2, "Not enough shot creation. Lots of late-clock heaves.");

    return b;
  }

  // ---------- Randomness ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function erf(x) {
    const s = Math.sign(x);
    x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }
  const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

  // ---------- Game simulation ----------
  const SIM = {
    K: 1.2,       // points of margin per rating point
    SD: 12,       // game-to-game noise
    HCA: 2,       // home court
    LEAGUE_MEAN: 77,
    LEAGUE_SD: 3.5,
  };

  /** Random roster for `mode` with at least two players whose keys aren't in `taken`. */
  function spin(taken, rng = Math.random, mode = "decade") {
    const options = BUCKETS[mode].filter((te) => te.players.filter((p) => !taken.has(p.key)).length >= 2);
    const te = options[Math.floor(rng() * options.length)];
    return { team: te.team, era: te.era, name: te.name, players: te.players };
  }

  function expectedWins(rating) {
    let p = 0;
    const n = 41;
    for (let i = 0; i < n; i++) {
      const z = -2.5 + (5 * i) / (n - 1);
      const w = Math.exp(-z * z / 2);
      const opp = SIM.LEAGUE_MEAN + z * SIM.LEAGUE_SD;
      p += w * normCdf(((rating - opp) * SIM.K) / SIM.SD);
    }
    const wsum = Array.from({ length: n }, (_, i) => Math.exp(-((-2.5 + (5 * i) / (n - 1)) ** 2) / 2)).reduce((a, b) => a + b, 0);
    return (82 * p) / wsum;
  }

  function weightedSplit(total, weights, rng, noise) {
    const w = weights.map((x) => Math.max(0.0001, x * Math.max(0.25, 1 + gauss(rng) * noise)));
    const sum = w.reduce((a, b) => a + b, 0);
    const raw = w.map((x) => (x / sum) * total);
    const out = raw.map(Math.floor);
    let rem = Math.round(total) - out.reduce((a, b) => a + b, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
    for (let k = 0; rem > 0 && k < order.length; k++, rem--) out[order[k][1]]++;
    return out;
  }

  function boxScore(ev, teamPts, rng) {
    const e = ev.eff;
    const c = ev.components;
    const starterShare = 0.8;
    const pts = weightedSplit(teamPts * starterShare, e.map((x) => x.actual ** 0.8 * (x.scoEff / 80) ** 1.5), rng, 0.25);
    const teamReb = 45 + (c.rebounding - 70) * 0.25 + gauss(rng) * 5;
    const reb = weightedSplit(teamReb * starterShare, e.map((x) => (x.reb / 60) ** 2), rng, 0.25);
    const ast = weightedSplit(teamPts * 0.24 * starterShare, e.map((x) => (x.pas / 60) ** 2.2 * (0.5 + x.actual / 30)), rng, 0.3);
    const stl = weightedSplit(Math.max(3, 7.5 + gauss(rng) * 2.5) * starterShare, e.map((x) => (x.pdf / 60) ** 2.5), rng, 0.4);
    const blk = weightedSplit(Math.max(1, 5 + (c.rim - 70) * 0.1 + gauss(rng) * 2) * starterShare, e.map((x) => (x.idf / 60) ** 3), rng, 0.4);
    const threes = weightedSplit(Math.max(4, 12 + (c.spacing - 70) * 0.3 + gauss(rng) * 3) * starterShare, e.map((x) => (x.sht / 60) ** 5 * Math.sqrt(x.actual)), rng, 0.35);
    return e.map((x, i) => ({
      name: x.p.name, pts: pts[i], reb: reb[i], ast: ast[i], stl: stl[i], blk: blk[i], tpm: Math.min(threes[i], Math.floor(pts[i] / 3)),
    }));
  }

  function playGame(evA, ratingB, home, rng, evB) {
    let margin = (evA.rating - ratingB) * SIM.K + (home ? SIM.HCA : -SIM.HCA) + gauss(rng) * SIM.SD;
    let ot = 0;
    if (Math.abs(margin) < 0.5) {
      ot = 1;
      margin = (rng() < 0.5 ? -1 : 1) * (1 + Math.floor(rng() * 7));
    }
    margin = Math.round(margin) || (rng() < 0.5 ? -1 : 1);
    let us = Math.round(106 + (evA.offense - 75) * 0.6 + gauss(rng) * 8 + margin * 0.45);
    let them = us - margin;
    if (them < 80) { us += 80 - them; them = 80; }
    if (ot) { us += 10; them += 10; }
    const game = { us, them, win: us > them, home, ot: !!ot, box: boxScore(evA, us, rng) };
    if (evB) game.oppBox = boxScore(evB, them, rng);
    return game;
  }

  function gameScore(s) {
    return s.pts + 1.2 * s.reb + 1.5 * s.ast + 2 * s.stl + 2 * s.blk;
  }

  function addTotals(totals, box) {
    for (const s of box) {
      const t = totals[s.name] || (totals[s.name] = { name: s.name, gp: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tpm: 0 });
      t.gp++;
      for (const k of ["pts", "reb", "ast", "stl", "blk", "tpm"]) t[k] += s[k];
    }
  }

  function simulateSeason(ev, seed = Date.now()) {
    const rng = mulberry32(seed);
    const franchises = Object.keys(DATA.TEAMS);
    const opps = franchises.map((f) => ({
      abbr: f,
      name: DATA.TEAMS[f].name,
      rating: clamp(SIM.LEAGUE_MEAN + gauss(rng) * SIM.LEAGUE_SD, SIM.LEAGUE_MEAN - 9, SIM.LEAGUE_MEAN + 9),
    }));
    opps.splice(Math.floor(rng() * opps.length), 1); // 29 opponents

    const schedule = [];
    for (const o of opps) schedule.push(o, o);
    while (schedule.length < 82) schedule.push(opps[Math.floor(rng() * opps.length)]);
    for (let i = schedule.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [schedule[i], schedule[j]] = [schedule[j], schedule[i]];
    }

    const games = [];
    let wins = 0, streak = 0, bestStreak = 0;
    schedule.forEach((opp, i) => {
      const g = playGame(ev, opp.rating, i % 2 === 0, rng);
      g.opp = opp;
      games.push(g);
      if (g.win) { wins++; streak++; bestStreak = Math.max(bestStreak, streak); } else streak = 0;
    });
    const ptsFor = games.reduce((s, g) => s + g.us, 0) / 82;
    const ptsAgainst = games.reduce((s, g) => s + g.them, 0) / 82;

    return { seed, wins, losses: 82 - wins, games, bestStreak, ptsFor, ptsAgainst };
  }

  function simulateHeadToHead(evA, evB, seed = Date.now()) {
    const rng = mulberry32(seed);
    const aHigher = evA.rating >= evB.rating;
    const homePattern = [1, 1, 0, 0, 1, 0, 1]; // relative to higher seed
    let a = 0, b = 0;
    const games = [];
    const totA = {}, totB = {};
    while (a < 4 && b < 4) {
      const hs = homePattern[a + b];
      const aHome = aHigher ? !!hs : !hs;
      const g = playGame(evA, evB.rating, aHome, rng, evB);
      games.push(g);
      addTotals(totA, g.box);
      addTotals(totB, g.oppBox);
      g.win ? a++ : b++;
    }
    const winnerTotals = a === 4 ? totA : totB;
    const mvp = Object.values(winnerTotals)
      .map((x) => ({ name: x.name, pts: x.pts / x.gp, reb: x.reb / x.gp, ast: x.ast / x.gp, stl: x.stl / x.gp, blk: x.blk / x.gp }))
      .sort((x, y) => gameScore(y) - gameScore(x))[0];
    const avgOf = (t) => Object.values(t).map((x) => ({
      name: x.name, pts: x.pts / x.gp, reb: x.reb / x.gp, ast: x.ast / x.gp, stl: x.stl / x.gp, blk: x.blk / x.gp, tpm: x.tpm / x.gp,
    }));
    return { seed, winsA: a, winsB: b, games, mvp, statsA: avgOf(totA), statsB: avgOf(totB) };
  }

  /** Best open slot for a player given the current lineup, with rating deltas per slot. */
  function slotOptions(slots, player) {
    const base = evaluate(slots, NEUTRAL_FILL).rating;
    const out = [];
    for (let i = 0; i < 5; i++) {
      if (slots[i]) continue;
      const next = slots.slice();
      next[i] = player;
      const r = evaluate(next, NEUTRAL_FILL).rating;
      out.push({ slot: i, rating: r, delta: r - base, dist: posDistance(player, i) });
    }
    out.sort((a, b) => b.rating - a.rating);
    return out;
  }

  /** Ratings after moving the player in `from` to each other slot (swapping if occupied). */
  function moveOptions(slots, from) {
    const base = evaluate(slots, NEUTRAL_FILL).rating;
    const out = [];
    for (let i = 0; i < 5; i++) {
      if (i === from) continue;
      const next = slots.slice();
      [next[i], next[from]] = [next[from], next[i]];
      const r = evaluate(next, NEUTRAL_FILL).rating;
      out.push({ slot: i, rating: r, delta: r - base, dist: posDistance(slots[from], i), swap: !!slots[i] });
    }
    out.sort((a, b) => b.rating - a.rating);
    return out;
  }

  const Engine = {
    POSITIONS, ATTRS, ATTR_LABELS, ARCHETYPES, MODES, BUCKETS, POOL, TEAM_ERAS, REPLACEMENTS, SIM, TUNE,
    buildPlayer, evaluate, spin, teamName, eraLabel, posDistance, slotOptions, moveOptions,
    expectedWins, simulateSeason, simulateHeadToHead, gameScore, mulberry32,
  };
  root.FVF = Engine;
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
})(typeof window !== "undefined" ? window : globalThis);
