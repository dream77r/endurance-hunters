from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.orm import DeclarativeBase, Session


class Base(DeclarativeBase):
    pass


def session(request: Request) -> Iterator[Session]:
    with Session(request.app.state.engine) as db, db.begin():
        db.info["extensions"] = request.app.state.extensions
        yield db


DB = Annotated[Session, Depends(session, scope="function")]
