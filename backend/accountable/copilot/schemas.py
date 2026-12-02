"""What the Copilot's routes take and give (Z3, Z15, Z16)."""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

from accountable import api

MAX_MESSAGES = 20
MAX_QUESTION = 2000
MAX_EARLIER = 4000

FIELD_MESSAGES = {
    "messages": "Send between 1 and 20 messages",
    "text": "Keep each message to 4,000 characters, and your own to 2,000",
}


class Turn(api.Request):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=MAX_EARLIER)


class Chat(api.Request):
    messages: list[Turn] = Field(min_length=1, max_length=MAX_MESSAGES)

    @model_validator(mode="after")
    def _ends_with_a_question(self) -> "Chat":
        last = self.messages[-1]
        if last.role != "user" or not last.text.strip() or len(last.text) > MAX_QUESTION:
            raise ValueError("The last message must be yours, up to 2,000 characters")
        return self


class Nothing(api.Request):
    """The body of a Confirm or a Cancel, which names the confirmation in its address and sends nothing else."""


class Status(BaseModel):
    available: bool
    model: str
    problem: str | None = None
