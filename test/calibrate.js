// Prints ratings for reference lineups + draft distributions. Run: node test/calibrate.js
const E = require("../js/engine.js");
const find = (name, team, era) => {
  const p = E.POOL.find((p) => p.name === name && (!team || p.team === team) && (!era || p.era === era));
  if (!p) throw new Error("missing " + name);
  return p;
};
const L = (arr) => arr.map(([n, t, e]) => find(n, t, e));
const show = (label, slots) => {
  const ev = E.evaluate(slots);
  const c = ev.components;
  console.log(
    label.padEnd(24),
    "TR", ev.rating.toFixed(1), "O", ev.offense.toFixed(1), "D", ev.defense.toFixed(1),
    "talent", ev.rawTalent.toFixed(1), "U", ev.usageTotal, "on", ev.onBall.toFixed(0), "clash", ev.clash.toFixed(1),
    "xW", E.expectedWins(ev.rating).toFixed(1),
    "|", ev.chemistry.map((b) => `${b.name}(${b.value > 0 ? "+" : ""}${b.value})`).join(" ")
  );
  if (process.env.V) console.log("   ", Object.entries(c).map(([k, v]) => `${k}:${v.toFixed(0)}`).join(" "));
  return ev;
};
const lineups = {
  "Iso stack": L([["Allen Iverson", "PHI", "2000s"], ["Kobe Bryant", "LAL", "2000s"], ["Michael Jordan", "CHI", "1990s"], ["Carmelo Anthony", "DEN", "2000s"], ["Kevin Durant", "GSW", "2010s"]]),
  "Balanced (lower OVR)": L([["John Stockton", "UTA", "1990s"], ["Ray Allen", "OKC", "2000s"], ["Kawhi Leonard", "SAS", "2010s"], ["Dennis Rodman", "CHI", "1990s"], ["Dikembe Mutombo", "ATL", "1990s"]]),
  "Role players": L([["Mike Conley", "MEM", "2010s"], ["Klay Thompson", "GSW", "2010s"], ["Shawn Marion", "PHX", "2000s"], ["Draymond Green", "GSW", "2010s"], ["Rudy Gobert", "UTA", "2010s"]]),
  "GOAT stack": L([["Magic Johnson", "LAL", "1980s"], ["Michael Jordan", "CHI", "1990s"], ["Larry Bird", "BOS", "1980s"], ["Tim Duncan", "SAS", "2000s"], ["Hakeem Olajuwon", "HOU", "1990s"]]),
  "Smart superteam": L([["Stephen Curry", "GSW", "2010s"], ["Michael Jordan", "CHI", "1990s"], ["Kawhi Leonard", "SAS", "2010s"], ["Draymond Green", "GSW", "2010s"], ["Bill Russell", "BOS", "1960s"]]),
  "Heliocentric": L([["Luka Doncic", "DAL", "2020s"], ["Klay Thompson", "GSW", "2010s"], ["Bruce Bowen", "SAS", "2000s"], ["Dirk Nowitzki", "DAL", "2000s"], ["Dwight Howard", "ORL", "2010s"]]),
  "Big stack": L([["Magic Johnson", "LAL", "1980s"], ["LeBron James", "MIA", "2010s"], ["Giannis Antetokounmpo", "MIL", "2020s"], ["Shaquille O'Neal", "LAL", "2000s"], ["Nikola Jokic", "DEN", "2020s"]]),
  "Jordan + Shaq core": L([["Chris Paul", "LAC", "2010s"], ["Michael Jordan", "CHI", "1990s"], ["Klay Thompson", "GSW", "2010s"], ["Dennis Rodman", "CHI", "1990s"], ["Shaquille O'Neal", "LAL", "2000s"]]),
  "Harden + Westbrook": L([["Russell Westbrook", "HOU", "2010s"], ["James Harden", "HOU", "2010s"], ["Klay Thompson", "GSW", "2010s"], ["Dennis Rodman", "CHI", "1990s"], ["Shaquille O'Neal", "LAL", "2000s"]]),
  "All finishers": L([["Kyle Korver", "ATL", "2010s"], ["Klay Thompson", "GSW", "2010s"], ["Bruce Bowen", "SAS", "2000s"], ["Amar'e Stoudemire", "PHX", "2000s"], ["DeAndre Jordan", "LAC", "2010s"]]),
  "Five guards": L([["Stephen Curry", "GSW", "2010s"], ["Damian Lillard", "POR", "2010s"], ["Kyrie Irving", "CLE", "2010s"], ["Trae Young", "ATL", "2020s"], ["Isaiah Thomas", "BOS", "2010s"]]),
};
const evs = {};
for (const [k, v] of Object.entries(lineups)) evs[k] = show(k, v);

// H2H check
const h = (a, b) => {
  let w = 0;
  for (let s = 1; s <= 200; s++) if (E.simulateHeadToHead(evs[a], evs[b], s).winsA === 4) w++;
  console.log(`${a} beats ${b} in ${(w / 2).toFixed(0)}% of series`);
};
h("Balanced (lower OVR)", "Iso stack");
h("Role players", "Iso stack");
h("Smart superteam", "GOAT stack");
h("Jordan + Shaq core", "Harden + Westbrook");

// Draft distributions
function draft(rng, smart, mode) {
  const slots = [null, null, null, null, null];
  const taken = new Set();
  for (let i = 0; i < 5; i++) {
    const s = E.spin(taken, rng, mode);
    const avail = s.players.filter((p) => !taken.has(p.key));
    let best;
    if (smart) {
      for (const p of avail) {
        const o = E.slotOptions(slots, p)[0];
        if (!best || o.rating > best.rating) best = { ...o, p };
      }
    } else {
      const p = avail[Math.floor(rng() * avail.length)];
      const open = slots.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
      best = { p, slot: open[Math.floor(rng() * open.length)] };
    }
    slots[best.slot] = best.p;
    taken.add(best.p.key);
  }
  return E.evaluate(slots);
}
for (const [mode, smart] of Object.keys(E.MODES).flatMap((m) => [[m, false], [m, true]])) {
  const rng = E.mulberry32(42);
  const rs = [], ws = [];
  for (let i = 0; i < 400; i++) {
    const ev = draft(rng, smart, mode);
    rs.push(ev.rating);
    if (i < 60) ws.push(E.simulateSeason(ev, i).wins);
  }
  rs.sort((a, b) => a - b);
  ws.sort((a, b) => a - b);
  const q = (a, f) => a[Math.floor(f * (a.length - 1))];
  console.log(E.MODES[mode].label.padEnd(12), smart ? "Greedy drafts" : "Random drafts", "TR p10/50/90/max", [0.1, 0.5, 0.9].map((f) => q(rs, f).toFixed(1)).join("/"), rs[rs.length - 1].toFixed(1),
    "| wins p10/50/90/max", [0.1, 0.5, 0.9].map((f) => q(ws, f)).join("/"), ws[ws.length - 1]);
}
// 82-0 odds for the best reference lineup
{
  const ev = evs["Heliocentric"];
  let perfect = 0, tot = 0;
  for (let s = 0; s < 300; s++) { const r = E.simulateSeason(ev, s); if (r.wins === 82) perfect++; tot += r.wins; }
  console.log(`Heliocentric: avg ${(tot / 300).toFixed(1)} wins, 82-0 in ${(perfect / 3).toFixed(1)}%`);
}
