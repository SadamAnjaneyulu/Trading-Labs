"""Published U.S. national CPI release dates from 2022 through December 23, 2026.

Dates are Eastern Time publication dates for the monthly CPI news release.
"""

# BLS release archive: https://www.bls.gov/bls/news-release/cpi.htm
# The November 2026 release was published December 10, 2026:
# https://www.bls.gov/news.release/archives/cpi_12102026.htm
# The December 2026 reference month was scheduled for January 13, 2027:
# https://www.bls.gov/schedule/news_release/cpi.htm
# The 2025 lapse in appropriations delayed the September report to October 24.
# BLS did not publish an October report and published November's on December 18.
# The 2026 lapse moved the January 2026 report from February 11 to February 13.
# https://www.bls.gov/bls/2025-lapse-revised-release-dates.htm
# https://www.bls.gov/news.release/archives/cpi_10242025.htm
CPI_DATES: set[str] = {
    "2022-01-12",
    "2022-02-10",
    "2022-03-10",
    "2022-04-12",
    "2022-05-11",
    "2022-06-10",
    "2022-07-13",
    "2022-08-10",
    "2022-09-13",
    "2022-10-13",
    "2022-11-10",
    "2022-12-13",

    "2023-01-12",
    "2023-02-14",
    "2023-03-14",
    "2023-04-12",
    "2023-05-10",
    "2023-06-13",
    "2023-07-12",
    "2023-08-10",
    "2023-09-13",
    "2023-10-12",
    "2023-11-14",
    "2023-12-12",

    "2024-01-11",
    "2024-02-13",
    "2024-03-12",
    "2024-04-10",
    "2024-05-15",
    "2024-06-12",
    "2024-07-11",
    "2024-08-14",
    "2024-09-11",
    "2024-10-10",
    "2024-11-13",
    "2024-12-11",

    "2025-01-15",
    "2025-02-12",
    "2025-03-12",
    "2025-04-10",
    "2025-05-13",
    "2025-06-11",
    "2025-07-15",
    "2025-08-12",
    "2025-09-11",
    "2025-10-24",
    "2025-12-18",

    "2026-01-13",
    "2026-02-13",
    "2026-03-11",
    "2026-04-10",
    "2026-05-12",
    "2026-06-10",
    "2026-07-14",
    "2026-08-12",
    "2026-09-11",
    "2026-10-14",
    "2026-11-10",
    "2026-12-10",
}
