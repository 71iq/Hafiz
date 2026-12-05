#!/usr/bin/env python3
"""Hafiz engagement study: the pre-registered analysis (docs/study/pre-registration.md).

Reads the study export the owner makes from the server (see "Export" in the pre-registration):

  study_daily.jsonl    one row per participant and date: {"participant", "stratum", "local_date", "payload"}
  study_surveys.jsonl  one row per participant and wave: {"participant", "stratum", "wave", "payload"}

The payloads are exactly what the study-daily function stores (daily records of version 1 or 2, and
questionnaire records of version 1), so the same code reads the synthetic export and the real one.

What it runs, with the margins and harm metrics from scripts/study/registry.json, which
tests/unit/study-boundaries.test.ts keeps equal to STUDY_EXPERIMENTS in lib/engagement/experiments.ts:

1. Daily practice (M-01, kept by cutoff): a logistic mixed model with a random intercept per person
   (statsmodels BinomialBayesMixedGLM, posterior mode with Laplace errors), with fixed effects for the v4 phase, study
   week, stratum and, within v4 days, the voice, expressive, sounds and fade arms. Odds ratios with
   90 percent intervals.
2. The decision rules in percentage points: a linear probability model fitted by GEE with an
   exchangeable working correlation and cluster-robust errors, 90 percent intervals, compared with
   the fixed margins (non-inferiority and the voice, expressive, sounds and fade rules). The fade arm
   is analysed by intention to treat: everyone in v4 by assigned arm.
3. Questionnaires: linear mixed models of SRBAI (M-16), relative autonomy (M-11) and state guilt over
   the three waves, and an ANCOVA at day 84 for the person-level arms (voice, fade), adjusted for the
   day-0 score and stratum. Rule comprehension (M-15) at day 42 and mascot recall at day 84 as shares.
4. Harm stops: at each of the 12 weekly looks, a one-sided z statistic per factor and harm metric,
   against the Lan-DeMets O'Brien-Fleming-type boundary from alpha-spending.cjs, plus the rule that a
   point estimate past its 9.7 threshold, with one-sided p < 0.05, in two consecutive looks from
   week 7 stops the arm, and the stricter
   guilt rule in the scrupulosity stratum (one look past the threshold with p < 0.05).

Usage:
  python scripts/study/analysis.py --daily study_daily.jsonl --surveys study_surveys.jsonl [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import statsmodels.api as sm
import statsmodels.formula.api as smf
from scipy import stats
from statsmodels.genmod.bayes_mixed_glm import BinomialBayesMixedGLM

HERE = Path(__file__).resolve().parent
Z90 = float(stats.norm.ppf(0.95))

# M-01 counts a day kept on the day or made up by its cutoff; excused, paused, rest and open days are
# not counted (spec 9.1). M-01b is the share of kept days kept on the day.
KEPT = {"same_day", "made_up"}
NOT_COUNTED = {"excused", "paused", "rest", "open"}

# The factors coded as one indicator each, on v4 days only (0 on baseline days, where every factor is
# held at its control level). The indicator is 1 for the arm that is not the control.
FACTORS = {"voice": "zayt", "expressive": "on", "sounds": "on", "fade": "fallback"}

# Spec 9.7 harm thresholds, as the change against control that counts as harm, in the metric's own
# unit: percentage points for shares, counts per day for M-10 and M-09, scale points for guilt.
# M-01 and M-01b: "a decrease beyond 5 percent" is read as 5 points. M-10 and guilt: "any increase".
HARM_THRESHOLDS = {"M-01": -5.0, "M-01b": -5.0, "M-09": 0.1, "M-10": 0.0, "guilt": 0.0}
# Which direction is harm: a fall in a share, a rise in a count or in guilt.
HARM_SIGN = {"M-01": -1, "M-01b": -1, "M-09": 1, "M-10": 1, "guilt": 1}
# The first weekly look at which every participant is in v4 (the latest switch is after 6 weeks).
FULL_SWITCH_LOOK = 7


# ─── Inputs ──────────────────────────────────────────────────────────────────


def load_registry() -> dict:
    return json.loads((HERE / "registry.json").read_text())


def boundaries(looks: int, alpha: float) -> list[float]:
    """The z boundaries from alpha-spending.cjs, the same calculator the pre-registration table uses."""
    out = subprocess.run(
        ["node", str(HERE / "alpha-spending.cjs"), str(looks), str(alpha)],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return [float(line.split("\t")[3]) for line in out.strip().splitlines()]


def read_jsonl(path: Path) -> list[dict]:
    with path.open() as handle:
        return [json.loads(line) for line in handle if line.strip()]


def load_daily(path: Path) -> pd.DataFrame:
    rows = []
    for row in read_jsonl(path):
        p = row["payload"]
        arms = p["arms"]
        status = p["status"]
        day = p.get("day") or {}
        m10 = (day.get("m10") or {}).get("opens")
        m09 = day.get("m09") or {}
        v4 = arms["phase"] == "v4"
        factors = {}
        for name, level in FACTORS.items():
            if not v4:
                factors[f"{name}_on"] = 0.0
            elif name in arms:
                factors[f"{name}_on"] = float(arms[name] == level)
            else:
                # A version 1 record has no fade arm: unknown, not the control.
                factors[f"{name}_on"] = np.nan
        rows.append(
            {
                "pid": row["participant"],
                "stratum": row["stratum"],
                "study_day": p["study_day"],
                "week": p["study_day"] // 7 + 1,
                "v4": int(v4),
                **factors,
                "status": status,
                "kept": np.nan if status in NOT_COUNTED else float(status in KEPT),
                "same_day": float(status == "same_day") if status in KEPT else np.nan,
                "m10": float(m10) if isinstance(m10, (int, float)) else np.nan,
                "m09": float(sum(v for v in m09.values() if isinstance(v, (int, float)))),
                "version": p["v"],
            }
        )
    return pd.DataFrame(rows)


def load_surveys(path: Path) -> pd.DataFrame:
    def mean(values):
        answered = [v for v in values if v is not None]
        return float(np.mean(answered)) if answered else np.nan

    rows = []
    for row in read_jsonl(path):
        p = row["payload"]
        if p.get("skipped"):
            continue
        autonomous, controlled = mean(p["autonomy"][:3]), mean(p["autonomy"][3:])
        rules = [r for r in p["rules"] if r is not None]
        rows.append(
            {
                "pid": row["participant"],
                "stratum": row["stratum"],
                "wave": p["wave"],
                "srbai": mean(p["srbai"]),
                "rai": autonomous - controlled,
                "guilt": mean(p["guilt"]),
                "rules": float(np.mean(rules)) if rules else np.nan,
                "recall": float(p["recall"]) if p["recall"] is not None else np.nan,
            }
        )
    return pd.DataFrame(rows, columns=["pid", "stratum", "wave", "srbai", "rai", "guilt", "rules", "recall"])


def person_arms(daily: pd.DataFrame) -> pd.DataFrame:
    """Each participant's person-level arms, read from their v4 days."""
    v4 = daily[daily.v4 == 1]
    return v4.groupby("pid")[["voice_on", "fade_on"]].max().reset_index()


