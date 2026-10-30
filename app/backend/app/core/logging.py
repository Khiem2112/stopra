"""Structured JSON logging setup backed by structlog and request contextvars."""

from __future__ import annotations

import logging
import sys

import structlog

_CONFIGURED = False


def _resolve_log_level(level_name: str) -> int:
    normalized = level_name.strip().upper()
    return getattr(logging, normalized, logging.INFO)


def configure_logging(log_level: str = "INFO", *, force: bool = False) -> None:
    """Configure structlog and stdlib logging to emit structured JSON lines."""
    global _CONFIGURED
    if _CONFIGURED and not force:
        return

    level = _resolve_log_level(log_level)
    shared_processors: list[structlog.types.Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.StackInfoRenderer(),
        structlog.processors.format_exc_info,
    ]

    structlog.configure(
        processors=[
            *shared_processors,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    formatter = structlog.stdlib.ProcessorFormatter(
        foreign_pre_chain=shared_processors,
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            structlog.processors.JSONRenderer(),
        ],
    )

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(formatter)

    root_logger = logging.getLogger()
    root_logger.handlers.clear()
    root_logger.addHandler(handler)
    root_logger.setLevel(level)

    for noisy_logger_name in ("uvicorn.access", "httpx", "httpcore"):
        logging.getLogger(noisy_logger_name).setLevel(max(level, logging.WARNING))

    _CONFIGURED = True
