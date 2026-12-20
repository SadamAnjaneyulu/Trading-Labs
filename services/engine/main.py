"""Entry point for serverless hosts (Vercel detects a FastAPI `app` in main.py)."""
from engine.api import app  # noqa: F401
from engine import ml_api  # noqa: F401  (registers the /ml and /research/ml routes on app)