# ─── Models ──────────────────────────────────────────────────────────────────


def interval(estimate: float, se: float, scale: float = 1.0) -> dict:
    return {
        "estimate": estimate * scale,
        "se": se * scale,
        "ci90": [(estimate - Z90 * se) * scale, (estimate + Z90 * se) * scale],
        "z": estimate / se if se > 0 else float("nan"),
    }


def mixed_logit(daily: pd.DataFrame) -> dict:
    """M-01: logistic mixed model with a random intercept per person."""
    d = daily.dropna(subset=["kept", "fade_on"]).copy()
    formula = "kept ~ v4 + voice_on + expressive_on + sounds_on + fade_on + C(week) + C(stratum)"
    model = BinomialBayesMixedGLM.from_formula(formula, {"person": "0 + C(pid)"}, d)
    # The posterior mode with Laplace standard errors. Variational Bayes (fit_vb) understated the
    # errors of the person-level arms about threefold on the synthetic export, so its intervals missed
    # a planted zero; the Laplace errors carry the random intercepts' uncertainty.
    result = model.fit_map()
    names = list(model.exog_names)
    out: dict = {}
    for term in ["v4", "voice_on", "expressive_on", "sounds_on", "fade_on"]:
        i = names.index(term)
        est = interval(float(result.fe_mean[i]), float(result.fe_sd[i]))
        est["odds_ratio"] = math.exp(est["estimate"])
        est["odds_ratio_ci90"] = [math.exp(est["ci90"][0]), math.exp(est["ci90"][1])]
        out[term] = est
    out["person_sd"] = float(np.exp(result.vcp_mean[0]))
    out["rows"] = int(len(d))
    out["people"] = int(d.pid.nunique())
    return out


