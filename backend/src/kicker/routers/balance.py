from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from .. import auth, elo, results, schemas
from ..db import get_db

router = APIRouter(prefix="/api", tags=["balance"])


@router.post("/balance")
def balance(
    payload: schemas.BalanceIn,
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
) -> schemas.BalanceOut:
    from fastapi import HTTPException

    if len(set(payload.player_ids)) != 4:
        raise HTTPException(400, "Need four distinct players")
    users = results.roster(db, org_id, payload.player_ids)
    best, alternatives = elo.best_balanced_lineup([results.ratings(u) for u in users.values()])
    return schemas.BalanceOut(
        best=schemas.LineupOut.model_validate(best, from_attributes=True),
        alternatives=[
            schemas.LineupOut.model_validate(lu, from_attributes=True) for lu in alternatives
        ],
    )


@router.post("/preview")
def preview(
    payload: schemas.PreviewIn,
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
) -> schemas.PreviewOut:
    results.validate_players(payload.mode, payload.players)
    users = results.roster(db, org_id, [p.user_id for p in payload.players])
    lineup = results.lineup(payload.mode, payload.players, users)
    probability, outcomes = elo.preview_outcomes(lineup, payload.goals_to_win)
    return schemas.PreviewOut(
        win_prob_team1=probability,
        outcomes=[
            schemas.PreviewOutcome(team1_score=a, team2_score=b, deltas=deltas)
            for a, b, deltas in outcomes
        ],
    )
