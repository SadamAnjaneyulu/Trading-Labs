"""How long a download may run: Groww's login ends at 06:00 in India."""
from datetime import datetime, time, timedelta

from engine.groww_history import IST

LOGIN_ENDS = time(6, 0)
MARGIN = 15         # minutes kept back so the run ends by itself, with its report
LONGEST = 11 * 60 + 30   # Kaggle stops a session at 12 hours


def minutes_left(now: datetime) -> int:
    local = now.astimezone(IST)
    end = local.replace(hour=LOGIN_ENDS.hour, minute=LOGIN_ENDS.minute, second=0, microsecond=0)
    if end <= local:
        end += timedelta(days=1)
    return max(0, min(LONGEST, int((end - local).total_seconds() // 60) - MARGIN))