def gee(d: pd.DataFrame, outcome: str, terms: list[str], extra: str = " + C(week) + C(stratum)") -> dict:
    """A linear model by GEE: exchangeable working correlation within a person, cluster-robust errors."""
    d = d.dropna(subset=[outcome, *terms])
    formula = f"{outcome} ~ {' + '.join(terms)}{extra}"
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        fit = smf.gee(
            formula, groups="pid", data=d, family=sm.families.Gaussian(), cov_struct=sm.cov_struct.Exchangeable()
        ).fit()
    return {term: (float(fit.params[term]), float(fit.bse[term])) for term in terms}


def gee_pp(d: pd.DataFrame, outcome: str, terms: list[str], extra: str = " + C(week) + C(stratum)") -> dict:
    """The same, for a 0/1 outcome, in percentage points."""
    return {term: interval(est, se, 100) for term, (est, se) in gee(d, outcome, terms, extra).items()}


def ancova(surveys: pd.DataFrame, arms: pd.DataFrame, score: str) -> dict:
    """The day-84 score by person-level arm, adjusted for the day-0 score and stratum (OLS, HC3)."""
    if surveys.empty:
        return {}
    base = surveys[surveys.wave == 0][["pid", score]].rename(columns={score: "baseline"})
    end = surveys[surveys.wave == 84][["pid", "stratum", score]]
    d = end.merge(base, on="pid").merge(arms, on="pid").dropna()
    if d.pid.nunique() < 10:
        return {}
    fit = smf.ols(f"{score} ~ baseline + voice_on + fade_on + C(stratum)", data=d).fit(cov_type="HC3")
    return {term: interval(float(fit.params[term]), float(fit.bse[term])) for term in ["voice_on", "fade_on"]}


