(function () {
  const E = window.FVF;
  const D = window.FVF_DATA;
  const $app = document.getElementById("app");

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* storage unavailable */ } },
  };

  const SHORT = { sco: "SCO", sht: "3PT", pas: "PLY", reb: "REB", pdf: "PER D", idf: "RIM D" };

  const state = {
    view: "home",
    mode: "season",
    draftMode: E.MODES[store.get("fvf.draftMode", "decade")] ? store.get("fvf.draftMode", "decade") : "decade",
    teams: [],
    turn: 0,
    // Hard mode is picked on the home page before a game and locked for that game (state.hints).
    // Players who turned the old "Fit hints" toggle off start in Hard mode.
    hard: !!store.get("fvf.hard", store.get("fvf.hints", true) === false),
    hints: true,
    spinning: false,
    result: null,
    newBest: false,
    posFilter: "all", // roster filter: "all", "open" (fits an open spot) or a slot index 0-4
    rosterQuery: "", // roster name search; cleared on every spin
    landed: false, // the reel just stopped: play the landing animation on the next render only
    challenge: null, // incoming link challenge: { mode, seed, name, lineup }
    challengeLink: null, // link just created by this player
    poolQuery: "", // home page player search
    poolLimit: 20, // how many matches the player pool shows; "Show more" adds another page
  };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const f1 = (n) => n.toFixed(1);
  const sign = (n, d = 1) => (n >= 0 ? "+" : "−") + Math.abs(n).toFixed(d);
  const eraShort = (era) => (era === "All-Time" ? "All-Time" : /^\d{4}$/.test(era) ? "'" + E.eraLabel(era).slice(2) : "'" + era.slice(2));
  // Personal bests are kept per draft style; Decades keeps the original key.
  const bestKey = (dm) => (dm === "decade" ? "fvf.best" : `fvf.best.${dm}`);
  // "Single Year" or "Single Year, Hard mode": the rules the current game is played under.
  const rulesLabel = (mode = state.draftMode, hard = !state.hints) => E.MODES[mode].label + (hard ? ", Hard mode" : "");
  const colorFor = (v) => (v >= 85 ? "var(--good)" : v >= 70 ? "var(--ok)" : v >= 55 ? "var(--warn)" : "var(--bad)");
  const teamColors = (abbr) => (D.TEAMS[abbr] ? D.TEAMS[abbr].colors : ["#334", "#667"]);

  function pill(team, era) {
    const [c1, c2] = teamColors(team);
    return `<span class="team-pill"><i style="background:linear-gradient(135deg,${c1} 50%,${c2} 50%)"></i>${esc(team)} ${eraShort(era)}</span>`;
  }

  function newTeam(label) {
    return { label, slots: [null, null, null, null, null], rerolls: E.MODES[state.draftMode].rerolls, spin: null, selected: null, moving: null };
  }
  const cur = () => state.teams[state.turn];
  const takenKeys = () => new Set(state.teams.flatMap((t) => t.slots.filter(Boolean).map((p) => p.key)));
  const isFull = (t) => t.slots.every(Boolean);
  const draftDone = () => state.teams.length && state.teams.every(isFull);
  const picksMade = (t) => t.slots.filter(Boolean).length;

  // ---------- link challenges ----------
  // A challenge is just a URL: the draft style, a series seed and the five player ids, in the
  // hash so it never reaches the server. Player ids are "team-era-pid", unique across modes.
  const PLAYER_BY_ID = new Map();
  for (const m in E.BUCKETS) for (const b of E.BUCKETS[m]) for (const p of b.players) PLAYER_BY_ID.set(p.id, { p, mode: m });
  const cleanName = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 20);

  function challengeURL(team, name, seed, mode, hard) {
    const q = new URLSearchParams({ m: mode, s: String(seed), l: team.slots.map((p) => p.id).join(".") });
    if (hard) q.set("h", "1");
    if (name) q.set("n", name);
    return `${location.origin}/#c?${q}`;
  }

  // Returns null when the hash isn't a challenge, { error } when it is one we can't use.
  function parseChallenge(hash) {
    if (!hash.startsWith("#c?")) return null;
    const q = new URLSearchParams(hash.slice(3));
    const mode = q.get("m");
    const seed = Number(q.get("s"));
    const ids = (q.get("l") || "").split(".");
    if (!E.MODES[mode] || !Number.isInteger(seed) || seed < 0 || ids.length !== 5) return { error: "This challenge link is incomplete. Ask your friend to send it again." };
    const found = ids.map((id) => PLAYER_BY_ID.get(id));
    if (found.some((x) => !x || x.mode !== mode)) return { error: "This challenge uses players from an older version of the rosters. Ask your friend for a new link." };
    const lineup = found.map((x) => x.p);
    if (new Set(lineup.map((p) => p.key)).size !== 5) return { error: "This challenge link isn't valid." };
    return { mode, seed, name: cleanName(q.get("n")), lineup, hard: q.get("h") === "1" };
  }

  function openChallengeFromHash() {
    const c = parseChallenge(location.hash);
    if (!c) return false;
    state.challenge = c;
    state.result = null;
    if (!c.error) state.draftMode = c.mode; // for this game only; the saved draft style is untouched
    state.view = c.error ? "challenge-error" : "challenge-intro";
    return true;
  }

  function createChallenge() {
    const input = document.getElementById("ch-name");
    const name = cleanName(input ? input.value : "");
    store.set("fvf.name", name);
    const seed = Math.floor(Math.random() * 2 ** 31);
    state.challengeLink = challengeURL(state.teams[0], name, seed, state.draftMode, !state.hints);
    state.view = "challenge-link";
    render();
    window.scrollTo({ top: 0 });
  }

  function acceptChallenge() {
    const c = state.challenge;
    const them = newTeam(c.name || "Your friend");
    them.slots = c.lineup.slice();
    them.rerolls = 0;
    state.mode = "accept";
    state.posFilter = "all";
    state.rosterQuery = "";
    state.hints = !c.hard; // the challenger's setting, whatever this player normally uses
    state.teams = [them, newTeam("You")];
    state.turn = 1;
    state.result = null;
    state.view = "draft";
    render();
    window.scrollTo({ top: 0 });
  }

  // Phones get the native share sheet; desktops copy text plus link to the clipboard.
  function share(text, url, copiedMsg = "Copied. Paste it anywhere to share") {
    const touch = matchMedia("(pointer: coarse)").matches;
    if (touch && navigator.share) {
      navigator.share({ title: "Hardwood Synergy", text, url }).catch(() => {});
      return;
    }
    const full = text ? `${text}\n${url}` : url;
    if (navigator.clipboard) navigator.clipboard.writeText(full).then(() => toast(copiedMsg), () => toast("Couldn't copy"));
    else toast("Couldn't copy");
  }

  function toast(msg) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1800);
  }

  // ---------- actions ----------
  function goHome() {
    if (location.hash) history.replaceState(null, "", location.pathname);
    if (state.challenge) {
      state.challenge = null;
      const saved = store.get("fvf.draftMode", "decade");
      state.draftMode = E.MODES[saved] ? saved : "decade";
    }
    state.view = "home";
    render();
  }

  function startDraft(mode) {
    if (location.hash) history.replaceState(null, "", location.pathname); // a new draft leaves any challenge behind
    state.mode = mode;
    state.hints = !state.hard;
    state.posFilter = "all";
    state.rosterQuery = "";
    state.teams = mode === "h2h" ? [newTeam("Player 1"), newTeam("Player 2")] : [newTeam("Your Five")];
    state.turn = 0;
    state.result = null;
    state.view = "draft";
    render();
    window.scrollTo({ top: 0 });
  }

  function doSpin(isReroll) {
    const t = cur();
    if (state.spinning || isFull(t)) return;
    if (isReroll) {
      if (t.rerolls <= 0) return;
      t.rerolls--;
    }
    t.selected = null;
    t.moving = null;
    t.spin = null;
    state.rosterQuery = "";
    state.spinning = true;
    const final = E.spin(takenKeys(), Math.random, state.draftMode);
    const buckets = E.BUCKETS[state.draftMode];
    render();
    const reel = document.getElementById("reel");
    let tick = 0;
    const total = 18;
    const step = () => {
      tick++;
      if (tick < total) {
        const te = buckets[Math.floor(Math.random() * buckets.length)];
        paintReel(reel, te.team, te.era, "spinning");
        setTimeout(step, 35 + tick * tick * 0.9);
      } else {
        state.spinning = false;
        state.landed = true;
        t.spin = final;
        render();
      }
    };
    step();
  }

  function paintReel(el, team, era, phase = "") {
    if (!el) return;
    const [c1, c2] = teamColors(team);
    el.className = "reel" + (phase ? " " + phase : "");
    el.style.background = `linear-gradient(120deg, ${c1} 0%, ${c1} 55%, ${c2} 140%)`;
    el.innerHTML = `<div class="team">${esc(E.teamName(team, era))}</div><div class="era">${esc(E.eraLabel(era))}</div>`;
  }

  function selectPlayer(id) {
    const t = cur();
    if (!t.spin) return;
    const p = t.spin.players.find((x) => x.id === id);
    if (!p || takenKeys().has(p.key)) return;
    t.selected = t.selected === id ? null : id;
    t.moving = null;
    render();
  }

  function place(slot) {
    const t = cur();
    if (!t.spin || !t.selected || t.slots[slot]) return;
    const p = t.spin.players.find((x) => x.id === t.selected);
    t.slots[slot] = p;
    t.spin = null;
    t.selected = null;
    if (state.mode === "h2h") {
      const other = 1 - state.turn;
      if (!isFull(state.teams[other])) state.turn = other;
    }
    render();
  }

  // Clicking the court: place a drafted pick, pick up a player to move, or drop them (swapping if occupied).
  function slotClick(slot) {
    const t = cur();
    if (state.spinning) return;
    if (t.moving != null) {
      if (slot !== t.moving) [t.slots[slot], t.slots[t.moving]] = [t.slots[t.moving], t.slots[slot]];
      t.moving = null;
    } else if (t.selected && !t.slots[slot]) {
      return place(slot);
    } else if (t.slots[slot]) {
      t.moving = slot;
      t.selected = null;
    }
    render();
  }

  function simulate() {
    const seed = Math.floor(Math.random() * 2 ** 31);
    if (state.mode === "season") {
      const t = state.teams[0];
      const ev = E.evaluate(t.slots);
      const res = E.simulateSeason(ev, seed);
      state.result = { ev, res };
      const best = store.get(bestKey(state.draftMode), null);
      const better = !best || res.wins > best.wins;
      state.newBest = better;
      if (better) store.set(bestKey(state.draftMode), { wins: res.wins, lineup: t.slots.map((p) => p.name) });
      state.view = "season";
    } else {
      const [a, b] = state.teams;
      const evA = E.evaluate(a.slots);
      const evB = E.evaluate(b.slots);
      // A challenge always plays the series its link was made with, so the result can't be re-rolled.
      state.result = { evA, evB, res: E.simulateHeadToHead(evA, evB, state.mode === "accept" ? state.challenge.seed : seed) };
      state.view = "h2h";
    }
    render();
    window.scrollTo({ top: 0 });
  }

  function runDemo() {
    const pick = (name, team, era) => E.POOL.find((p) => p.name === name && p.team === team && p.era === era);
    state.mode = "h2h";
    const stat = newTeam("Stat Stack");
    stat.slots = [pick("Allen Iverson", "PHI", "2000s"), pick("Kobe Bryant", "LAL", "2000s"), pick("Michael Jordan", "CHI", "1990s"), pick("Carmelo Anthony", "DEN", "2000s"), pick("Kevin Durant", "GSW", "2010s")];
    const bal = newTeam("Balanced Five");
    bal.slots = [pick("John Stockton", "UTA", "1990s"), pick("Ray Allen", "OKC", "2000s"), pick("Kawhi Leonard", "SAS", "2010s"), pick("Dennis Rodman", "CHI", "1990s"), pick("Dikembe Mutombo", "ATL", "1990s")];
    state.teams = [stat, bal];
    simulate();
  }

  function copyResult() {
    let text;
    if (state.view === "season") {
      const { res } = state.result;
      const t = state.teams[0];
      const tag = res.wins === 82 ? "PERFECT 82-0" : `${res.wins}-${res.losses}`;
      text = `Hardwood Synergy (${rulesLabel()}): ${tag}\n` + t.slots.map((p, i) => `${E.POSITIONS[i]} ${p.name} (${p.team} ${E.eraLabel(p.era)})`).join("\n");
    } else {
      const { res } = state.result;
      const [a, b] = state.teams;
      text = `Hardwood Synergy: ${a.label} ${res.winsA}–${res.winsB} ${b.label}`;
      // Sharing a challenge result doubles as a challenge back, with the same five.
      if (state.mode === "accept") {
        const me = cleanName(store.get("fvf.name", ""));
        const theirs = state.challenge.name ? `${state.challenge.name}'s five` : "a friend's five";
        const won = res.winsB > res.winsA;
        text = `I ${won ? "beat" : "lost to"} ${theirs} ${res.winsB}–${res.winsA} on Hardwood Synergy (${rulesLabel()}). Think you can beat mine?`;
        return share(text, challengeURL(b, me, Math.floor(Math.random() * 2 ** 31), state.draftMode, !state.hints));
      }
    }
    share(text, location.origin + "/");
  }

  // ---------- event wiring ----------
  document.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    if (a === "home") goHome();
    else if (a === "start") startDraft(el.dataset.mode);
    else if (a === "draft-mode") { state.draftMode = el.dataset.dm; store.set("fvf.draftMode", state.draftMode); render(); }
    else if (a === "pos-filter") {
      state.posFilter = el.dataset.f === "all" || el.dataset.f === "open" ? el.dataset.f : Number(el.dataset.f);
      const t = cur();
      // Don't leave a player selected that the new filter hides.
      dropHiddenSelection();
      render();
    }
    else if (a === "pool-more") { state.poolLimit += POOL_PAGE; paintPool(); }
    else if (a === "roster-clear") { state.rosterQuery = ""; state.posFilter = "all"; render(); }
    else if (a === "pool-clear") { state.poolQuery = ""; state.poolLimit = POOL_PAGE; const q = document.getElementById("pool-q"); if (q) { q.value = ""; q.focus(); } paintPool(); }
    else if (a === "difficulty") { state.hard = el.dataset.hard === "1"; store.set("fvf.hard", state.hard); render(); }
    else if (a === "spin") doSpin(false);
    else if (a === "reroll") doSpin(true);
    else if (a === "slot") slotClick(Number(el.dataset.slot));
    else if (a === "edit-team") { state.turn = Number(el.dataset.idx); state.teams.forEach((x) => (x.moving = null)); render(); }
    else if (a === "select") selectPlayer(el.dataset.id);
    else if (a === "place") { ev.stopPropagation(); place(Number(el.dataset.slot)); }
    else if (a === "sim") simulate();
    else if (a === "resim") simulate();
    else if (a === "demo") runDemo();
    else if (a === "copy") copyResult();
    else if (a === "redraft") startDraft(state.mode);
    else if (a === "create-challenge") createChallenge();
    else if (a === "accept-challenge") acceptChallenge();
    else if (a === "copy-link") share("", state.challengeLink, "Link copied. Send it to your challenger");
    else if (a === "challenge-back") { state.challengeLink = challengeURL(state.teams[1], cleanName(store.get("fvf.name", "")), Math.floor(Math.random() * 2 ** 31), state.draftMode, !state.hints); state.view = "challenge-link"; render(); window.scrollTo({ top: 0 }); }
  });

  // Typing in the player search repaints only the results, so the input keeps focus.
  document.addEventListener("input", (ev) => {
    if (ev.target.id === "roster-q") {
      // The roster is part of the full render, so put focus and the caret back afterwards.
      const caret = ev.target.selectionStart;
      state.rosterQuery = ev.target.value;
      dropHiddenSelection();
      render();
      const q = document.getElementById("roster-q");
      if (q) { q.focus(); q.setSelectionRange(caret, caret); }
      return;
    }
    if (ev.target.id !== "pool-q") return;
    state.poolQuery = ev.target.value;
    state.poolLimit = POOL_PAGE;
    paintPool();
  });

  // ---------- player pool ----------
  // Every draftable player in a draft style, best first, with a lowercase, accent-free search
  // string (name, team, era, position, archetype). Built on first use per style.
  const POOL_PAGE = 20;
  const poolCache = {};
  const POS_NAMES = ["point guard", "shooting guard", "small forward", "power forward", "center"];
  const fold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function poolFor(mode) {
    if (!poolCache[mode]) {
      poolCache[mode] = E.BUCKETS[mode]
        .flatMap((b) => b.players)
        .sort((a, b) => b.ovr - a.ovr || a.name.localeCompare(b.name))
        .map((p) => ({ p, hay: fold([p.name, p.team, E.teamName(p.team, p.era), p.era, E.eraLabel(p.era), p.posLabel, ...p.pos.map((i) => POS_NAMES[i]), p.archLabel, p.role].join(" ")) }));
    }
    return poolCache[mode];
  }
  // Every word of the query must appear somewhere in the player's search string.
  function poolMatches() {
    const words = fold(state.poolQuery).split(/\s+/).filter(Boolean);
    const pool = poolFor(state.draftMode);
    return words.length ? pool.filter((x) => words.every((w) => x.hay.includes(w))) : pool;
  }

  function poolResultsHTML() {
    const matches = poolMatches();
    const shown = matches.slice(0, state.poolLimit);
    const q = state.poolQuery.trim();
    const n = (v) => v.toLocaleString("en-US");
    const status = !q
      ? `Top ${n(shown.length)} of ${n(matches.length)} players`
      : !matches.length
        ? `No players match “${esc(q)}”. <button class="linklike" data-action="pool-clear">Clear search</button>`
        : `${shown.length < matches.length ? `Showing ${n(shown.length)} of ` : ""}${n(matches.length)} match${matches.length === 1 ? "" : "es"} for “${esc(q)}”`;
    const rows = shown.map(({ p }, i) => `
      <li class="pool-row">
        <span class="pool-rank">${i + 1}</span>
        <span class="pool-ovr" style="color:${colorFor(p.ovr)}">${p.ovr}</span>
        <span class="pool-name"><b>${esc(p.name)}</b><span class="muted small">${esc(p.posLabel)} · ${esc(p.archLabel)}</span></span>
        ${pill(p.team, p.era)}
      </li>`).join("");
    const more = shown.length < matches.length
      ? `<button class="btn pool-more" data-action="pool-more">Show ${Math.min(POOL_PAGE, matches.length - shown.length)} more</button>` : "";
    return `<p class="muted small pool-status" role="status">${status}</p>${rows ? `<ol class="pool-list">${rows}</ol>` : ""}${more}`;
  }

  function paintPool() {
    const el = document.getElementById("pool-results");
    if (el) el.innerHTML = poolResultsHTML();
  }

  // ---------- views ----------
  function render() {
    if (state.view === "home") $app.innerHTML = viewHome();
    else if (state.view === "draft") $app.innerHTML = viewDraft();
    else if (state.view === "season") $app.innerHTML = viewSeason();
    else if (state.view === "h2h") $app.innerHTML = viewH2H();
    else if (state.view === "challenge-link") $app.innerHTML = viewChallengeLink();
    else if (state.view === "challenge-intro") $app.innerHTML = viewChallengeIntro();
    else if (state.view === "challenge-error") $app.innerHTML = viewChallengeError();
    if (state.view === "draft") {
      const t = cur();
      if (t && t.spin && !state.spinning) paintReel(document.getElementById("reel"), t.spin.team, t.spin.era, state.landed ? "landed" : "");
    }
    state.landed = false;
  }

  function viewHome() {
    const best = store.get(bestKey(state.draftMode), null);
    const dm = E.MODES[state.draftMode];
    const how = [
      ["One ball", "Ball handlers (creators) compete for the one ball; finishers (shooters, rollers, post scorers) end plays others create. Two handlers clash, a handler plus finishers fit."],
      ["Spacing", "Post scorers, slashers, and rim-runners lose efficiency when defenders can sag into the paint. They need shooters around them."],
      ["Playmaking", "Your best passer matters most. A second creator helps; a fifth one barely does."],
      ["Rim protection", "One anchor transforms a defense. No big at all and it's a layup line."],
      ["Weakest link", "Perimeter D is only as good as the guy they hunt on switches."],
      ["Positions", "Play people where they belong. A point guard at center costs you."],
      ["Chemistry badges", "Pick & Roll, Heliocentric, Inside-Out, Splash Brothers, Dirty Work, Too Many Cooks, Clogged Paint… combos push the rating up or down."],
      ["Real teammates", "Draft two guys who really played together on the same franchise and they get a Reunited bonus."],
    ];
    return `
      <section class="hero-home">
        <h1>HARDWOOD <span>SYNERGY</span></h1>
        <p>Spin a random franchise and era, draft one player from it, repeat five times. Stacking scorers won't get you to 82-0 — fit will.</p>
      </section>
      <section class="draft-modes" aria-label="Draft style">
        <div class="seg" role="radiogroup">
          ${Object.entries(E.MODES).map(([k, m]) => `
            <button class="seg-btn ${k === state.draftMode ? "on" : ""}" role="radio" aria-checked="${k === state.draftMode}" data-action="draft-mode" data-dm="${k}">
              <b>${m.label}</b><span>${m.rerolls ? `${m.rerolls} rerolls` : "No rerolls"}</span>
            </button>`).join("")}
        </div>
        <p class="muted small">${esc(dm.blurb)}</p>
        <div class="seg two" role="radiogroup" aria-label="Difficulty">
          ${[[false, "Normal", "Fit hints shown"], [true, "Hard", "No hints"]].map(([h, label, sub]) => `
            <button class="seg-btn ${h === state.hard ? "on" : ""}" role="radio" aria-checked="${h === state.hard}" data-action="difficulty" data-hard="${h ? 1 : 0}">
              <b>${label}</b><span>${sub}</span>
            </button>`).join("")}
        </div>
        <p class="muted small">${state.hard ? "No rating changes, best spots or projected record while you draft. Locked in once the draft starts." : "See how each player changes your team rating, the best spot for them and your projected record. Locked in once the draft starts."}</p>
      </section>
      <section class="modes">
        <button class="mode" data-action="start" data-mode="season">
          <span class="tag">Solo</span>
          <h3>Chase 82-0</h3>
          <p>Draft a starting five and play an 82-game season against the league.</p>
          ${best ? `<span class="best">Your best (${dm.label}): ${best.wins}-${82 - best.wins}</span>` : ""}
        </button>
        <button class="mode" data-action="start" data-mode="h2h">
          <span class="tag">2 players · same device</span>
          <h3>Head to Head</h3>
          <p>Take turns spinning and drafting. Then your fives meet in a best-of-seven series.</p>
        </button>
        <button class="mode" data-action="start" data-mode="create">
          <span class="tag">2 players · send a link</span>
          <h3>Challenge a Friend</h3>
          <p>Draft your five and get a link. Your friend drafts against it, and the series plays out on their screen.</p>
        </button>
      </section>
      <section class="panel">
        <div class="section-title">How team chemistry works</div>
        <div class="how">${how.map(([b, s]) => `<div class="item"><b>${b}</b><span>${s}</span></div>`).join("")}</div>
        <div class="demo-cta">
          <button class="btn" data-action="demo">See it in action →</button>
          <span class="muted small">Jordan, Kobe, Iverson, Melo &amp; Durant vs Stockton, Ray Allen, Kawhi, Rodman &amp; Mutombo.</span>
        </div>
      </section>
      <section class="panel pool">
        <div class="section-title">Player pool · ${esc(dm.label)}</div>
        <input id="pool-q" class="text-input" type="search" value="${esc(state.poolQuery)}" placeholder="Search name, team, era, position…" aria-label="Search players" aria-controls="pool-results" autocomplete="off" spellcheck="false" />
        <div id="pool-results">${poolResultsHTML()}</div>
      </section>`;
  }

  function viewDraft() {
    const t = cur();
    const done = draftDone();
    const isH2H = state.mode === "h2h";
    const isAccept = state.mode === "accept";
    const ev = E.evaluate(t.slots);

    let head;
    if (done) {
      head = `<h2>Draft complete</h2>`;
    } else {
      head = `
        <h2>Pick ${picksMade(t) + 1} of 5</h2>
        ${isH2H ? `<span class="turn-chip ${state.turn ? "p2" : ""}">${esc(t.label)} on the clock</span>` : ""}
        <span class="spacer"></span>
        <span class="mode-chip">${esc(E.MODES[state.draftMode].label)}</span>
        ${state.hints ? "" : `<span class="mode-chip hard">Hard mode</span>`}
        ${E.MODES[state.draftMode].rerolls ? `<span class="muted small">Rerolls left: <b>${t.rerolls}</b></span>` : ""}`;
    }

    const selected = t.spin && t.selected ? t.spin.players.find((p) => p.id === t.selected) : null;
    const options = t.moving != null ? E.moveOptions(t.slots, t.moving) : selected ? E.slotOptions(t.slots, selected) : [];

    let switcher = "";
    if (done && isH2H) {
      switcher = `<div class="row" style="margin-bottom:10px">${state.teams.map((x, i) =>
        `<button class="btn ${i === state.turn ? "primary" : ""}" data-action="edit-team" data-idx="${i}">Edit ${esc(x.label)}</button>`).join("")}</div>`;
    }
    const courtHint = picksMade(t) === 0 ? "" : t.moving != null
      ? `Moving <b>${esc(t.slots[t.moving].name)}</b> — click a spot to move there (or swap), or click them again to cancel.`
      : "Tip: click a player on the court to move them to another position.";

    let main = `<div class="draft-head">${head}</div>` + switcher + courtHTML(t, options) +
      (courtHint ? `<p class="muted small court-hint">${courtHint}</p>` : "");

    if (done && state.mode === "create") {
      main += `
        <div class="panel challenge-make" style="margin-top:14px;text-align:center">
          <p class="muted" style="margin-top:0">Your five is set. Name your team so your friend knows who sent it.</p>
          <input id="ch-name" class="text-input" maxlength="20" placeholder="Your name (optional)" value="${esc(store.get("fvf.name", ""))}" autocomplete="nickname" />
          <button class="btn primary big" data-action="create-challenge">Get challenge link</button>
        </div>`;
    } else if (done) {
      main += `
        <div class="panel" style="margin-top:14px;text-align:center">
          <p class="muted" style="margin-top:0">${isH2H || isAccept ? "Both lineups are set." : "Your starting five is set."}</p>
          <button class="btn primary big" data-action="sim">${isH2H || isAccept ? "Play the series" : "Sim the season"}</button>
        </div>`;
    } else {
      main += spinHTML(t) + (t.spin && !state.spinning ? rosterHTML(t, selected, options) : "");
    }

    let side = chemPanelHTML(ev, { title: isH2H ? esc(t.label) : "Team Chemistry", projection: !isH2H && !isAccept });
    if (isH2H || isAccept) {
      const o = state.teams[1 - state.turn];
      const oev = E.evaluate(o.slots);
      side += `
        <div class="panel">
          <div class="section-title" style="font-size:20px">${esc(o.label)}</div>
          <div class="opp-mini">
            ${o.slots.map((p, i) => `<div class="line"><span><b style="color:var(--accent2)">${E.POSITIONS[i]}</b> ${p ? esc(p.name) : '<span class="muted">—</span>'}</span>${p ? pill(p.team, p.era) : ""}</div>`).join("")}
            <div class="line" style="margin-top:6px"><span class="muted">Team rating</span><b>${f1(oev.rating)}</b></div>
          </div>
        </div>`;
    }

    return `<div class="draft"><div>${main}</div><aside class="draft-side">${side}</aside></div>`;
  }

  const SLOT_XY = [
    [50, 17], // PG
    [17, 40], // SG
    [83, 40], // SF
    [31, 76], // PF
    [69, 76], // C
  ];

  function courtLines() {
    return `<svg class="lines" viewBox="0 0 155 100" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="var(--court-line)" stroke-width="0.6">
        <rect x="2" y="2" width="151" height="96" rx="1"/>
        <path d="M 60 2 A 17.5 11 0 0 0 95 2"/>
        <rect x="58" y="62" width="39" height="36"/>
        <path d="M 65 62 A 12.5 9 0 0 1 90 62"/>
        <path d="M 15 98 L 15 78 A 62.5 58 0 0 1 140 78 L 140 98"/>
        <circle cx="77.5" cy="91" r="2"/>
        <line x1="72" y1="94" x2="83" y2="94"/>
      </g>
    </svg>`;
  }

  function courtHTML(team, options) {
    const optBySlot = {};
    options.forEach((o, i) => (optBySlot[o.slot] = { ...o, best: i === 0 }));
    const deltaHTML = (o) => (state.hints ? `<span class="delta ${o.delta >= 0 ? "pos" : "neg"}">${sign(o.delta)}</span>` : "");
    const posWarn = (dist) => (dist >= 2 ? `<div class="oop">Way out of position</div>` : dist === 1 ? `<div class="oop" style="color:var(--muted)">Slightly out of position</div>` : "");
    const slots = team.slots.map((p, i) => {
      const [x, y] = SLOT_XY[i];
      const style = `left:${x}%;top:${y}%`;
      const o = optBySlot[i];
      const best = o && o.best && state.hints ? "best" : "";
      if (p) {
        const cls = team.moving === i ? "moving" : o ? `target ${best}` : "";
        return `<button class="slot filled ${cls}" style="${style}" data-action="slot" data-slot="${i}">
          <div class="pos-label">${E.POSITIONS[i]} ${o ? deltaHTML(o) : `<span class="muted small" style="font-family:var(--body)">${p.ovr}</span>`}</div>
          <div class="pname">${esc(p.name)}</div>
          <div class="meta">${o ? `<span class="small" style="color:var(--accent2)">Swap</span>` : pill(p.team, p.era)}</div>
          ${o ? "" : posWarn(E.posDistance(p, i))}
        </button>`;
      }
      if (o) {
        return `<button class="slot empty target ${best}" style="${style}" data-action="slot" data-slot="${i}">
          <div class="pos-label">${E.POSITIONS[i]} ${deltaHTML(o)}</div>
          <div class="pname">${team.moving != null ? "Move here" : "Place here"}</div>
          ${posWarn(o.dist)}
        </button>`;
      }
      return `<div class="slot empty" style="${style}">
        <div class="pos-label">${E.POSITIONS[i]}</div>
        <div class="pname">Open</div>
      </div>`;
    });
    return `<div class="court">${courtLines()}${slots.join("")}</div>`;
  }

  function spinHTML(t) {
    let reel;
    const target = { alltime: "a franchise", decade: "a franchise + decade", year: "a franchise + season" }[state.draftMode];
    if (!t.spin && !state.spinning) reel = `<div class="reel idle" id="reel">Spin for ${target}</div>`;
    else reel = `<div class="reel" id="reel"></div>`;
    let actions;
    if (state.spinning) actions = `<button class="btn primary big" disabled>Spinning…</button>`;
    else if (!t.spin) actions = `<button class="btn primary big" data-action="spin">Spin</button>`;
    else
      actions = `
        <span class="muted">Pick a player, then choose a spot on the floor.</span>
        <span class="spacer"></span>
        ${E.MODES[state.draftMode].rerolls ? `<button class="btn" data-action="reroll" ${t.rerolls ? "" : "disabled"}>↻ Reroll (${t.rerolls})</button>` : ""}`;
    return `<div class="spinbox">${reel}<div class="spin-actions">${actions}</div></div>`;
  }

  // A roster player matches the search if every word appears in their name, position or archetype.
  function matchesQuery(p, q = state.rosterQuery) {
    const words = fold(q).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fold([p.name, p.posLabel, ...p.pos.map((i) => POS_NAMES[i]), p.archLabel, p.role].join(" "));
    return words.every((w) => hay.includes(w));
  }

  // Don't leave a player selected that the position filter or search now hides.
  function dropHiddenSelection() {
    const t = cur();
    if (!t || !t.selected || !t.spin) return;
    const p = t.spin.players.find((x) => x.id === t.selected);
    if (!matchesFilter(p, t) || !(p && matchesQuery(p))) t.selected = null;
  }

  // A player matches a position if it is one of their listed positions (SF/PF counts for both).
  function matchesFilter(p, t, f = state.posFilter) {
    if (!p || f === "all") return true;
    if (f === "open") return p.pos.some((i) => !t.slots[i]);
    return p.pos.includes(f);
  }

  function filterBarHTML(t, players) {
    const count = (f) => players.filter((p) => matchesFilter(p, t, f)).length;
    const chip = (f, label, title) => {
      const n = count(f);
      const on = state.posFilter === f;
      return `<button class="chip ${on ? "on" : ""}" data-action="pos-filter" data-f="${f}" aria-pressed="${on}" ${n || on ? "" : "disabled"} title="${title}">${label} <span>${n}</span></button>`;
    };
    return `<div class="filters" role="group" aria-label="Filter by position">
      <input id="roster-q" class="text-input roster-q" type="search" value="${esc(state.rosterQuery)}" placeholder="Search this roster" aria-label="Search this roster" autocomplete="off" spellcheck="false" />
      ${chip("all", "All", "Every player on this roster")}
      ${E.POSITIONS.map((pos, i) => chip(i, pos, `Players who play ${pos}`)).join("")}
      ${chip("open", "Open spots", "Players whose position is still open in your lineup")}
    </div>`;
  }

  function rosterHTML(t, selected, selOptions) {
    const taken = takenKeys();
    const all = [...t.spin.players].sort((a, b) => b.ovr - a.ovr);
    const searched = all.filter((p) => matchesQuery(p));
    const players = searched.filter((p) => matchesFilter(p, t));
    const cards = players.map((p) => {
      const isTaken = taken.has(p.key);
      const isSel = selected && selected.id === p.id;
      const opts = isSel ? selOptions : isTaken ? [] : E.slotOptions(t.slots, p);
      const best = opts[0];
      let fit = "";
      if (state.hints && best && !isTaken) {
        const cls = best.delta > 0.05 ? "g" : best.delta < -0.05 ? "b" : "n";
        fit = `<span class="fit ${cls}" title="Best change to your team rating (at ${E.POSITIONS[best.slot]})">${sign(best.delta)} @ ${E.POSITIONS[best.slot]}</span>`;
      }
      const bars = E.ATTRS.map((k) => `
        <div class="bar" title="${E.ATTR_LABELS[k]}: ${p[k]}">
          <label><span>${SHORT[k]}</span><span>${p[k]}</span></label>
          <div class="track"><div class="fill" style="width:${p[k]}%;background:${colorFor(p[k])}"></div></div>
        </div>`).join("");
      let place = "";
      if (isSel) {
        place = `<div class="place"><span class="muted small" style="width:100%">Place ${esc(p.name)} at:</span>` +
          selOptions.map((o, i) => `
            <button class="btn ${i === 0 && state.hints ? "best" : ""}" data-action="place" data-slot="${o.slot}">
              ${E.POSITIONS[o.slot]} ${state.hints ? `<span class="d ${o.delta >= 0 ? "pos" : "neg"}">${sign(o.delta)}</span>` : ""}
              ${o.dist >= 2 ? `<span class="small" style="color:var(--warn)">⚠</span>` : ""}
            </button>`).join("") + `</div>`;
      }
      return `
        <div class="pcard ${isSel ? "selected" : ""} ${isTaken ? "taken" : ""}" ${isTaken ? "" : `data-action="select" data-id="${p.id}"`} role="button" tabindex="0">
          <div class="pc-top">
            <div class="ovr ${p.ovr >= 93 ? "elite" : ""}">${p.ovr}</div>
            <div>
              <div class="pc-name">${esc(p.name)}${isTaken ? ' <span class="muted small">(taken)</span>' : ""}</div>
              <div class="pc-meta">${esc(p.posLabel)} · ${esc(p.archLabel)} · ${p.from && state.draftMode !== "year" ? `${p.from - 1}–${String(p.to).slice(2)} · ` : ""}<span title="Usage ${p.usg}%: ${Math.round(p.onUsg)}% on the ball (creating), ${Math.round(p.finUsg)}% finishing plays others create">Usage ${p.usg}%</span></div>
              <div class="pc-meta"><span class="role-tag ${p.ball >= 0.7 ? "handler" : p.ball <= 0.35 ? "finisher" : "hybrid"}">${p.role}</span> <span class="muted small">${Math.round(p.ball * 100)}% of touches on-ball</span></div>
            </div>
            ${fit}
          </div>
          <div class="bars">${bars}</div>
          ${place}
        </div>`;
    });
    const label = state.posFilter === "all" ? "players" : state.posFilter === "open" ? "players for your open spots" : `${E.POSITIONS[state.posFilter]}s`;
    const q = state.rosterQuery.trim();
    const empty = players.length ? "" : `
      <div class="panel filter-empty">No ${label}${q ? ` matching “${esc(q)}”` : ""} on this roster. <button class="linklike" data-action="roster-clear">Show everyone</button></div>`;
    return filterBarHTML(t, searched) + empty + `<div class="roster">${cards.join("")}</div>`;
  }

  function meter(label, v, title) {
    const w = Math.max(0, Math.min(100, v));
    return `<div class="meter" title="${esc(title || label)}"><span>${label}</span><div class="track"><div class="fill" style="width:${w}%;background:${colorFor(v)}"></div></div><span class="v">${Math.round(v)}</span></div>`;
  }

  function chemPanelHTML(ev, { title = "Team Chemistry", projection = false } = {}) {
    const c = ev.components;
    const partial = ev.players.some((p) => p.replacement);
    const pool = (label, v, cap, color, note, title) => `
        <div class="budget" title="${esc(title)}">
          <div class="row"><span>${label}</span><span class="spacer"></span><b style="color:${color}">${Math.round(v)}% <span class="muted" style="font-weight:500">/ ${Math.round(cap)}%</span></b></div>
          <div class="track"><div class="fill" style="width:${Math.min(100, (v / (cap * 2)) * 100)}%;background:${color}"></div><div class="cap" style="left:50%"></div></div>
          <span class="muted">${note}</span>
        </div>`;
    const ON = ev.onBall, FIN = ev.finishing;
    const onColor = ON > ev.onBudget * 1.2 ? "var(--bad)" : ON > ev.onBudget ? "var(--warn)" : ON < 30 ? "var(--warn)" : "var(--good)";
    const onNote = partial ? "Includes replacement players in empty spots"
      : ON > ev.onBudget ? `${Math.round(ON - ev.onBudget)}% more ball-handling than there are possessions`
      : ON < 30 ? "Nobody to create shots" : "Room for everyone who needs the ball";
    const finColor = FIN > ev.finBudget ? "var(--warn)" : "var(--good)";
    const finNote = FIN > ev.finBudget ? "More finishers than chances to finish" : "Finishers get fed";
    const xw = Math.round(E.expectedWins(ev.rating));
    const chem = [...ev.chemistry].sort((a, b) => b.value - a.value);
    return `
      <div class="panel chem">
        <div class="section-title" style="font-size:20px">${title}</div>
        <div class="tr">
          <div class="tr-num">${f1(ev.rating)}</div>
          <div class="tr-label"><b>Team rating</b>Raw talent: ${ev.rawTalent ? f1(ev.rawTalent) + " avg OVR" : "—"}</div>
        </div>
        ${projection && state.hints && ev.rawTalent ? `<div class="proj">Projected pace: <b>~${xw}-${82 - xw}</b></div>` : ""}
        ${pool("On-ball (handlers)", ON, ev.onBudget, onColor, onNote, "Usage that starts with the ball in someone's hands. There's only one ball — extra handlers get pushed off it.")}
        ${pool("Finishing", FIN, ev.finBudget, finColor, finNote, "Usage from catch-and-shoot, rolls, cuts and post-ups. Finishers share nicely but need a passer to feed them.")}
        <h4><span>Offense</span><span>${f1(ev.offense)}</span></h4>
        ${meter("Shot creation", c.creation, "Usage-weighted scoring quality, adjusted for spacing")}
        ${meter("Gravity", c.gravity, "Scoring threat across all five — non-scorers let defenders help elsewhere")}
        ${meter("Spacing", c.spacing, "Top four shooters on the floor")}
        ${meter("Playmaking", c.playmaking, "Best passer counts most")}
        ${meter("Off-ball fit", c.offBall, "How useful players are when they don't have the ball")}
        <h4><span>Defense</span><span>${f1(ev.defense)}</span></h4>
        ${meter("Rim protection", c.rim, "Best rim protector counts most")}
        ${meter("Perimeter D", c.perimeter, "Guards and wings, with a weakest-link penalty")}
        ${meter("Rebounding", c.rebounding)}
        <h4><span>Chemistry</span><span class="${ev.chemTotal >= 0 ? "pos" : "neg"}">${sign(ev.chemTotal)}</span></h4>
        <div class="badges">
          ${chem.length ? chem.map((b) => `
            <div class="badge ${b.value >= 0 ? "plus" : "minus"}">
              <span class="val ${b.value >= 0 ? "pos" : "neg"}">${sign(b.value)}</span>
              <div><b>${esc(b.name)}</b><div class="desc">${esc(b.desc)}</div></div>
            </div>`).join("") : `<span class="muted small">No chemistry effects yet.</span>`}
        </div>
        ${partial ? `<div class="note">Empty spots are filled with replacement-level players for these numbers.</div>` : ""}
      </div>`;
  }

  function lineupList(team) {
    return `<div class="lineup-list">${team.slots.map((p, i) => `
      <div class="li"><span class="p">${E.POSITIONS[i]}</span><b>${esc(p.name)}</b><span class="spacer"></span>${pill(p.team, p.era)}</div>`).join("")}</div>`;
  }

  function statsTable(rows, mvpName) {
    return `<div class="table-wrap"><table class="stats">
      <thead><tr><th>Player</th><th>PTS</th><th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>3PM</th></tr></thead>
      <tbody>${rows.map((r) => `
        <tr class="${r.name === mvpName ? "mvp" : ""}"><td>${esc(r.name)}</td>
        <td>${f1(r.pts)}</td><td>${f1(r.reb)}</td><td>${f1(r.ast)}</td><td>${f1(r.stl)}</td><td>${f1(r.blk)}</td><td>${f1(r.tpm)}</td></tr>`).join("")}
      </tbody></table></div>`;
  }

  function viewSeason() {
    const { ev, res } = state.result;
    const t = state.teams[0];
    const perfect = res.wins === 82;

    const strip = res.games.map((g, i) =>
      `<div class="g ${g.win ? "" : "l"}" title="G${i + 1} ${g.home ? "vs" : "@"} ${esc(g.opp.abbr)}: ${g.win ? "W" : "L"} ${g.us}-${g.them}${g.ot ? " (OT)" : ""}"></div>`).join("");

    const net = res.ptsFor - res.ptsAgainst;
    return `
      <section class="result-hero">
        <div class="record ${perfect ? "perfect" : ""}">${res.wins}–${res.losses}</div>
        ${perfect ? `<div class="verdict champ">PERFECT SEASON</div>` : ""}
        <div class="sub">Longest win streak ${res.bestStreak} · ${f1(res.ptsFor)} PPG · ${sign(net)} net rating</div>
        ${state.newBest ? `<span class="pb">New personal best</span>` : ""}
      </section>
      <div class="strip" aria-label="Game-by-game results">${strip}</div>
      <div class="results-grid">
        <div style="display:flex;flex-direction:column;gap:18px">
          <div class="panel"><div class="section-title">Starting five</div>${lineupList(t)}</div>
        </div>
        <aside>${chemPanelHTML(ev, { title: "Why it went this way" })}</aside>
      </div>
      <div class="actions">
        <button class="btn primary" data-action="resim">↻ Run it back</button>
        <button class="btn" data-action="redraft">New draft</button>
        <button class="btn" data-action="copy">Share result</button>
      </div>`;
  }

  function viewH2H() {
    const { evA, evB, res } = state.result;
    const [a, b] = state.teams;
    const aWon = res.winsA === 4;
    const winner = aWon ? a : b;
    const winEv = aWon ? evA : evB;
    const loseEv = aWon ? evB : evA;

    const rows = [
      ["Raw talent", evA.rawTalent, evB.rawTalent],
      ["Offense", evA.offense, evB.offense],
      ["Defense", evA.defense, evB.defense],
      ["Chemistry", evA.chemTotal, evB.chemTotal],
      ["Team rating", evA.rating, evB.rating],
    ];
    const compare = `<table class="compare">${rows.map(([l, x, y]) => `
      <tr><td class="${x > y ? "win" : ""}">${l === "Chemistry" ? sign(x) : f1(x)}</td><td class="lbl">${l}</td><td class="${y > x ? "win" : ""}">${l === "Chemistry" ? sign(y) : f1(y)}</td></tr>`).join("")}</table>`;

    let insight;
    if (winEv.rawTalent < loseEv.rawTalent) {
      insight = `<b>${esc(winner.label)}</b> won with less raw talent (${f1(winEv.rawTalent)} vs ${f1(loseEv.rawTalent)} avg OVR). Fit beat firepower.`;
    } else if (winEv.rating < loseEv.rating) {
      insight = `Upset! <b>${esc(winner.label)}</b> had the lower team rating but got hot at the right time.`;
    } else {
      insight = `<b>${esc(winner.label)}</b> had both the talent and the fit.`;
    }

    const top = (box) => box.reduce((m, s) => (s.pts > m.pts ? s : m), box[0]);
    const games = res.games.map((g, i) => {
      const ta = top(g.box), tb = top(g.oppBox);
      return `<div class="gl">
        <span class="muted small">G${i + 1}</span>
        <div class="top">${esc(ta.name)} ${ta.pts}</div>
        <div class="sc"><span class="${g.win ? "pos" : ""}">${g.us}</span> – <span class="${g.win ? "" : "pos"}">${g.them}</span>${g.ot ? '<span class="small muted"> OT</span>' : ""}</div>
        <div class="top r">${esc(tb.name)} ${tb.pts}</div>
      </div>`;
    }).join("");

    return `
      <section class="result-hero">
        <div class="vs">
          <div class="tname r">${esc(a.label)}</div>
          <div class="record" style="font-size:clamp(70px,16vw,140px)">${res.winsA}–${res.winsB}</div>
          <div class="tname">${esc(b.label)}</div>
        </div>
        <div class="verdict champ">${winner.label === "You" ? "You win" : `${esc(winner.label)} wins`} the series</div>
        <div class="sub">Series MVP: ${esc(res.mvp.name)} · ${f1(res.mvp.pts)} pts, ${f1(res.mvp.reb)} reb, ${f1(res.mvp.ast)} ast</div>
        <div class="insight">${insight}</div>
      </section>
      <div class="two" style="margin-top:18px">
        <div class="panel"><div class="section-title">Tale of the tape</div>
          <div class="vs" style="margin-bottom:6px"><b>${esc(a.label)}</b><span></span><b style="text-align:right">${esc(b.label)}</b></div>
          ${compare}
        </div>
        <div class="panel"><div class="section-title">Games</div><div class="gamelist">${games}</div></div>
      </div>
      <div class="two" style="margin-top:18px">
        <div style="display:flex;flex-direction:column;gap:18px">
          <div class="panel"><div class="section-title">${esc(a.label)}</div>${lineupList(a)}<div style="margin-top:12px">${statsTable(res.statsA, res.mvp.name)}</div></div>
          ${chemPanelHTML(evA, { title: esc(a.label) + " chemistry" })}
        </div>
        <div style="display:flex;flex-direction:column;gap:18px">
          <div class="panel"><div class="section-title">${esc(b.label)}</div>${lineupList(b)}<div style="margin-top:12px">${statsTable(res.statsB, res.mvp.name)}</div></div>
          ${chemPanelHTML(evB, { title: esc(b.label) + " chemistry" })}
        </div>
      </div>
      <div class="actions">
        ${state.mode === "accept" ? `
        <button class="btn primary" data-action="copy">Share result &amp; challenge back</button>
        <button class="btn" data-action="start" data-mode="create">Draft a new challenge</button>
        <button class="btn" data-action="home">Home</button>` : `
        <button class="btn primary" data-action="resim">↻ Rematch</button>
        <button class="btn" data-action="redraft">New draft</button>
        <button class="btn" data-action="copy">Share result</button>`}
      </div>`;
  }

  function viewChallengeLink() {
    const t = state.mode === "accept" ? state.teams[1] : state.teams[0];
    return `
      <section class="page-narrow">
        <div class="result-hero">
          <div class="verdict champ">Challenge ready</div>
          <p class="muted">Send this link to your friend. They'll see your five, draft their own with the same rules (${esc(rulesLabel())}, ${E.MODES[state.draftMode].rerolls || "no"} rerolls), and the series plays out on their screen. The result is locked in: everyone who opens the link gets the same series for the same lineups.</p>
        </div>
        <div class="link-box">
          <input class="text-input" id="ch-link" readonly value="${esc(state.challengeLink)}" aria-label="Challenge link" />
          <button class="btn primary" data-action="copy-link">Copy link</button>
        </div>
        <div class="panel" style="margin-top:18px"><div class="section-title">Your five</div>${lineupList(t)}</div>
        <div class="actions">
          <button class="btn" data-action="start" data-mode="create">Draft another challenge</button>
          <button class="btn" data-action="home">Home</button>
        </div>
      </section>`;
  }

  function viewChallengeIntro() {
    const c = state.challenge;
    const dm = E.MODES[c.mode];
    const them = { slots: c.lineup };
    return `
      <section class="page-narrow">
        <div class="result-hero">
          <div class="verdict champ">${c.name ? `${esc(c.name)} challenged you` : "You've been challenged"}</div>
          <p class="muted">Draft a starting five to beat this one. Same rules: <b>${esc(dm.label)}</b>, ${dm.rerolls || "no"} rerolls${c.hard ? ", <b>Hard mode</b> (no fit hints)" : ""}. Their players are off the board. When you're done, your fives play a best-of-seven.</p>
        </div>
        <div class="panel"><div class="section-title">${c.name ? `${esc(c.name)}'s five` : "Their five"}</div>${lineupList(them)}</div>
        <div class="actions">
          <button class="btn primary big" data-action="accept-challenge">Draft your five</button>
        </div>
        <p class="muted small" style="text-align:center">New here? The <button class="linklike" data-action="home">home page</button> explains how team chemistry works.</p>
      </section>`;
  }

  function viewChallengeError() {
    return `
      <section class="page-narrow">
        <div class="result-hero">
          <div class="verdict">Can't open this challenge</div>
          <p class="muted">${esc(state.challenge.error)}</p>
        </div>
        <div class="actions"><button class="btn primary" data-action="home">Play Hardwood Synergy</button></div>
      </section>`;
  }

  window.addEventListener("hashchange", () => { if (openChallengeFromHash()) { render(); window.scrollTo({ top: 0 }); } });
  openChallengeFromHash();
  render();
})();
