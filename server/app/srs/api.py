"""M5: the review log. Devices send the answers given offline and fetch the ones from other devices.
The schedule itself (what is due when) is computed on the device with FSRS, from this log."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from ..db import get_session
from ..models import Review

router = APIRouter(prefix="/api")
Db = Annotated[Session, Depends(get_session)]

PAGE = 5000

INSERT_SLICE = 1000


class ReviewIn(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    card_id: str = Field(min_length=1, max_length=96)
    rating: int = Field(ge=1, le=4)
    reviewed_at: str = Field(min_length=10, max_length=40)
    mode: str = Field(max_length=16)
    answer: str | None = None
    duration_ms: int = Field(default=0, ge=0)

    @field_validator("reviewed_at")
    @classmethod
    def _with_zone(cls, v: str) -> str:
        """Stored as sent, but every device must be able to parse it: an ISO 8601 time with a time zone."""
        try:
            ok = datetime.fromisoformat(v).tzinfo is not None
        except ValueError:
            ok = False
        if not ok:
            raise ValueError("must be an ISO 8601 time with a time zone, e.g. 2026-11-21T20:00:00.000Z")
        return v


class ReviewsIn(BaseModel):
    reviews: list[ReviewIn]


def _out(r: Review) -> dict:
    return {
        "id": r.id,
        "seq": r.seq,
        "card_id": r.card_id,
        "rating": r.rating,
        "reviewed_at": r.reviewed_at,
        "mode": r.mode,
        "answer": r.answer,
        "duration_ms": r.duration_ms,
    }


@router.get("/reviews")
def get_reviews(db: Db, after: Annotated[int, Query(ge=0)] = 0) -> dict:
    """Answers stored after `after` (a `seq` the device already has), oldest first."""
    rows = db.scalars(select(Review).where(Review.seq > after).order_by(Review.seq).limit(PAGE)).all()
    last = db.scalar(select(func.max(Review.seq))) or 0
    return {"reviews": [_out(r) for r in rows], "last": last, "more": len(rows) == PAGE}


@router.post("/reviews")
def post_reviews(body: ReviewsIn, db: Db) -> dict:
    """Store new answers. Sending the same answer twice (a retry after a dropped connection) is harmless."""
    # Checked here, not as a Field(max_length=PAGE): Pydantic would echo the whole list in its 422.
    if len(body.reviews) > PAGE:
        raise HTTPException(
            422, f"At most {PAGE} answers in one request (got {len(body.reviews)}); send them in batches."
        )
    ids = [r.id for r in body.reviews]
    known = set(db.scalars(select(Review.id).where(Review.id.in_(ids)))) if ids else set()
    fresh = {r.id: r for r in body.reviews if r.id not in known}  # also drops duplicates inside one batch
    stored = 0
    if fresh:
        # Another request may store the same answer between the SELECT above and this INSERT (a retry that
        # had already arrived). ON CONFLICT DO NOTHING skips what appeared in the meantime, where a plain
        # INSERT would fail on the unique id; in the words of the database in use (app/db.py picks it by URL).
        # The insert says itself what it stored: rowcount is not filled in by every driver.
        insert = postgresql.insert if db.get_bind().dialect.name == "postgresql" else sqlite.insert
        # In slices: one INSERT of PAGE rows has more bound parameters than SQLite allows (32766 by default).
        rows = [r.model_dump() for r in fresh.values()]
        for i in range(0, len(rows), INSERT_SLICE):
            stmt = insert(Review).values(rows[i : i + INSERT_SLICE])
            stmt = stmt.on_conflict_do_nothing(index_elements=["id"]).returning(Review.id)
            stored += len(db.execute(stmt).scalars().all())
        db.commit()
    return {"stored": stored, "ignored": len(body.reviews) - stored}
