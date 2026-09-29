#!/usr/bin/env python3
"""
Build js/rosters.js from Basketball-Reference season data.

    sh data-build/fetch.sh          # download raw CSVs into data-build/raw/
    python3 data-build/build.py     # -> data-build/hardwood.db + js/rosters.js

Pipeline:
  1. Load the raw CSVs into SQLite (hardwood.db) and join them into one row per
     player, season and franchise (historical teams map to today's franchise).
  2. Turn each row into era-neutral features: per-36 stats are z-scored within
     their season, so a 1965 rebound and a 2015 rebound are comparable.
  3. Fit the rating models on the hand-rated stints in curated.json: OVR by
     ridge regression, archetype by nearest neighbours, attributes by regression.
  4. Rate every bucket a player can be drafted from: a single season, a decade
     with one franchise, and the franchise's all-time roster (each player at his
     best decade there). Hand ratings win where they exist.
  5. Export the rosters as "Name|POS|OVR|arch|overrides|first-last|id" strings.
"""
import collections
import csv
import json
import math
import os
import sqlite3
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw")
DB = os.path.join(HERE, "hardwood.db")
OUT = os.path.join(HERE, "..", "js", "rosters.js")

FIRST_SEASON = 1961  # the 1960-61 season; seasons are labelled by the year they end
POSITIONS = ["PG", "SG", "SF", "PF", "C"]

# Historical abbreviations -> current franchise (following the NBA's official lineage).
FRANCHISE = {
    "ATL": "ATL", "STL": "ATL",
    "BOS": "BOS",
    "BRK": "BKN", "NJN": "BKN", "NYN": "BKN",
    "CHO": "CHA", "CHA": "CHA", "CHH": "CHA",
    "CHI": "CHI", "CLE": "CLE", "DAL": "DAL", "DEN": "DEN", "DET": "DET",
    "GSW": "GSW", "SFW": "GSW", "PHW": "GSW",
    "HOU": "HOU", "SDR": "HOU",
    "IND": "IND",
    "LAC": "LAC", "SDC": "LAC", "BUF": "LAC",
    "LAL": "LAL", "MNL": "LAL",
    "MEM": "MEM", "VAN": "MEM",
    "MIA": "MIA", "MIL": "MIL", "MIN": "MIN",
    "NOP": "NOP", "NOH": "NOP", "NOK": "NOP",
    "NYK": "NYK",
    "OKC": "OKC", "SEA": "OKC",
    "ORL": "ORL",
    "PHI": "PHI", "SYR": "PHI",
    "PHO": "PHX", "POR": "POR",
    "SAC": "SAC", "KCK": "SAC", "KCO": "SAC", "CIN": "SAC",
    "SAS": "SAS", "TOR": "TOR",
    "UTA": "UTA", "NOJ": "UTA",
    "WAS": "WAS", "WSB": "WAS", "CAP": "WAS", "BAL": "WAS", "CHZ": "WAS", "CHP": "WAS",
}

# Curated names that Basketball-Reference spells differently.
ALIASES = {
    "Satch Sanders": "Tom Sanders", "Micheal Ray Richardson": "Michael Ray Richardson", "Ron Artest": "Metta World Peace",
    "J.J. Redick": "JJ Redick", "Lu Dort": "Luguentz Dort", "Penny Hardaway": "Anfernee Hardaway",
    "Cliff Robinson": "Clifford Robinson", "Nate Archibald": "Tiny Archibald",
}

# Roster sizes and minimums for each way of drafting.
SEASON_MIN_MP, SEASON_ROSTER = 300, 10
DECADE_MIN_MP, DECADE_ROSTER = 1500, 12
ALLTIME_MIN_MP, ALLTIME_ROSTER = 3000, 15
SEASON_SWING = 0.6  # how much of a single season's stat swing moves a hand-rated player

