// Lineups reported during playtesting, with their current ratings. Run: node test/user-lineups.js
const E = require("../js/engine.js");
const f = (n, t, e) => {
  const p = E.POOL.find((p) => p.name === n && p.team === t && p.era === e);
  if (!p) throw new Error(`missing ${n} ${t} ${e}`);
  return p;
};
const lineups = {
  "Hali/Reggie/Giannis/Boogie/Deke": [f("Tyrese Haliburton", "IND", "2020s"), f("Reggie Miller", "IND", "1980s"), f("Giannis Antetokounmpo", "MIL", "2010s"), f("DeMarcus Cousins", "SAC", "2010s"), f("Dikembe Mutombo", "ATL", "1990s")],
  "Wade/Ray/MJ/PG13/Shaq": [f("Dwyane Wade", "MIA", "2000s"), f("Ray Allen", "MIL", "2000s"), f("Michael Jordan", "CHI", "1980s"), f("Paul George", "IND", "2010s"), f("Shaquille O'Neal", "LAL", "2000s")],
};
for (const [k, L] of Object.entries(lineups)) {
  const ev = E.evaluate(L);
  console.log(k.padEnd(34), "TR", ev.rating.toFixed(1), "O", ev.offense.toFixed(1), "D", ev.defense.toFixed(1), "xW", E.expectedWins(ev.rating).toFixed(1),
    "|", ev.chemistry.map((b) => `${b.name}(${b.value})`).join(", "));
}
