"""Юнит-тесты `app/core/security.py`: токены доступа."""

import base64
import json
import time
import traceback
import uuid
from typing import Any

import jwt
import pytest

from app.core.config import DEV_JWT_SECRET
from app.core.security import InvalidTokenError, create_access_token, decode_access_token
from tests.helpers import TEST_JWT_SECRET
from tests.telegram import (
    ANOTHER_JWT_SECRET,
    claims_of,
    make_token,
    tamper_signature,
)

# Фрагмент, которого не должно быть в причине отказа.
MARKER = "AAHdHcLAAAAADcjGZgWW9xT8"


# --- Токены доступа ---

USER_ID = uuid.UUID("2f1c9d6e-3b7a-4e5f-9c8d-7b6a5f4e3d2c")
LIFETIME = 3600


def issue(**overrides: Any) -> str:
    """Токен для `USER_ID` тестовым ключом, срок 3600 секунд.

    `decode_access_token` сверяет срок с настоящим временем, поэтому токен выпускается
    «сейчас» — в момент вызова, а не при импорте модуля.
    """
    arguments: dict[str, Any] = {
        "secret": TEST_JWT_SECRET,
        "expires_seconds": LIFETIME,
        "now": int(time.time()),
    }
    arguments.update(overrides)
    return create_access_token(USER_ID, **arguments)


def rejected(token: str) -> InvalidTokenError:
    """Вызывает проверку токена и возвращает отказ.

    Любое другое исключение проваливает тест; заодно проверяется, что токен и его части
    не утекли в сообщение и трейсбек.
    """
    with pytest.raises(InvalidTokenError) as error:
        decode_access_token(token, secret=TEST_JWT_SECRET)
    failure = error.value
    assert failure.__cause__ is None
    assert failure.__context__ is None or failure.__suppress_context__
    rendered = "".join(traceback.format_exception(failure))
    assert str(USER_ID) not in rendered
    assert str(USER_ID) not in str(failure)
    for fragment in filter(None, token.split(".")):
        if len(fragment) >= 12:
            assert fragment not in rendered
            assert fragment not in str(failure)
    return failure


def rejected_tokens() -> dict[str, tuple[str, str]]:
    """Токены, которые проверка обязана отклонить: имя случая → (токен, ожидаемая причина)."""
    sub = str(USER_ID)
    now = int(time.time())
    valid = issue(now=now)
    header, payload, signature = valid.split(".")
    inside = json.loads(base64.urlsafe_b64decode(payload + "=="))
    inside["sub"] = str(uuid.UUID(int=1))  # другой пользователь при прежней подписи
    forged_payload = base64.urlsafe_b64encode(json.dumps(inside).encode()).decode().rstrip("=")

    def raw(*, algorithm: str = "HS256", key: str = TEST_JWT_SECRET, **claims: Any) -> str:
        """Токен с произвольными утверждениями — напрямую через PyJWT."""
        return jwt.encode(claims, key, algorithm=algorithm)

    alive: dict[str, Any] = {"iat": now, "exp": now + LIFETIME}
    return {
        "empty": ("", "DecodeError"),
        "not-a-jwt": (f"not-a-token-{MARKER}", "DecodeError"),
        "garbage-segments": ("?.?.?", "DecodeError"),
        "expired": (
            make_token(sub, issued_at=now - 2 * LIFETIME, lifetime=LIFETIME),
            "ExpiredSignatureError",
        ),
        "not-yet-valid": (
            make_token(sub, issued_at=now + 600, lifetime=120),
            "ImmatureSignatureError",
        ),
        "altered-signature": (
            tamper_signature(valid),
            "InvalidSignatureError",
        ),
        "signature-removed": (f"{header}.{payload}.", "InvalidSignatureError"),
        "another-user-same-signature": (
            f"{header}.{forged_payload}.{signature}",
            "InvalidSignatureError",
        ),
        "another-key": (
            make_token(sub, secret=ANOTHER_JWT_SECRET, issued_at=now, lifetime=LIFETIME),
            "InvalidSignatureError",
        ),
        "development-key": (
            make_token(sub, secret=DEV_JWT_SECRET, issued_at=now, lifetime=LIFETIME),
            "InvalidSignatureError",
        ),
        "alg-none": (raw(algorithm="none", key="", sub=sub, **alive), "InvalidAlgorithmError"),
        "alg-hs384": (raw(algorithm="HS384", sub=sub, **alive), "InvalidAlgorithmError"),
        "missing-exp": (raw(sub=sub, iat=now), "MissingRequiredClaimError"),
        "missing-iat": (raw(sub=sub, exp=now + LIFETIME), "MissingRequiredClaimError"),
        "missing-sub": (raw(**alive), "MissingRequiredClaimError"),
        "sub-not-a-string": (raw(sub=123456, **alive), "InvalidSubjectError"),
        "sub-not-a-uuid": (raw(sub="not-a-uuid", **alive), "invalid_subject"),
    }