# Same templates as ARCHETYPES in js/engine.js (only the fields the build needs).
ARCH = {
    "heli":     dict(sco=86, sht=70, pas=90, reb=65, pdf=58, idf=38, usg=32, ball=0.9),
    "iso":      dict(sco=90, sht=70, pas=60, reb=50, pdf=55, idf=35, usg=31, ball=0.7),
    "pg":       dict(sco=70, sht=72, pas=92, reb=45, pdf=65, idf=30, usg=22, ball=0.9),
    "combo":    dict(sco=84, sht=80, pas=74, reb=45, pdf=55, idf=30, usg=28, ball=0.75),
    "sniper":   dict(sco=72, sht=93, pas=55, reb=45, pdf=60, idf=32, usg=20, ball=0.25),
    "3d":       dict(sco=60, sht=82, pas=50, reb=50, pdf=85, idf=45, usg=15, ball=0.1),
    "stopper":  dict(sco=62, sht=58, pas=62, reb=52, pdf=92, idf=45, usg=17, ball=0.5),
    "slasher":  dict(sco=88, sht=52, pas=62, reb=62, pdf=62, idf=45, usg=29, ball=0.65),
    "twoway":   dict(sco=86, sht=74, pas=66, reb=62, pdf=88, idf=52, usg=27, ball=0.55),
    "pointfwd": dict(sco=72, sht=62, pas=86, reb=74, pdf=82, idf=62, usg=22, ball=0.8),
    "stretch":  dict(sco=80, sht=86, pas=58, reb=74, pdf=45, idf=58, usg=24, ball=0.2),
    "post":     dict(sco=88, sht=25, pas=55, reb=84, pdf=40, idf=72, usg=28, ball=0.35),
    "anchor":   dict(sco=52, sht=15, pas=48, reb=90, pdf=52, idf=95, usg=12, ball=0.1),
    "glass":    dict(sco=48, sht=20, pas=48, reb=97, pdf=72, idf=72, usg=11, ball=0.1),
    "lob":      dict(sco=72, sht=12, pas=42, reb=86, pdf=48, idf=82, usg=17, ball=0.05),
    "bigall":   dict(sco=85, sht=42, pas=68, reb=88, pdf=65, idf=90, usg=26, ball=0.35),
    "playbig":  dict(sco=80, sht=55, pas=88, reb=88, pdf=45, idf=66, usg=24, ball=0.6),
    "sixth":    dict(sco=83, sht=78, pas=58, reb=38, pdf=42, idf=25, usg=28, ball=0.7),
    "role":     dict(sco=60, sht=72, pas=68, reb=62, pdf=82, idf=58, usg=14, ball=0.3),
}
ATTRS = ["sco", "sht", "pas", "reb", "pdf", "idf"]


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def fold(name):
    """ASCII display name: 'Nikola Jokić*' -> 'Nikola Jokic'."""
    name = name.rstrip("*").strip()
    return "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))


def decade_of(season):
    return f"{(season - 1) // 10 * 10}s"  # 1990-91 (season 1991) is in the 1990s


# ---------------------------------------------------------------- 1. load ----

def num(v):
    if v in ("", "NA"):
        return None
    try:
        return int(v)
    except ValueError:
        try:
            return float(v)
        except ValueError:
            return v


def load_csv(con, table, fname):
    with open(os.path.join(RAW, fname), newline="", encoding="utf-8") as f:
        rows = csv.reader(f)
        cols = next(rows)
        con.execute(f'DROP TABLE IF EXISTS "{table}"')
        con.execute(f'CREATE TABLE "{table}" (' + ", ".join(f'"{c}"' for c in cols) + ")")
        con.executemany(f'INSERT INTO "{table}" VALUES (' + ",".join("?" * len(cols)) + ")",
                        ([num(v) for v in r] for r in rows))


