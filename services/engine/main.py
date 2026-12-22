"""Entry point for serverless hosts (Vercel detects a FastAPI `app` in main.py)."""
from engine.api import app  # noqa: F401  (importing it registers every route)