def decisions(daily: pd.DataFrame, surveys: pd.DataFrame, registry: dict) -> dict:
    margins = {e["id"]: e["margin"] for e in registry["experiments"]}
    terms = ["voice_on", "expressive_on", "sounds_on", "fade_on"]
    m01 = gee_pp(daily, "kept", ["v4", *terms])
    m01b = gee_pp(daily[daily.v4 == 1], "same_day", terms)
    out: dict = {"m01_pp": m01, "m01b_pp": m01b}
    # Switch: the version difference the study is powered for.
    out["switch"] = {"v4_minus_baseline_pp": m01["v4"], "power_target_pp": margins["switch"]}
    # Voice: Zayt stays unless plain is better by more than the margin with the interval excluding 0.
    zayt = m01["voice_on"]
    plain_better = -zayt["estimate"] > margins["voice"] and zayt["ci90"][1] < 0
    out["voice"] = {
        "zayt_minus_plain_pp": zayt,
        "zayt_noninferior": zayt["ci90"][0] > -margins["voice"],
        "decision": "plain becomes the default" if plain_better else "Zayt's voice stays the default",
    }
    # Expressive: ship on when the M-01 lower bound is above -2 and M-01b is not worse by more than 3.
    exp_m01, exp_m01b = m01["expressive_on"], m01b["expressive_on"]
    ship = exp_m01["ci90"][0] > -margins["expressive"] and exp_m01b["ci90"][0] > -3
    out["expressive"] = {
        "on_minus_off_pp": exp_m01,
        "m01b_on_minus_off_pp": exp_m01b,
        "decision": "expressive evenings ship on" if ship else "calm becomes the default",
    }
    # Sounds: keep unless on is worse by more than the margin with the interval excluding 0.
    snd = m01["sounds_on"]
    worse = -snd["estimate"] > margins["sounds"] and snd["ci90"][1] < 0
    out["sounds"] = {"on_minus_off_pp": snd, "decision": "sounds off by default" if worse else "sounds stay"}
    # Fade: fallback becomes the default offer if M-01 is non-inferior by the margin and M-16 is higher.
    fade = m01["fade_on"]
    m16 = ancova(surveys, person_arms(daily), "srbai").get("fade_on")
    m16_higher = bool(m16 and m16["ci90"][0] > 0)
    noninferior = fade["ci90"][0] > -margins["fade"]
    out["fade"] = {
        "fallback_minus_lead_pp": fade,
        "m01_noninferior": noninferior,
        "m16_fallback_minus_lead": m16,
        "m16_higher": m16_higher,
        "decision": "fallback becomes the default offer" if noninferior and m16_higher else "lead stays the default",
    }
    return out


def questionnaires(daily: pd.DataFrame, surveys: pd.DataFrame) -> dict:
    out: dict = {}
    if surveys.empty:
        return out
    arms = person_arms(daily)
    for score in ["srbai", "rai", "guilt"]:
        d = surveys.dropna(subset=[score])
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            fit = smf.mixedlm(f"{score} ~ C(wave) + C(stratum)", d, groups=d["pid"]).fit(reml=True)
        out[score] = {
            "means_by_wave": {int(k): round(float(v), 3) for k, v in d.groupby("wave")[score].mean().items()},
            "change_42": interval(float(fit.params["C(wave)[T.42]"]), float(fit.bse["C(wave)[T.42]"])),
            "change_84": interval(float(fit.params["C(wave)[T.84]"]), float(fit.bse["C(wave)[T.84]"])),
            "day84_by_arm": ancova(surveys, arms, score),
        }
    out["m15_rules_right_day42"] = float(surveys[surveys.wave == 42].rules.mean())
    out["recall_day84"] = float(surveys[surveys.wave == 84].recall.mean())
    return out


# ─── Harm stops ──────────────────────────────────────────────────────────────


def harm_metric(daily: pd.DataFrame, surveys: pd.DataFrame, metric: str, factor: str):
    """The arm's change against control on one harm metric, in the metric's unit, with its SE, or None."""
    term = "v4" if factor == "switch" else f"{factor}_on"
    if metric == "guilt":
        # Guilt is judged in the scrupulosity stratum, and only for factors a person keeps across waves.
        if factor in ("expressive", "sounds") or surveys.empty:
            return None
        s = surveys[surveys.stratum == "scrupulosity"].merge(person_arms(daily), on="pid", how="left")
        if factor == "switch":
            s = s.assign(v4=(s.wave > 0).astype(int))
        else:
            s = s[s.wave > 0]
        s = s.dropna(subset=["guilt", term])
        if s.pid.nunique() < 6 or s[term].nunique() < 2:
            return None
        fit = smf.ols(f"guilt ~ {term}", data=s).fit(cov_type="cluster", cov_kwds={"groups": pd.factorize(s.pid)[0]})
        return float(fit.params[term]), float(fit.bse[term])
    outcome, scale = {"M-01": ("kept", 100), "M-01b": ("same_day", 100), "M-10": ("m10", 1), "M-09": ("m09", 1)}[
        metric
    ]
    d = daily if factor == "switch" else daily[daily.v4 == 1]
    d = d.dropna(subset=[outcome, term])
    # Too few people, one arm only, or an outcome that never varies (no event yet): nothing to judge.
    if d.pid.nunique() < 6 or d[term].nunique() < 2 or d[outcome].nunique() < 2:
        return None
    est, se = gee(d, outcome, [term], " + C(week)" if d.week.nunique() > 1 else "")[term]
    return est * scale, se * scale