def load(con):
    load_csv(con, "raw_per_game", "Player Per Game.csv")
    load_csv(con, "raw_advanced", "Advanced.csv")
    load_csv(con, "raw_teams", "Team Abbrev.csv")
    con.execute("DROP TABLE IF EXISTS franchise_map")
    con.execute("CREATE TABLE franchise_map (abbr TEXT PRIMARY KEY, franchise TEXT)")
    con.executemany("INSERT INTO franchise_map VALUES (?, ?)", FRANCHISE.items())
    con.execute("DROP TABLE IF EXISTS player_seasons")
    # One row per player, season and team stint. Traded players have one row per
    # team plus 2TM/3TM totals; the totals drop out because they have no franchise.
    con.execute("""
        CREATE TABLE player_seasons AS
        SELECT pg.season, pg.player_id AS pid, pg.player AS name, pg.team AS abbr,
               fm.franchise, t.team AS team_name, pg.pos, pg.age, pg.g, pg.gs,
               COALESCE(ad.mp, pg.mp_per_game * pg.g) AS mp,
               pg.fga_per_game AS fga, pg.fta_per_game AS fta, pg.x3pa_per_game AS x3pa,
               pg.x3p_percent AS x3p_pct, pg.ft_percent AS ft_pct, pg.trb_per_game AS trb,
               pg.ast_per_game AS ast, pg.stl_per_game AS stl, pg.blk_per_game AS blk,
               pg.pts_per_game AS pts, pg.mp_per_game AS mpg,
               ad.per, ad.ts_percent AS ts, ad.x3p_ar AS x3par, ad.f_tr AS ftr,
               ad.trb_percent AS trb_pct, ad.ast_percent AS ast_pct, ad.usg_percent AS usg,
               ad.ws_48 AS ws48, ad.obpm, ad.dbpm, ad.bpm
        FROM raw_per_game pg
        JOIN franchise_map fm ON fm.abbr = pg.team
        LEFT JOIN raw_advanced ad
               ON ad.season = pg.season AND ad.player_id = pg.player_id AND ad.team = pg.team AND ad.lg = pg.lg
        LEFT JOIN raw_teams t ON t.season = pg.season AND t.abbreviation = pg.team AND t.lg = pg.lg
        WHERE pg.lg = 'NBA' AND pg.season >= ? AND pg.g > 0
    """, (FIRST_SEASON,))
    con.commit()


# ------------------------------------------------------------ 2. features ----

PER36 = {"pts": "pts_z", "trb": "trb_z", "ast": "ast_z", "stl": "stl_z", "blk": "blk_z", "vol": "vol_z"}


def season_features(con):
    con.row_factory = sqlite3.Row
    rows = [dict(r) for r in con.execute("SELECT * FROM player_seasons")]
    for r in rows:
        r["name"] = fold(r["name"])
        mpg = r["mpg"] or 0
        for k in ("pts", "trb", "ast", "stl", "blk"):
            r[k + "36"] = r[k] * 36 / mpg if mpg and r[k] is not None else None
        r["vol36"] = (r["fga"] + 0.44 * (r["fta"] or 0)) * 36 / mpg if mpg and r["fga"] is not None else None
        r["pos_i"] = POSITIONS.index(r["pos"]) if r["pos"] in POSITIONS else None

    # z-score per-36 stats within each season among real rotation players
    by_season = collections.defaultdict(list)
    for r in rows:
        by_season[r["season"]].append(r)
    for season, rs in by_season.items():
        pool = [r for r in rs if (r["mp"] or 0) >= 500]
        for k, zk in PER36.items():
            vals = [r[k + "36"] for r in pool if r[k + "36"] is not None]
            if len(vals) < 20:
                for r in rs:
                    r[zk] = None
                continue
            m = sum(vals) / len(vals)
            sd = math.sqrt(sum((v - m) ** 2 for v in vals) / len(vals)) or 1
            for r in rs:
                r[zk] = (r[k + "36"] - m) / sd if r[k + "36"] is not None else None

    # Usage% starts in 1978; before that, estimate it from shot volume.
    fit = [(r["vol_z"], r["usg"]) for r in rows if r["usg"] is not None and r["vol_z"] is not None and (r["mp"] or 0) >= 500]
    b = ols([[1, x] for x, _ in fit], [y for _, y in fit])
    for r in rows:
        if r["usg"] is None and r["vol_z"] is not None:
            r["usg"] = b[0] + b[1] * r["vol_z"]
        # Three-point stats mean nothing before the line existed (1979-80).
        if r["season"] < 1980:
            r["x3par"] = r["x3p_pct"] = None
        r["x3pa36"] = r["x3pa"] * 36 / r["mpg"] if r["season"] >= 1980 and r["x3pa"] is not None and r["mpg"] else None
    return rows


