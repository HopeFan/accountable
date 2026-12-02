"""The changes waiting for a person's yes (Z9, Z10), and who is being worked for.

Both are kept in memory: the app is one process (W6), so none is shared, and a restart loses them.
A lost confirmation is an expired one, and Confirm says so.
"""

import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

LIFE_SECONDS = 30 * 60


@dataclass(frozen=True)
class Held:
    """One change the model asked for, as it will be made, with the sentences the backend wrote for it."""

    tool: str
    arguments: dict[str, Any]
    will: str
    did: str


@dataclass(frozen=True)
class Confirmation:
    id: str
    user_id: str
    changes: tuple[Held, ...]
    made_at: float


@dataclass
class ConfirmationStore:
    """At most one confirmation for each person. A new one replaces the old."""

    clock: Callable[[], float] = time.monotonic
    _waiting: dict[str, Confirmation] = field(default_factory=dict)

    def put(self, user_id: str, changes: list[Held]) -> Confirmation:
        confirmation = Confirmation(secrets.token_urlsafe(16), user_id, tuple(changes), self.clock())
        self._waiting[user_id] = confirmation
        return confirmation

    def take(self, user_id: str, confirmation_id: str) -> Confirmation | None:
        """The person's own waiting confirmation, taken out so it can't run twice, if it is this one and not too old."""
        waiting = self._waiting.get(user_id)
        if waiting is None or not secrets.compare_digest(waiting.id, confirmation_id):
            return None
        del self._waiting[user_id]
        return waiting if self.clock() - waiting.made_at <= LIFE_SECONDS else None

    def drop(self, user_id: str, confirmation_id: str | None = None) -> None:
        """Forgets the person's waiting confirmation, or only the one named if one is."""
        waiting = self._waiting.get(user_id)
        if waiting is not None and (confirmation_id is None or secrets.compare_digest(waiting.id, confirmation_id)):
            del self._waiting[user_id]


@dataclass
class Busy:
    """Who has a message being worked on, so a person has one at a time."""

    _working: set[str] = field(default_factory=set)

    def begin(self, user_id: str) -> bool:
        if user_id in self._working:
            return False
        self._working.add(user_id)
        return True

    def end(self, user_id: str) -> None:
        self._working.discard(user_id)