def test_token_round_trip_returns_subject() -> None:
    token = issue()

    assert isinstance(token, str)
    assert decode_access_token(token, secret=TEST_JWT_SECRET) == USER_ID


def test_token_claims_and_algorithm() -> None:
    """Сценарий «Утверждения токена»: JWT HS256 с `sub`, `iat` и `exp = iat + срок`."""
    issued_at = int(time.time())
    token = issue(now=issued_at)

    assert jwt.get_unverified_header(token) == {"alg": "HS256", "typ": "JWT"}
    assert claims_of(token) == {"sub": str(USER_ID), "iat": issued_at, "exp": issued_at + LIFETIME}


@pytest.mark.parametrize("lifetime", [1, LIFETIME, 7 * 24 * 60 * 60])
def test_token_lifetime_follows_setting(lifetime: int) -> None:
    """Сценарий «Срок действия настраивается»: `exp − iat` равен сроку."""
    claims = claims_of(issue(expires_seconds=lifetime))

    assert claims["exp"] - claims["iat"] == lifetime


def test_token_is_issued_now_by_default() -> None:
    before = int(time.time())
    token = create_access_token(USER_ID, secret=TEST_JWT_SECRET, expires_seconds=60)
    after = int(time.time())

    assert before <= claims_of(token)["iat"] <= after
    assert claims_of(token)["exp"] == claims_of(token)["iat"] + 60


def test_the_same_claims_with_the_right_key_are_accepted() -> None:
    """Токен «чужого ключа» построен из тех же утверждений, что и действительный, —
    отказ вызывает именно ключ."""
    same_claims = make_token(str(USER_ID), issued_at=int(time.time()), lifetime=LIFETIME)

    assert decode_access_token(same_claims, secret=TEST_JWT_SECRET) == USER_ID


# Набор собирается один раз — при импорте модуля (в момент параметризации): двумя
# вызовами — для значений и для имён — одни и те же токены создавались бы дважды.
REJECTED_TOKENS: list[tuple[str, str, str]] = [
    (name, token, reason) for name, (token, reason) in rejected_tokens().items()
]


@pytest.mark.parametrize(
    ("name", "token", "reason"),
    REJECTED_TOKENS,
    ids=[name for name, _, _ in REJECTED_TOKENS],
)
def test_token_is_rejected(name: str, token: str, reason: str) -> None:
    """Сценарии «Изменённый токен», «Чужой ключ», «Просроченный токен» и остальные
    непригодные токены: `InvalidTokenError`, в причине — только класс ошибки."""
    error = rejected(token)

    assert error.reason == reason, name
    # Причина — идентификатор, а не фрагмент токена.
    assert error.reason.replace("_", "").isalnum()
    assert str(error) == error.reason


def test_empty_secret_is_a_configuration_error_not_a_token_error() -> None:
    """Пустой ключ невозможен после проверки запуска; он не маскируется под 401."""
    with pytest.raises(jwt.InvalidKeyError):
        decode_access_token(issue(), secret="")

    assert not issubclass(jwt.InvalidKeyError, jwt.InvalidTokenError)