FEATS = ["per", "ws48", "bpm", "obpm", "dbpm", "mpg", "usg", "ts", "ftr", "ft_pct", "x3par", "x3p_pct", "x3pa36",
         "trb_pct", "ast_pct", "pts_z", "trb_z", "ast_z", "stl_z", "blk_z", "vol_z"]


def aggregate(seasons):
    """Minutes-weighted features for a group of player-seasons (a stint)."""
    agg = {}
    for k in FEATS:
        if k == "x3p_pct":
            pairs = [(s[k], (s["x3pa"] or 0) * (s["g"] or 0)) for s in seasons if s[k] is not None]
        elif k == "mpg":
            pairs = [(s[k], s["g"] or 0) for s in seasons if s[k] is not None]
        else:
            pairs = [(s[k], s["mp"] or 0) for s in seasons if s[k] is not None]
        w = sum(p[1] for p in pairs)
        agg[k] = sum(v * wt for v, wt in pairs) / w if w > 0 else None
    agg["mp"] = sum(s["mp"] or 0 for s in seasons)
    pos_mp = collections.Counter()
    for s in seasons:
        if s["pos_i"] is not None:
            pos_mp[s["pos_i"]] += s["mp"] or 0
    total = sum(pos_mp.values()) or 1
    agg["pos_i"] = sum(i * m for i, m in pos_mp.items()) / total if pos_mp else 2
    main = [i for i, m in pos_mp.items() if m / total >= 0.25] or [round(agg["pos_i"])]
    agg["pos"] = "/".join(POSITIONS[i] for i in sorted(main))
    return agg


# -------------------------------------------------------------- 3. models ----

def ols(X, y, ridge=1e-6, w=None):
    """Weighted least squares with a little ridge, solved by Gaussian elimination."""
    n = len(X[0])
    w = w or [1] * len(X)
    A = [[sum(wi * x[i] * x[j] for x, wi in zip(X, w)) + (ridge if i == j and i else 0) for j in range(n)] for i in range(n)]
    b = [sum(wi * x[i] * yi for x, yi, wi in zip(X, y, w)) for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(A[r][c]))
        A[c], A[p], b[c], b[p] = A[p], A[c], b[p], b[c]
        for r in range(n):
            if r != c and A[c][c]:
                f = A[r][c] / A[c][c]
                A[r] = [a - f * ac for a, ac in zip(A[r], A[c])]
                b[r] -= f * b[c]
    return [b[i] / A[i][i] if A[i][i] else 0 for i in range(n)]


class Linear:
    """Linear model on standardized features, used only where all features exist."""

    def __init__(self, feats, samples, target, ridge=2.0):
        self.feats = [f for f in feats]
        rows = [(s, t) for s, t in zip(samples, target) if all(self.get(s, f) is not None for f in self.feats)]
        cols = list(zip(*[[self.get(s, f) for f in self.feats] for s, _ in rows]))
        self.mu = [sum(c) / len(c) for c in cols]
        self.sd = [math.sqrt(sum((v - m) ** 2 for v in c) / len(c)) or 1 for c, m in zip(cols, self.mu)]
        X = [self.x(s) for s, _ in rows]
        self.b = ols(X, [t for _, t in rows], ridge=ridge)
        self.n = len(rows)
        res = [self.predict(s) - t for s, t in rows]
        self.rmse = math.sqrt(sum(r * r for r in res) / len(res))

    @staticmethod
    def get(s, f):
        if f == "mpg2":
            return s["mpg"] ** 2 / 36 if s.get("mpg") is not None else None
        return s.get(f)

    def x(self, s):
        return [1] + [(self.get(s, f) - m) / sd for f, m, sd in zip(self.feats, self.mu, self.sd)]

    def ok(self, s):
        return all(self.get(s, f) is not None for f in self.feats)

    def predict(self, s):
        return sum(bi * xi for bi, xi in zip(self.b, self.x(s)))


