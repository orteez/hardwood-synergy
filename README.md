# Hardwood Synergy

**Play it: https://hardwood-synergy.fly.dev**

An NBA draft game inspired by 82-0: spin a random franchise and era, draft one player from that roster, fill PG/SG/SF/PF/C, then simulate. Click any drafted player on the court to move or swap them, even after the draft is done. The difference is that **team fit matters more than stat totals**. A balanced lineup beats five ball-dominant scorers.

## Run it

No build step and no dependencies. Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 5173
```

## Deploy (Fly.io)

The app is served by nginx from a small container (`Dockerfile`, `nginx.conf`, `fly.toml`). Install [flyctl](https://fly.io/docs/flyctl/install/), then once:

```bash
fly auth login
```

```bash
fly launch --no-deploy --copy-config
```

Then after each change:

```bash
fly deploy
```

`nginx.conf` sets the security headers (from `security-headers.conf`, including a Content-Security-Policy), serves `404.html` for unknown paths, and caches `img/` for a day. The image build runs `nginx -t`, so a broken config fails the build rather than the live site.

The public URL `https://hardwood-synergy.fly.dev` appears in `index.html` (canonical and Open Graph tags), `about.html`, `robots.txt` and `sitemap.xml`. Update those if you add a custom domain (`fly certs add <domain>`).

Machines stop when idle and start on the next request, so a quiet app costs next to nothing. The region is set in `fly.toml` (`primary_region = "sjc"`, US West). Change it before the first deploy if most players are elsewhere (`fly platform regions` lists them). If the name `hardwood-synergy` is taken, `fly launch` asks for another one and updates `app` in `fly.toml`.

## Modes

Pick a draft style on the home page. It applies to both game modes.

| Draft style | You spin | Roster you draft from | Rerolls |
| --- | --- | --- | --- |
| **All-Time** | a franchise | its 15 best players ever, each rated at his best decade there | 0 |
| **Decades** | a franchise + decade | up to 12 players from that decade | 2 |
| **Single Year** | a franchise + season | that season's 10-man rotation (by minutes) | 5 |

- **Chase 82-0**: draft a starting five, play an 82-game season against the league. Personal bests are kept per draft style.
- **Head to Head**: two players on the same device take turns spinning and drafting, then play a best-of-7.
- **Challenge a Friend**: draft a five, name your team, and get a link. The friend who opens it sees your five, drafts their own under the same draft style (your players are off the board), and the best-of-7 plays out on their screen. The link holds everything (draft style, your five player ids, a series seed and your name) in the URL hash, so no server is involved and the series for a given pair of lineups is always the same. Sharing the result sends a link that challenges you back with their five. A link breaks if a data rebuild removes one of its players; the app says so instead of guessing.
- **Hard mode** (Normal / Hard, picked on the home page next to the draft style): hides the fit hints, meaning each player's effect on your team rating, the best spot to place them, and the projected record. You draft on your own read of the chemistry panel. The choice is locked in when a draft starts (`state.hints` is set in `startDraft`), so it can't be flipped mid-game. Challenge links carry it (`h=1`), and the friend drafts under the challenger's setting regardless of their own preference, which is left unchanged.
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
| Chemistry badges | Pick & Roll, Heliocentric, Inside-Out, Splash Brothers, Lockdown, Dirty Work, Reunited (same franchise, overlapping seasons) vs Too Many Cooks, Clogged Paint, Open Paint, No Floor General… |

Team rating = 42% talent (with a small premium above 88 OVR) + 36% offense + 22% defense + chemistry. The weights live in the `TUNE` object at the top of the evaluation section in `js/engine.js`. Game margins come from the rating gap plus noise.

## Player data (`data-build/`)

Rosters come from [Basketball-Reference season data](https://github.com/sumitrodatta/bball-reference-datasets) (every NBA player-season since 1960-61), rated for the game by `data-build/build.py`:

```bash
sh data-build/fetch.sh
```

```bash
python3 data-build/build.py
```

The build (Python 3, standard library only):

1. Loads the CSVs into SQLite (`data-build/hardwood.db`) and maps historical teams to today's franchises (Seattle → OKC, Vancouver → Memphis, and so on).
2. Z-scores per-36 stats within each season so eras compare fairly. Older seasons fall back to the stats that existed then (no blocks/steals before 1974, no threes before 1980).
3. Fits the rating models on the hand ratings in `data-build/curated.json`: OVR by regression (about ±2.3 OVR), archetype by nearest neighbours, attributes by regression.
4. Rates every season, decade and all-time stint. Hand-rated decade stints keep their exact rating; that player's single seasons move up or down from it with his stats.
5. Writes `js/rosters.js` and a `roster_entries` table you can query in the db.

To change a player's rating, edit or add a line such as `"Name|POS|OVR|archetype|overrides"` in `data-build/curated.json` under the right team and decade, then rebuild. `ball85` in the overrides sets 85% of that player's usage as on-ball. Decades start on the season's first year, so 1989-90 is in the 1980s.

## Files

- `js/data.js`: franchise names and colors.
- `js/rosters.js`: generated rosters for every franchise season, decade and all-time list. Don't edit by hand.
- `js/engine.js`: player building, draft modes, lineup evaluation, season and head-to-head series simulation. It also runs in Node.
- `js/app.js`: UI (draft style picker, draft flow, spin animation, chemistry panel, results).
- `about.html`, `404.html`: static About/credits and not-found pages.
- `img/`: icons (`icon.svg` is the source; the PNGs are rendered from it) and the 1200×630 link preview image `og.png`.
- `manifest.webmanifest`, `robots.txt`, `sitemap.xml`: home screen install, crawler rules, page list.
- `data-build/`: data download, build script and hand ratings.
- `test/user-lineups.js`: ratings for lineups reported during playtesting.
- `test/calibrate.js`: prints ratings for reference lineups and draft win distributions for each draft style. Run it with `node test/calibrate.js`.

## License

The code is MIT licensed (see `LICENSE`). Player statistics come from Basketball-Reference and remain subject to their [terms of use](https://www.sports-reference.com/termsofuse.html). Not affiliated with the NBA.
