#!/usr/bin/env python3
"""A synthetic study export with planted effects, in the exact shape the server stores.

Writes study_daily.jsonl and study_surveys.jsonl for scripts/study/analysis.py. No real data: the
participants, codes and answers are generated from a seed. Use it to rehearse the analysis and to
check that it recovers what was planted:

  python scripts/study/synthetic.py --out /tmp/hafiz-study-synthetic
  python scripts/study/synthetic.py --out /tmp/hafiz-study-synthetic --check

Planted by default (log-odds for daily practice, scale points for the questionnaires):
  v4 phase +0.50, expressive evening on +0.20, voice 0, sounds 0, fade fallback 0 on M-01,
  SRBAI +0.40 for everyone from day 0 to day 84 and a further +0.60 at day 84 in the fallback arm.
Widgets (M-07): placed at 3 percent of days, kept 28 days at 85 percent. Off-app entries (M-22): 15
percent of days, 30 percent of them on stake days, 25 percent made late on either kind of day.
Opt-outs (M-09): a setting turned off on 2 percent of days. These come from a second random stream. The
metrics tree of each record carries both as running counts, as computeMetrics does on the device.
With --harm sounds, sounds on also lowers daily practice by 0.70 log-odds, which the harm stop must catch.
With --harm widget, Zayt's voice keeps a widget at 45 percent instead of 85 (M-07). With --harm offapp,
expressive evenings on raise the late share on stake days to 60 percent (M-22).
Ten participants send version 1 records (an app from before the fade arm), which the analysis must read.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np

STRATA = [("adult", 70), ("scrupulosity", 20), ("parent", 15), ("hafiz", 15)]
DAYS = 84
BASE = math.log(0.55 / 0.45)
PLANTED = {"v4": 0.50, "expressive_on": 0.20, "voice_on": 0.0, "sounds_on": 0.0, "fade_on": 0.0}
SRBAI_GROWTH = 0.40
SRBAI_FADE = 0.60
PERSON_SD = 0.9
OLD_APP_PEOPLE = 10
WIDGET_RATE = 0.03
WIDGET_KEPT = 0.85
WIDGET_KEPT_HARM = 0.45
OFFAPP_RATE = 0.15
STAKE_SHARE = 0.30
LATE_SHARE = 0.25
LATE_SHARE_HARM = 0.60
OPT_OUT_RATE = 0.02
# A widget is counted on the record of the 27th day after it was placed (see analysis.py).
WIDGET_RESOLVES_AFTER = 27


def share(count: int, of: int) -> dict | None:
    return {"count": count, "of": of, "share": round(count / of, 3) if of else None}


def clip(value: float, low: int, high: int) -> int:
    return int(min(high, max(low, round(value))))


def generate(seed: int, harm: str | None) -> tuple[list[dict], list[dict]]:
    rng = np.random.default_rng(seed)
    # A second stream for the widget, off-app and opt-out events, so adding them left the first
    # stream, and the planted figures the pre-registration reports, unchanged.
    events = np.random.default_rng([seed, 1])
    daily: list[dict] = []
    surveys: list[dict] = []
    index = 0
    for stratum, count in STRATA:
        for _ in range(count):
            index += 1
            pid = hashlib.sha256(f"synthetic-{seed}-{index}".encode()).hexdigest()
            old_app = index <= OLD_APP_PEOPLE
            u = rng.normal(0, PERSON_SD)
            switch_week = int(rng.choice([2, 4, 6]))
            voice = "zayt" if rng.random() < 0.5 else "plain"
            fade = "fallback" if rng.random() < 0.5 else "lead"
            # Running counts for the metrics tree, and the widgets waiting for their 28 days.
            widgets_due: dict[int, list[bool]] = {}
            m07 = [0, 0]
            m22 = {"stake": [0, 0], "other": [0, 0]}
            for day in range(DAYS):
                v4 = day >= switch_week * 7
                expressive = ("on" if rng.random() < 0.5 else "off") if v4 else None
                sounds = ("on" if rng.random() < 0.5 else "off") if v4 else None
                eta = BASE + u - 0.01 * (day // 7)
                if v4:
                    eta += PLANTED["v4"]
                    eta += PLANTED["expressive_on"] * (expressive == "on")
                    eta += PLANTED["voice_on"] * (voice == "zayt")
                    eta += PLANTED["sounds_on"] * (sounds == "on")
                    eta += PLANTED["fade_on"] * (fade == "fallback")
                    if harm == "sounds" and sounds == "on":
                        eta -= 0.70
                draw = rng.random()
                if draw < 0.03:
                    status = "excused"
                elif draw < 0.05:
                    status = "rest"
                elif rng.random() < 1 / (1 + math.exp(-eta)):
                    status = "same_day" if rng.random() < 0.85 else "made_up"
                else:
                    status = "missed" if rng.random() < 0.7 else "grace"
                if events.random() < WIDGET_RATE:
                    harmed = harm == "widget" and v4 and voice == "zayt"
                    kept = bool(events.random() < (WIDGET_KEPT_HARM if harmed else WIDGET_KEPT))
                    widgets_due.setdefault(day + WIDGET_RESOLVES_AFTER, []).append(kept)
                for kept in widgets_due.pop(day, []):
                    m07[0] += int(kept)
                    m07[1] += 1
                if events.random() < OFFAPP_RATE:
                    stake = events.random() < STAKE_SHARE
                    harmed = harm == "offapp" and stake and expressive == "on"
                    late = bool(events.random() < (LATE_SHARE_HARM if harmed else LATE_SHARE))
                    bucket = m22["stake" if stake else "other"]
                    bucket[0] += int(late)
                    bucket[1] += 1
                # M-09: a setting turned off on 2 percent of days.
                opt_out = {"reminders": 1} if events.random() < OPT_OUT_RATE else {}
                metrics = {}
                if m07[1]:
                    metrics["m07"] = share(*m07)
                if m22["stake"][1] or m22["other"][1]:
                    metrics["m22"] = {"stakeDays": share(*m22["stake"]), "otherDays": share(*m22["other"])}
                arms = {
                    "phase": "v4" if v4 else "baseline",
                    "switch_week": switch_week,
                    "voice": voice if v4 else None,
                    "expressive": expressive,
                    "sounds": sounds,
                }
                if not old_app:
                    arms["fade"] = fade if v4 else None
                payload = {
                    "v": 1 if old_app else 2,
                    "app": "1.0.25",
                    "locale": "ar" if index % 2 else "en",
                    "profile": "child" if stratum == "parent" else "hafiz" if stratum == "hafiz" else "self",
                    "lifecycle": "LS-3",
                    "study_day": day,
                    "arms": arms,
                    "own": {"calm_evenings": False, "zayt_talks": True, "zayt_sounds": True, "show_streak": True},
                    "status": status,
                    "evening": None,
                    "day": {"m05": {"delivered": 1, "started": 0, "minimum": 0}, "m09": opt_out, "m10": {"opens": int(rng.poisson(0.2)), "nights": 0}},
                    "metrics": metrics,
                }
                daily.append({"participant": pid, "stratum": stratum, "local_date": f"day-{day}", "payload": payload})
            habit = rng.normal(0, 0.8)
            for wave in (0, 42, 84):
                if rng.random() < 0.08:
                    surveys.append(
                        {"participant": pid, "stratum": stratum, "wave": wave, "payload": skipped(wave, stratum)}
                    )
                    continue
                growth = SRBAI_GROWTH * wave / 84 + (SRBAI_FADE if wave == 84 and fade == "fallback" else 0)
                srbai = [clip(3.5 + habit + growth + rng.normal(0, 0.7), 1, 7) for _ in range(4)]
                autonomy = [clip(5.2 + rng.normal(0, 1), 1, 7) for _ in range(3)] + [
                    clip(3.0 + (0.8 if stratum == "scrupulosity" else 0) + rng.normal(0, 1), 1, 7) for _ in range(3)
                ]
                guilt = [clip((2.8 if stratum == "scrupulosity" else 1.9) + rng.normal(0, 0.8), 1, 5) for _ in range(3)]
                right = 0.7 if wave == 0 else 0.85
                rules = [bool(rng.random() < right) for _ in range(3)]
                surveys.append(
                    {
                        "participant": pid,
                        "stratum": stratum,
                        "wave": wave,
                        "payload": {
                            "v": 1,
                            "wave": wave,
                            "study_day": wave + int(rng.integers(0, 5)),
                            "app": "1.0.25",
                            "locale": "ar" if index % 2 else "en",
                            "profile": "self",
                            "skipped": False,
                            "srbai": srbai,
                            "autonomy": autonomy,
                            "guilt": guilt,
                            "rules": rules,
                            "recall": bool(rng.random() < 0.6) if wave == 84 else None,
                        },
                    }
                )
    return daily, surveys


def skipped(wave: int, stratum: str) -> dict:
    return {
        "v": 1,
        "wave": wave,
        "study_day": wave,
        "app": "1.0.25",
        "locale": "en",
        "profile": "self",
        "skipped": True,
        "srbai": [None] * 4,
        "autonomy": [None] * 6,
        "guilt": [None] * 3,
        "rules": [None] * 3,
        "recall": None,
    }


def write(out: Path, daily: list[dict], surveys: list[dict]) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "study_daily.jsonl").write_text("".join(json.dumps(row) + "\n" for row in daily))
    (out / "study_surveys.jsonl").write_text("".join(json.dumps(row) + "\n" for row in surveys))


def check(out: Path, harm: str | None) -> int:
    """Runs the analysis and checks that every planted effect lies inside its 90 percent interval."""
    report_path = out / "report.json"
    subprocess.run(
        [
            sys.executable,
            str(Path(__file__).with_name("analysis.py")),
            "--daily",
            str(out / "study_daily.jsonl"),
            "--surveys",
            str(out / "study_surveys.jsonl"),
            "--json",
            str(report_path),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    report = json.loads(report_path.read_text())
    logit = report["m01_mixed_logit"]
    lines = []
    failures = 0

    def expect(label: str, ok: bool, detail: str) -> None:
        nonlocal failures
        failures += 0 if ok else 1
        lines.append(f"{'ok  ' if ok else 'FAIL'} {label}: {detail}")

    planted = dict(PLANTED)
    if harm == "sounds":
        planted["sounds_on"] -= 0.70
    for term, value in planted.items():
        est = logit[term]
        low, high = est["ci90"]
        expect(
            f"mixed logit {term}",
            low <= value <= high,
            f"planted {value:+.2f}, estimated {est['estimate']:+.3f} (90% CI {low:+.3f} to {high:+.3f})",
        )
    expect(
        "person random intercept SD",
        abs(logit["person_sd"] - PERSON_SD) < 0.25,
        f"planted {PERSON_SD}, estimated {logit['person_sd']:.3f}",
    )
    dec = report["decisions"]
    expect("version difference is positive", dec["switch"]["v4_minus_baseline_pp"]["ci90"][0] > 0, json.dumps(dec["switch"]["v4_minus_baseline_pp"]["ci90"]))
    srbai = report["questionnaires"]["srbai"]
    fade84 = srbai["day84_by_arm"]["fade_on"]
    expect(
        "SRBAI day-84 fade effect (ANCOVA)",
        fade84["ci90"][0] <= SRBAI_FADE <= fade84["ci90"][1],
        f"planted +{SRBAI_FADE:.2f}, estimated {fade84['estimate']:+.3f} (90% CI {fade84['ci90'][0]:+.3f} to {fade84['ci90'][1]:+.3f})",
    )
    expect(
        "SRBAI change to day 84 (mixed model)",
        srbai["change_84"]["ci90"][0] > 0,
        f"estimated {srbai['change_84']['estimate']:+.3f}, includes the fade arm's share",
    )
    stops = report["harm_stops"]["factors"]
    sounds_stop = stops["sounds"]["M-01"]["stopped"]
    # Every factor's harm list is judged: no metric is left without looks.
    unjudged = [
        f"{factor}/{metric}"
        for factor, metrics in stops.items()
        for metric, value in metrics.items()
        if "looks" not in value and "not_judged" not in value
    ]
    expect("every harm metric is judged at the weekly looks", not unjudged, json.dumps(unjudged))
    widget_stop = stops["voice"]["M-07"].get("stopped")
    offapp_stop = stops["expressive"]["M-22"].get("stopped")
    if harm == "widget":
        expect("harm stop fires for the voice on M-07", widget_stop is not None, json.dumps(widget_stop))
    elif harm == "offapp":
        expect("harm stop fires for expressive evenings on M-22", offapp_stop is not None, json.dumps(offapp_stop))
    elif harm == "sounds":
        expect("harm stop fires for sounds on M-01", sounds_stop is not None, json.dumps(sounds_stop))
        expect("sounds decision", dec["sounds"]["decision"] == "sounds off by default", dec["sounds"]["decision"])
    else:
        expect("no harm stop on M-01 for sounds", sounds_stop is None, json.dumps(sounds_stop))
        expect("expressive decision", True, dec["expressive"]["decision"])
        expect("voice decision", True, dec["voice"]["decision"])
        expect("fade decision", True, f"{dec['fade']['decision']} (M-01 non-inferior: {dec['fade']['m01_noninferior']}, M-16 higher: {dec['fade']['m16_higher']})")
    any_stops = {
        f"{factor}/{metric}": value["stopped"]
        for factor, metrics in stops.items()
        for metric, value in metrics.items()
        if isinstance(value, dict) and value.get("stopped")
    }
    lines.append(f"info harm stops that fired: {json.dumps(any_stops)}")
    lines.append(f"info record versions read: {report['record_versions']}")
    text = "\n".join(lines)
    (out / "check.txt").write_text(text + "\n")
    print(text)
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Synthetic Hafiz study export with planted effects")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=20261205)
    parser.add_argument("--harm", choices=["sounds", "widget", "offapp"], default=None)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    daily, surveys = generate(args.seed, args.harm)
    write(args.out, daily, surveys)
    print(f"wrote {len(daily)} daily rows and {len(surveys)} questionnaire rows to {args.out}")
    return check(args.out, args.harm) if args.check else 0


if __name__ == "__main__":
    sys.exit(main())