def first_ok(models, s):
    for m in models:
        if m.ok(s):
            return m.predict(s)
    return None


def built_attrs(arch, ovr, overrides):
    """Python copy of buildPlayer() in js/engine.js: the attributes a curated line produces."""
    t = ARCH[arch]
    p = {k: round(clamp(t[k] + (ovr - 85) * (0.9 if t[k] >= 70 else 0.45), 5, 99)) for k in ATTRS}
    p["usg"] = clamp(t["usg"] + (ovr - 85) * 0.35, 8, 40)
    p["ball"] = t["ball"]
    for k, v in overrides.items():
        p[k] = v / 100 if k == "ball" else v
    return p


def parse_line(line):
    name, pos, ovr, arch, *rest = line.split("|")
    overrides = {}
    if rest and rest[0]:
        for o in rest[0].split(","):
            k = o.rstrip("0123456789")
            overrides[k] = int(o[len(k):])
    return dict(name=name, pos=pos, ovr=int(ovr), arch=arch, overrides=overrides)


KNN_FEATS = {  # feature: weight
    "pos_i": 2.0, "usg": 1.5, "ast_pct": 1.5, "x3par": 1.2, "x3p_pct": 0.6, "ft_pct": 0.6,
    "trb_pct": 1.0, "blk_z": 1.0, "stl_z": 0.7, "dbpm": 0.7, "ftr": 0.6, "pts_z": 1.0, "ast_z": 0.8, "trb_z": 0.6,
}


class Knn:
    def __init__(self, samples, labels):
        self.samples, self.labels = samples, labels
        self.mu, self.sd = {}, {}
        for f in KNN_FEATS:
            vals = [s[f] for s in samples if s.get(f) is not None]
            self.mu[f] = sum(vals) / len(vals)
            self.sd[f] = math.sqrt(sum((v - self.mu[f]) ** 2 for v in vals) / len(vals)) or 1

    def dist(self, a, b):
        num = den = 0
        for f, w in KNN_FEATS.items():
            if a.get(f) is not None and b.get(f) is not None:
                num += w * ((a[f] - b[f]) / self.sd[f]) ** 2
                den += w
        return math.sqrt(num / den) if den else 9

    def predict(self, s, k=7, exclude=None):
        near = sorted((self.dist(s, o), lab) for i, (o, lab) in enumerate(zip(self.samples, self.labels)) if i != exclude)[:k]
        votes = collections.Counter()
        for d, lab in near:
            votes[lab] += 1 / (d + 0.3)
        return votes.most_common(1)[0][0]


# --------------------------------------------------------------- build ----

