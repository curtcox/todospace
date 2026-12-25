"""todospace: ask what to work on, report what was done, and report what needs doing."""

from ._operations import LeaseGrant, NewTask, Outcome, TaskDetail, TaskView
from .client import Approval, Client, NoAnswer, TodospaceError, approval_of, is_lease_lost, is_passing
from .worker import Ask, GiveBack, GivenTask, Work, worker

__all__ = [
    "Approval",
    "Ask",
    "Client",
    "GiveBack",
    "GivenTask",
    "LeaseGrant",
    "NewTask",
    "NoAnswer",
    "Outcome",
    "TaskDetail",
    "TaskView",
    "TodospaceError",
    "Work",
    "approval_of",
    "is_lease_lost",
    "is_passing",
    "worker",
]
