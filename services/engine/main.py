"""Entry point for serverless hosts (Vercel detects a FastAPI `app` in main.py)."""
from engine.api import app  # noqa: F401
from engine import bulk_api, ml_api, options_api  # noqa: F401  (register the /bulk, /ml, /research/ml and /options routes on app)