def main():
    if not os.path.exists(os.path.join(RAW, "Advanced.csv")):
        raise SystemExit("Missing raw CSVs. Run: sh data-build/fetch.sh")
    if os.path.exists(DB):
        os.remove(DB)
    con = sqlite3.connect(DB)
    load(con)
    rows = season_features(con)

    # Index seasons by player / franchise / decade.
    by_stint = collections.defaultdict(list)  # (pid, franchise, decade) -> seasons
    by_name = collections.defaultdict(set)
    for r in rows:
        by_stint[(r["pid"], r["franchise"], decade_of(r["season"]))].append(r)
        by_name[r["name"].lower()].add(r["pid"])

    # ---- match curated lines to real stints
    curated = json.load(open(os.path.join(HERE, "curated.json")))
    labelled, missing = [], []
    for team, eras in curated.items():
        for era, lines in eras.items():
            for line in lines:
                c = parse_line(line)
                key = ALIASES.get(c["name"], c["name"]).lower()
                cands = [(sum(s["mp"] or 0 for s in by_stint[(pid, team, era)]), pid) for pid in by_name.get(key, ())]
                cands = [x for x in cands if x[0] > 0]
                if not cands:
                    missing.append(f"{c['name']} {team} {era}")
                    continue
                c.update(pid=max(cands)[1], team=team, era=era)
                c["agg"] = aggregate(by_stint[(c["pid"], team, era)])
                labelled.append(c)
    print(f"Curated stints matched: {len(labelled)}, unmatched: {len(missing)}")
    for m in missing:
        print("  unmatched:", m)

    # ---- fit models on the curated stints
    aggs = [c["agg"] for c in labelled]
    ovr = [c["ovr"] for c in labelled]
    ovr_models = [
        Linear(["bpm", "obpm", "per", "ws48", "mpg", "mpg2", "pts_z", "usg"], aggs, ovr),
        Linear(["per", "ws48", "mpg", "mpg2", "pts_z", "trb_z", "ast_z"], aggs, ovr),
        Linear(["per", "ws48", "mpg"], aggs, ovr),
    ]
    for m in ovr_models:
        print(f"OVR model {m.feats}: n={m.n} rmse={m.rmse:.2f}")

    knn = Knn(aggs, [c["arch"] for c in labelled])
    hits = sum(knn.predict(a, exclude=i) == c["arch"] for i, (a, c) in enumerate(zip(aggs, labelled)))
    print(f"Archetype kNN leave-one-out accuracy: {hits / len(labelled):.0%}")

    targets = [dict(built_attrs(c["arch"], c["ovr"], c["overrides"]), ovr=c["ovr"]) for c in labelled]
    for a, t in zip(aggs, targets):
        a["_ovr"] = t["ovr"]
    attr_specs = {
        "sco": [["_ovr", "pts_z", "ts", "usg"], ["_ovr", "pts_z", "ts"]],
        "sht": [["x3par", "x3p_pct", "x3pa36", "ft_pct", "pos_i"], ["ft_pct", "pos_i", "ts"]],
        "pas": [["ast_pct", "ast_z", "pos_i"], ["ast_z", "pos_i"]],
        "reb": [["trb_pct", "trb_z", "pos_i"], ["trb_z", "pos_i"]],
        "pdf": [["stl_z", "dbpm", "pos_i", "_ovr"]],
        "idf": [["blk_z", "dbpm", "pos_i", "trb_z"]],
        "usg": [["usg"]],
        "ball": [["ast_pct", "usg", "pos_i", "x3par"], ["ast_z", "usg", "pos_i"]],
    }
    attr_models = {k: [Linear(fs, aggs, [t[k] for t in targets]) for fs in specs] for k, specs in attr_specs.items()}
    for k, ms in attr_models.items():
        print(f"attr {k}: " + ", ".join(f"rmse {m.rmse:.1f} (n={m.n})" for m in ms))

    def stat_ovr(agg):
        return first_ok(ovr_models, agg)

    # Curated stints anchor each player's scale: offset = hand OVR - stat OVR.
    anchors = collections.defaultdict(list)  # pid -> curated stints
    for c in labelled:
        c["offset"] = c["ovr"] - stat_ovr(c["agg"])
        anchors[c["pid"]].append(c)
    curated_at = {(c["pid"], c["team"], c["era"]): c for c in labelled}

    def rate(pid, team, era, seasons):
        """Rating line for a player over some seasons with one franchise."""
        agg = aggregate(seasons)
        exact = curated_at.get((pid, team, era)) if era else None
        base = stat_ovr(agg)
        if exact and len(seasons) == len(by_stint[(pid, team, era)]):
            ovr, arch, pos, over = exact["ovr"], exact["arch"], exact["pos"], dict(exact["overrides"])
        elif pid in anchors:
            year = sum(s["season"] for s in seasons) / len(seasons)
            a = min(anchors[pid], key=lambda c: (c["team"] != team, abs(int(c["era"][:4]) + 5 - year)))
            # One season is a noisier sample than a stint, so it moves the hand rating less.
            k = SEASON_SWING if era is None else 1
            ovr = a["ovr"] + k * (base - (a["ovr"] - a["offset"]))
            arch, pos, over = a["arch"], a["pos"], dict(a["overrides"])
        else:
            # Unrated players: shrink small samples toward replacement level.
            shrink = agg["mp"] / (agg["mp"] + 400)
            ovr = 70 + (base - 70) * shrink
            agg["_ovr"] = ovr
            arch, pos = knn.predict(agg), agg["pos"]
            tmpl = built_attrs(arch, round(clamp(ovr, 55, 99)), {})
            over = {}
            for k in ATTRS + ["usg", "ball"]:
                stat = first_ok(attr_models[k], agg)
                v = tmpl[k] if stat is None else 0.5 * tmpl[k] + 0.5 * stat
                over[k] = round(clamp(v * 100 if k == "ball" else v, 5, 95 if k == "ball" else 99))
        ovr = round(clamp(ovr, 55, 99))
        tail = ",".join(f"{k}{v}" for k, v in over.items())
        first, last = min(s["season"] for s in seasons), max(s["season"] for s in seasons)
        name = anchors[pid][0]["name"] if pid in anchors else seasons[0]["name"]  # keep curated spellings
        line = f"{name}|{pos}|{ovr}|{arch}|{tail}|{first}-{last}|{pid}"
        return dict(line=line, ovr=ovr, mp=agg["mp"], pid=pid, curated=bool(exact))

    # ---- buckets
    names = collections.defaultdict(collections.Counter)  # (team, key) -> team names by minutes
    by_team_season = collections.defaultdict(list)
    for r in rows:
        by_team_season[(r["franchise"], r["season"])].append(r)
        names[(r["franchise"], str(r["season"]))][r["team_name"]] += 1
        names[(r["franchise"], decade_of(r["season"]))][r["team_name"]] += 1
    current = {}
    for (team, season), rs in by_team_season.items():
        if season == max(s for t, s in by_team_season if t == team):
            current[team] = rs[0]["team_name"]

    out = {"seasons": collections.defaultdict(dict), "decades": collections.defaultdict(dict), "alltime": {}}

    for (team, season), rs in sorted(by_team_season.items()):
        per_player = collections.defaultdict(list)
        for r in rs:
            per_player[r["pid"]].append(r)
        cands = [rate(pid, team, None, ss) for pid, ss in per_player.items()
                 if sum(s["mp"] or 0 for s in ss) >= SEASON_MIN_MP and sum(s["g"] or 0 for s in ss) >= 10]
        cands.sort(key=lambda c: -c["mp"])
        cands = cands[:SEASON_ROSTER]
        if len(cands) >= 5:
            out["seasons"][team][str(season)] = {"n": names[(team, str(season))].most_common(1)[0][0],
                                                 "p": [c["line"] for c in sorted(cands, key=lambda c: -c["ovr"])]}

    decade_entries = collections.defaultdict(list)  # team -> every rated decade stint
    for (pid, team, era), ss in by_stint.items():
        mp = sum(s["mp"] or 0 for s in ss)
        if mp >= DECADE_MIN_MP or (pid, team, era) in curated_at:
            e = rate(pid, team, era, ss)
            e["era"] = era
            decade_entries[team].append(e)
    for team, es in decade_entries.items():
        for era in sorted({e["era"] for e in es}):
            # Every hand-rated stint stays draftable; the best of the rest fill out the roster.
            ranked = sorted((e for e in es if e["era"] == era), key=lambda e: (not e["curated"], -e["ovr"]))
            cands = sorted(ranked[:max(DECADE_ROSTER, sum(e["curated"] for e in ranked))], key=lambda e: -e["ovr"])
            if len(cands) >= 5:
                out["decades"][team][era] = {"n": names[(team, era)].most_common(1)[0][0], "p": [c["line"] for c in cands]}

    # All-time: each player at his best decade with the franchise, spanning his whole tenure there.
    for team, es in decade_entries.items():
        best = {}
        span = collections.defaultdict(list)
        total_mp = collections.Counter()
        for e in es:
            if e["pid"] not in best or e["ovr"] > best[e["pid"]]["ovr"]:
                best[e["pid"]] = e
        for (pid, t, era), ss in by_stint.items():
            if t == team:
                span[pid] += [s["season"] for s in ss]
                total_mp[pid] += sum(s["mp"] or 0 for s in ss)
        cands = [e for pid, e in best.items() if total_mp[pid] >= ALLTIME_MIN_MP or e["curated"]]
        cands.sort(key=lambda e: -e["ovr"])
        lines = []
        for e in cands[:ALLTIME_ROSTER]:
            parts = e["line"].split("|")
            parts[5] = f"{min(span[e['pid']])}-{max(span[e['pid']])}"
            lines.append("|".join(parts))
        out["alltime"][team] = {"n": current[team], "p": lines}

    # ---- save to the db too, so the buckets can be queried directly
    con.execute("DROP TABLE IF EXISTS roster_entries")
    con.execute("CREATE TABLE roster_entries (mode TEXT, franchise TEXT, bucket TEXT, team_name TEXT, rank INT, "
                "name TEXT, pos TEXT, ovr INT, arch TEXT, overrides TEXT, first_season INT, last_season INT, pid TEXT)")
    ins = []
    for mode in ("seasons", "decades"):
        for team, buckets in out[mode].items():
            for key, b in buckets.items():
                ins += [(mode, team, key, b["n"], i, *line_fields(l)) for i, l in enumerate(b["p"])]
    for team, b in out["alltime"].items():
        ins += [("alltime", team, "all", b["n"], i, *line_fields(l)) for i, l in enumerate(b["p"])]
    con.executemany("INSERT INTO roster_entries VALUES (" + ",".join("?" * 13) + ")", ins)
    con.commit()
    con.close()

    write_js(out)
    n_seasons = sum(len(v) for v in out["seasons"].values())
    n_decades = sum(len(v) for v in out["decades"].values())
    print(f"Wrote {OUT}: {n_seasons} team-seasons, {n_decades} team-decades, {len(out['alltime'])} all-time rosters")


