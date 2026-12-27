"""Тесты общих помощников токена (`app/core/tokens.py`): генерация и хеш общие для
приглашений к счёту и запросов на вход."""

import hashlib
import re

from app.core.tokens import TOKEN_HASH_LENGTH, TOKEN_PATTERN, generate_token, hash_token


def test_generated_token_matches_the_pattern_and_tokens_are_distinct() -> None:
    """Токен — 43 символа алфавита `A–Z a–z 0–9 - _`; 25 значений попарно различны."""
    tokens = [generate_token() for _ in range(25)]

    assert all(re.fullmatch(TOKEN_PATTERN, token) for token in tokens)
    assert len(set(tokens)) == len(tokens) == 25


def test_hash_is_stable_sha256_hex_digest() -> None:
    """Хеш — 64 младших шестнадцатеричные цифры, равен SHA-256 от токена, стабилен для одного
    значения и не равен самому токену."""
    token = generate_token()
    digest = hash_token(token)

    assert re.fullmatch(r"[0-9a-f]{64}", digest)
    assert len(digest) == TOKEN_HASH_LENGTH == 64
    assert digest == hashlib.sha256(token.encode("utf-8")).hexdigest()
    assert hash_token(token) == digest
    assert digest != token
