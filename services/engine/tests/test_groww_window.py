from datetime import datetime, timezone

from engine.groww_window import minutes_left


def at(hour, minute, day=23):
    return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)


def test_a_run_ends_when_the_groww_login_does_at_six_in_the_morning_in_india():
    assert minutes_left(at(16, 30)) == 8 * 60 - 15        # 22:00 IST


def test_a_run_never_outlasts_a_kaggle_session():
    assert minutes_left(at(3, 0)) == 11 * 60 + 30         # 08:30 IST, 21 hours of login left


def test_just_before_the_login_ends_there_is_no_time_left():
    assert minutes_left(at(0, 20)) == 0                   # 05:50 IST