def line_fields(line):
    name, pos, ovr, arch, over, span, pid = line.split("|")
    first, last = span.split("-")
    return name, pos, int(ovr), arch, over, int(first), int(last), pid


def write_js(out):
    def dump(o):
        return json.dumps(o, ensure_ascii=False, separators=(",", ":"))

    parts = []
    for mode in ("seasons", "decades"):
        teams = [f"    {dump(t)}: {{\n" + ",\n".join(f"      {dump(k)}: {dump(v)}" for k, v in sorted(b.items())) + "\n    }"
                 for t, b in sorted(out[mode].items())]
        parts.append(f"  {mode}: {{\n" + ",\n".join(teams) + "\n  }")
    parts.append("  alltime: {\n" + ",\n".join(f"    {dump(t)}: {dump(v)}" for t, v in sorted(out["alltime"].items())) + "\n  }")
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("// Generated by data-build/build.py from Basketball-Reference data. Do not edit by hand.\n")
        f.write("// Player lines: Name|POS|OVR|archetype|overrides|first-last season|player id\n")
        f.write("(function (root) {\n  const R = {\n" + ",\n".join(parts) + "\n  };\n")
        f.write("  root.FVF_ROSTERS = R;\n  if (typeof module !== \"undefined\" && module.exports) module.exports = R;\n")
        f.write("})(typeof window !== \"undefined\" ? window : globalThis);\n")


if __name__ == "__main__":
    main()
