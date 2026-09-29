# Hardwood Synergy

An NBA draft game inspired by 82-0: spin a random franchise and era, draft one player from that roster, fill PG/SG/SF/PF/C, then simulate. You get 2 rerolls per draft. Click any drafted player on the court to move or swap them, even after the draft is done. The difference is that **team fit matters more than stat totals**. A balanced lineup beats five ball-dominant scorers.

## Run it

No build step and no dependencies. Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 5173
```

## Modes

- **Chase 82-0**: draft a starting five (2 rerolls), play an 82-game season against the league.
- **Head to Head**: two players on the same device take turns spinning and drafting (2 rerolls each), then play a best-of-7.
- **See it in action** (home page): Jordan/Kobe/Iverson/Melo/Durant vs Stockton/Ray Allen/Kawhi/Rodman/Mutombo.

## How the chemistry engine works (`js/engine.js`)

Each player has an archetype (Floor General, Rim Protector, 3-and-D Wing, and so on) and an OVR. Together these produce six attributes: scoring, shooting, playmaking, rebounding, perimeter D, and rim D. They also produce a **usage** (how much of the offense the player wants) and an **off-ball value**.

A lineup is scored like this:

| Factor | What it rewards / punishes |
| --- | --- |
| Ball handlers vs finishers | Each player's usage is split into on-ball (creating) and finishing (catch-and-shoot, rolls, cuts, post-ups). On-ball usage caps at 60% of possessions, and surplus handlers are heavily penalized. Finishers share more easily but lose efficiency without a passer to feed them |
| Gravity | Scoring threat across all five. Non-scorers let the defense help elsewhere |
| Spacing | Paint players (post, slashers, rim-runners) lose efficiency without shooters around them |
| Playmaking | The best passer counts most, and more passers add less and less |
| Off-ball fit | Rewards players who help without the ball (shooting, cutting, screening) |
| Rim protection / rebounding | One anchor counts most, and a second one adds less |
| Perimeter D | Guards and wings are averaged, with a penalty for the weakest link |
| Position fit | Playing someone out of position multiplies their value down |
| Chemistry badges | Pick & Roll, Heliocentric, Inside-Out, Splash Brothers, Lockdown, Dirty Work, Reunited (same franchise and era) vs Too Many Cooks, Clogged Paint, Open Paint, No Floor General… |

Team rating = 42% talent (with a small premium above 88 OVR) + 36% offense + 22% defense + chemistry. The weights live in the `TUNE` object at the top of the evaluation section in `js/engine.js`. Game margins come from the rating gap plus noise.

## Files

- `js/data.js`: franchises, historical names, and about 1,250 player stints across 176 franchise-eras (1960s–2020s). Ratings are hand-estimated.
- `js/engine.js`: player building, lineup evaluation, season and head-to-head series simulation. It also runs in Node.
- `js/app.js`: UI (draft flow, spin animation, chemistry panel, results).
- `test/user-lineups.js`: ratings for lineups reported during playtesting.
- `test/calibrate.js`: prints ratings for reference lineups and draft win distributions. Run it with `node test/calibrate.js`.

To add a player, add a line such as `"Name|POS|OVR|archetype|overrides"`. For example, `ball85` sets 85% of that player's usage as on-ball to the right team and decade in `js/data.js`.