def harm_stops(daily: pd.DataFrame, surveys: pd.DataFrame, registry: dict) -> dict:
    looks = registry["weeks"]
    bounds = boundaries(looks, registry["alpha"])
    out: dict = {"boundaries": bounds, "factors": {}}
    for exp in registry["experiments"]:
        factor = exp["id"]
        result: dict = {}
        for metric in exp["harm"]:
            if metric not in HARM_SIGN:
                result[metric] = {"status": "read from the metrics tree of the real export; not planted here"}
                continue
            trail: list = []
            run = 0
            stopped = None
            for look in range(1, looks + 1):
                upto = daily[daily.study_day < 7 * look]
                # The questionnaire waves known by this look: day 0, then day 42 from week 7.
                known = surveys[surveys.wave <= (42 if look >= 7 else 0)] if not surveys.empty else surveys
                got = harm_metric(upto, known, metric, factor)
                if got is None:
                    continue
                est, se = got
                z = HARM_SIGN[metric] * est / se if se > 0 else 0.0
                past = HARM_SIGN[metric] * (est - HARM_THRESHOLDS[metric]) > 0
                # The two-week confirmation counts a look only from week 7, when every participant has
                # switched to v4, and only when the estimate is past the threshold and the harm is itself
                # significant one-sided at 0.05. On null synthetic data the bare estimate stopped Zayt's
                # voice at week 4, when only the week-2 group had switched. Before week 7 the
                # alpha-spending boundary alone guards, which is what it is built for.
                confirming = look >= FULL_SWITCH_LOOK and past and stats.norm.sf(z) < 0.05
                run = run + 1 if confirming else 0
                trail.append({"look": look, "estimate": round(est, 3), "z": round(z, 3), "boundary": bounds[look - 1]})
                reason = None
                if z > bounds[look - 1]:
                    reason = "z crossed the alpha-spending boundary"
                elif run >= 2 and HARM_THRESHOLDS[metric] != 0:
                    # "Any increase" thresholds (M-10, guilt) are judged by the boundary alone, or by the
                    # guilt rule below: a zero threshold would stop on noise half the time.
                    reason = "point estimate past the 9.7 threshold in two consecutive looks"
                elif metric == "guilt" and past and stats.norm.sf(z) < 0.05:
                    reason = "guilt in the scrupulosity stratum past its threshold with p < 0.05"
                if reason and stopped is None:
                    stopped = {"look": look, "reason": reason}
            result[metric] = {"stopped": stopped, "looks": trail} if trail else {"status": "no variation in the export"}
        out["factors"][factor] = result
    return out


def to_json(value):
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        return float(value)
    if isinstance(value, (np.bool_,)):
        return bool(value)
    return str(value)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Hafiz engagement study analysis")
    parser.add_argument("--daily", type=Path, required=True)
    parser.add_argument("--surveys", type=Path, required=True)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--skip-harm", action="store_true", help="leave out the weekly looks")
    args = parser.parse_args(argv)

    registry = load_registry()
    daily = load_daily(args.daily)
    surveys = load_surveys(args.surveys)
    report = {
        "rows": int(len(daily)),
        "people": int(daily.pid.nunique()),
        "record_versions": {int(k): int(v) for k, v in daily.version.value_counts().items()},
        "m01_mixed_logit": mixed_logit(daily),
        "decisions": decisions(daily, surveys, registry),
        "questionnaires": questionnaires(daily, surveys),
    }
    if not args.skip_harm:
        report["harm_stops"] = harm_stops(daily, surveys, registry)
    text = json.dumps(report, indent=2, default=to_json)
    if args.json:
        args.json.write_text(text + "\n")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
