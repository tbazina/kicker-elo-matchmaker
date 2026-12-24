from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from . import db
from .config import get_settings
from .migrate import upgrade_database
from .routers import auth as auth_router
from .routers import balance as balance_router
from .routers import matches as matches_router
from .routers import organizations as orgs_router
from .routers import play, settings_router, transfer
from .routers import stats as stats_router
from .routers import users as users_router


@asynccontextmanager
async def lifespan(_: FastAPI):
    from .models import Organization

    upgrade_database(db.engine)
    # Ensure the Default organization exists (for fresh installs).
    with db.SessionLocal() as session:
        if session.get(Organization, 1) is None:
            session.add(Organization(id=1, name="Default"))
            session.commit()
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Kicker Elo", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(auth_router.router)
    app.include_router(auth_router.config_router)
    app.include_router(users_router.router)
    app.include_router(users_router.password_router)
    app.include_router(matches_router.router)
    app.include_router(orgs_router.router)
    app.include_router(balance_router.router)
    app.include_router(settings_router.router)
    app.include_router(stats_router.router)
    app.include_router(play.router)
    app.include_router(transfer.router)

    avatars_dir = Path(settings.storage_dir) / "avatars"
    avatars_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/api/avatars", StaticFiles(directory=avatars_dir), name="avatars")

    return app


app = create_app()
