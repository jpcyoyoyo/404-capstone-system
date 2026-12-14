"""Quality flags: full-scale readings (9 Nov 2026) and the CO2 warm-up."""
from datetime import timedelta

from greenhouse import quality

from .conftest import T0


def co2(reg, raw, *, since_start_s=600, ok=True):
    sd = reg.sensor("co2_01")
    return quality.evaluate(sd, raw, ok, None, T0, T0 - timedelta(seconds=since_start_s))


def test_registry_sets_mhz19b_full_scale(reg):
    assert float(reg.sensor("co2_01").extra["full_scale"]) == 5000


def test_co2_at_full_scale_is_invalid(reg):
    # 7-9 Nov 2026: 36 readings of exactly 5000 ppm were stored VALID.
    assert co2(reg, 5000.0) == (None, "INVALID")


def test_co2_above_full_scale_is_invalid(reg):
    assert co2(reg, 5001.0) == (None, "INVALID")


def test_co2_just_below_full_scale_is_valid(reg):
    assert co2(reg, 4999.0) == (4999.0, "VALID")


def test_normal_co2_is_valid(reg):
    assert co2(reg, 404.0) == (404.0, "VALID")


def test_full_scale_during_warmup_is_invalid_not_warming(reg):
    # The 5 WARMING rows at 5000 ppm would now be INVALID with the value cleared.
    assert co2(reg, 5000.0, since_start_s=30) == (None, "INVALID")


def test_normal_co2_during_warmup_is_warming(reg):
    assert co2(reg, 404.0, since_start_s=30) == (404.0, "WARMING")


def test_below_plausible_range_still_invalid(reg):
    assert co2(reg, 250.0) == (None, "INVALID")


def test_failed_read_still_invalid(reg):
    assert co2(reg, None, ok=False) == (None, "INVALID")


def test_sensor_without_full_scale_unchanged(reg):
    sd = next(s for s in reg.sensors if s.type == "temperature")
    assert "full_scale" not in sd.extra
    v, q = quality.evaluate(sd, 25.0, True, None, T0, T0 - timedelta(hours=1))
    assert (v, q) == (25.0, "VALID")


# ── EC ceiling (A6 E3, 7 Nov; fixed 14 Dec 2026) ─────────────────────────────
EC_CAL = {"slope": 2.0, "intercept": 0.0, "kind": "ec", "compensate": False}


def ec(reg, raw):
    return quality.evaluate(reg.sensor("ec_01"), raw, True, EC_CAL, T0, T0 - timedelta(seconds=600))


def test_ec_at_the_boards_ceiling_is_invalid(reg):
    # the TDS board's output stops rising at about 1.04-1.05 V
    assert ec(reg, 1.0) == (None, "INVALID")
    assert ec(reg, 1.045) == (None, "INVALID")


def test_ec_below_the_ceiling_is_valid(reg):
    assert ec(reg, 0.55) == (1.1, "VALID")


# ── N5 (13 Dec 2026): soil counts outside a probe's calibrated dry-wet range ──────────────────
SOIL_CAL = {"dry": 21800, "wet": 7800}       # span 14,000 counts


def soil(reg, raw):
    return quality.evaluate(reg.sensor("soil_z1_01"), raw, True, SOIL_CAL, T0, T0 - timedelta(seconds=600))


def test_soil_a_little_past_dry_or_wet_is_clamped_valid(reg):
    assert soil(reg, 22500) == (0.0, "VALID")      # within a quarter span past dry
    assert soil(reg, 7000) == (100.0, "VALID")     # within a quarter span past wet


def test_soil_far_outside_the_range_is_invalid(reg):
    # values seen on Node B on 13 Dec: -1, 0, -32768, -7296, 25472 counts
    for raw in (-1, 0, -32768, -7296, 25472, 300):
        assert soil(reg, raw) == (None, "INVALID"), raw
