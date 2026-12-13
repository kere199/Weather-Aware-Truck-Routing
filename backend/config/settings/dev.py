from .base import *  # noqa: F403

# In development the frontend is served by the Vite dev server (with its own headers);
# Django only serves the JSON API here, so the base CSP can stay unchanged.
DEBUG = True
