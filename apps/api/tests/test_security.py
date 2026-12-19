"""Юнит-тесты `app/core/security.py`: проверка данных Telegram и токены доступа."""

import base64
import json
import time
import traceback
import uuid
from typing import Any

import jwt
import pytest

from app.core.config import DEV_JWT_SECRET
from app.core.security import (
    InvalidInitDataError,
    InvalidTokenError,
    RejectionReason,
    TelegramUser,
    create_access_token,
    decode_access_token,
    verify_init_data,
)
from tests.helpers import TEST_BOT_TOKEN, TEST_JWT_SECRET
from tests.telegram import (
    ANOTHER_JWT_SECRET,
    FIXED_VECTOR_AUTH_DATE,
    FIXED_VECTOR_FIELDS,
    FIXED_VECTOR_HASH,
    FIXED_VECTOR_TELEGRAM_ID,
    OTHER_BOT_TOKEN,
    add_fields,
    claims_of,
    field_values,
    make_init_data,
    make_token,
    parse_init_data,
    remove_fields,
    replace_field,
    sign_init_data,
    sign_pairs,
    tamper_hash,
    tamper_signature,
)

MAX_AGE = 86400
NOW = FIXED_VECTOR_AUTH_DATE + 3600
# `query_id` в данных помощника — фрагмент `init_data`, которого не должно быть в отказе.
MARKER = "AAHdHcLAAAAADcjGZgWW9xT8"
VECTOR = sign_init_data(FIXED_VECTOR_FIELDS)

# Пользователь, который не является пригодным JSON-объектом с положительным целым `id`.
UNSUITABLE_USERS = [
    "",
    "not json",
    '{"id":279058397',
    "null",
    "[]",
    '"Иван"',
    "123",
    "{}",
    '{"first_name":"Иван"}',
    '{"id":"279058397","first_name":"Иван"}',
    '{"id":true,"first_name":"Иван"}',
    '{"id":0,"first_name":"Иван"}',
    '{"id":-5,"first_name":"Иван"}',
    '{"id":1.5,"first_name":"Иван"}',
    '{"id":9223372036854775808,"first_name":"Иван"}',
]

# `auth_date`, который не является положительным целым числом: `int()` принял бы
# многие из них (пробелы, знак, `_`, не-ASCII цифры) — проверка строже.
NON_INTEGER_AUTH_DATES = [
    "not-a-number",
    "1700000000.0",
    " 1700000000",
    "1700000000 ",
    "+1700000000",
    "1_700_000_000",
    "١٧٠٠٠٠٠٠٠٠٠",
    "1e9",
    "",
    "0",
    "000",
    "-1",
    "Infinity",
]
# `auth_date` длиннее 13 цифр — не Unix-время. Цепочка из 4301 цифры превышает предел
# преобразования строки в целое в Python (4300 цифр): без границы длины она давала 500.
OVERLONG_AUTH_DATES = ["1" * 14, "9" * 4301, "9" * 5000]


def verify(init_data: str, **overrides: Any) -> TelegramUser:
    arguments: dict[str, Any] = {
        "bot_token": TEST_BOT_TOKEN,
        "max_age_seconds": MAX_AGE,
        "now": NOW,
    }
    arguments.update(overrides)
    return verify_init_data(init_data, **arguments)


def rejection(init_data: str, *fragments: str, **overrides: Any) -> InvalidInitDataError:
    """Вызывает проверку и возвращает отказ.

    Любое другое исключение проваливает тест; заодно проверяется, что данные не утекли
    в сообщение и трейсбек (фрагменты — `MARKER` и то, что передано явно).
    """
    with pytest.raises(InvalidInitDataError) as error:
        verify(init_data, **overrides)
    assert_leak_free(error.value, MARKER, *fragments)
    return error.value


def assert_leak_free(error: InvalidInitDataError, *fragments: str) -> None:
    """Сообщение отказа — только код причины; связанная ошибка не показывается в трейсбеке."""
    assert str(error) == error.code
    assert error.__cause__ is None
    assert error.__context__ is None or error.__suppress_context__
    rendered = "".join(traceback.format_exception(error))
    assert "InvalidInitDataError" in rendered
    # Короткие фрагменты (например, `"0"`) встречаются в номерах строк трейсбека.
    for fragment in (fragment for fragment in fragments if len(fragment) >= 8):
        assert fragment not in rendered, fragment


def signed_vector(**changes: str) -> str:
    """Фиксированный вектор с заменёнными (или добавленными) полями и верной подписью."""
    return sign_init_data({**FIXED_VECTOR_FIELDS, **changes})


def signed_vector_without(*names: str) -> str:
    """Фиксированный вектор без перечисленных полей — подписанный уже без них."""
    return sign_init_data(
        {key: value for key, value in FIXED_VECTOR_FIELDS.items() if key not in names}
    )


def signed_vector_with_duplicates(*pairs: tuple[str, str]) -> str:
    """Фиксированный вектор с продублированными полями, подписанный вместе с дубликатами."""
    return sign_pairs([*FIXED_VECTOR_FIELDS.items(), *pairs])


# --- Помощник ---


def test_helper_signs_fixed_vector_from_design() -> None:
    """Помощник подписывает по алгоритму документации: для фиксированного вектора из
    design.md (решение 3) получается заданный `hash`."""
    assert field_values(VECTOR, "hash") == [FIXED_VECTOR_HASH]
    # Остальные поля помощник возвращает без изменений — как их разберёт сервер.
    assert dict(parse_init_data(remove_fields(VECTOR, "hash"))) == FIXED_VECTOR_FIELDS


# --- Действительные данные ---


def test_fixed_vector_is_accepted() -> None:
    user = verify(VECTOR)

    assert user == TelegramUser(id=FIXED_VECTOR_TELEGRAM_ID, first_name="Vladislav", last_name=None)
    assert user.display_name == "Vladislav"


def test_realistic_data_with_extra_fields_and_cyrillic_name_is_accepted() -> None:
    """Поля подписи Ed25519, чата и старта участвуют в проверке как обычные поля; кириллица,
    пробелы и `+` доходят до строки проверки декодированными."""
    init_data = make_init_data(
        telegram_id=42,
        first_name="Иван+Иван ",
        last_name=" Петров",
        auth_date=FIXED_VECTOR_AUTH_DATE,
        extra_fields={
            "chat_instance": "8428209589184549435",
            "chat_type": "sender",
            "start_param": "debug",
            # Подпись Ed25519 для сторонних серверов: здесь — обычное подписанное поле.
            "signature": (
                "zL-ucjNyREiHDE8aihFwpfR9aggP2xiAo3NSpfe-p7IbCisNlDKlo7Kb6G4D0Ao2mBrSgEk4maLSdv6MLIlADQ"
            ),
        },
    )

    user = verify(init_data)

    assert user == TelegramUser(id=42, first_name="Иван+Иван ", last_name=" Петров")
    assert user.display_name == "Иван+Иван Петров"


def test_hash_is_compared_case_insensitively() -> None:
    """Регистр `hash` не влияет на проверку: самого `hash` в строке проверки нет."""
    (signature,) = field_values(VECTOR, "hash")

    user = verify(replace_field(VECTOR, "hash", signature.upper()))

    assert user.id == FIXED_VECTOR_TELEGRAM_ID


@pytest.mark.parametrize("telegram_id", [1, 2**32, 2**52 - 1])
def test_telegram_id_up_to_52_bits_is_preserved(telegram_id: int) -> None:
    """`id` пользователя Telegram — до 52 значащих бит: больше 32 бит, сохраняется точно."""
    user = verify(make_init_data(telegram_id=telegram_id, auth_date=FIXED_VECTOR_AUTH_DATE))

    assert user.id == telegram_id


# --- Причины отказа: настройка и разбора строки ---


def test_unconfigured_bot_token_rejects_even_valid_data() -> None:
    """Fail closed: без токена бота подпись проверить нельзя — верные данные тоже отклоняются."""
    error = rejection(VECTOR, bot_token=None)

    assert error.code == RejectionReason.NOT_CONFIGURED


@pytest.mark.parametrize(
    "init_data",
    [f"no-equals-sign-{MARKER}", f"query_id={MARKER}&", f"query_id={MARKER}&&auth_date=1"],
    ids=["no-equals-sign", "trailing-separator", "empty-pair"],
)
def test_malformed_query_string_is_rejected(init_data: str) -> None:
    """Пара без `=`, пустая пара — строка не является корректной строкой запроса."""
    error = rejection(init_data, init_data)

    assert error.code == RejectionReason.MALFORMED


def test_parse_error_stays_out_of_the_traceback() -> None:
    """Ошибка разбора содержит фрагмент `init_data`. Она подавлена (`from None`), а не стёрта:
    в трейсбек попадает только код причины."""
    init_data = f"query_id-no-equals-sign-{MARKER}"
    error = rejection(init_data, init_data)

    assert error.code == RejectionReason.MALFORMED
    assert isinstance(error.__context__, ValueError)
    assert init_data in str(error.__context__)
    assert error.__suppress_context__


def test_raw_lone_surrogate_is_rejected_as_malformed() -> None:
    """Суррогат, который не кодируется в UTF-8, не должен давать `UnicodeEncodeError`."""
    error = rejection(f"query_id=\ud800&hash={FIXED_VECTOR_HASH}")

    assert error.code == RejectionReason.MALFORMED


# --- Причины отказа: подпись ---


@pytest.mark.parametrize("init_data", ["", f"query_id={MARKER}&auth_date=1700000000"])
def test_missing_hash_is_rejected(init_data: str) -> None:
    """Сценарий «hash отсутствует»."""
    error = rejection(init_data, *([init_data] if init_data else []))

    assert error.code == RejectionReason.MISSING_HASH


def test_tampered_hash_is_rejected() -> None:
    """Сценарий «Подделанный hash»: изменён один символ `hash`."""
    (original,) = field_values(VECTOR, "hash")
    tampered = tamper_hash(VECTOR)
    assert field_values(tampered, "hash") != [original]

    error = rejection(tampered, original)

    assert error.code == RejectionReason.INVALID_SIGNATURE


@pytest.mark.parametrize("field", ["auth_date", "user", "query_id"])
def test_changed_field_with_original_hash_is_rejected(field: str) -> None:
    """Сценарий «Изменено поле при прежнем hash»."""
    changed = replace_field(VECTOR, field, "1")

    assert field_values(changed, "hash") == [FIXED_VECTOR_HASH]
    assert rejection(changed).code == RejectionReason.INVALID_SIGNATURE


@pytest.mark.parametrize("pair", [("start_param", "extra"), ("user", "{}")], ids=["new", "known"])
def test_added_field_invalidates_signature(pair: tuple[str, str]) -> None:
    assert rejection(add_fields(VECTOR, pair)).code == RejectionReason.INVALID_SIGNATURE


def test_removed_field_invalidates_signature() -> None:
    assert rejection(remove_fields(VECTOR, "query_id")).code == RejectionReason.INVALID_SIGNATURE


def test_data_signed_by_another_bot_is_rejected() -> None:
    """Сценарий «Данные подписаны токеном другого бота»."""
    init_data = make_init_data(
        telegram_id=7, auth_date=FIXED_VECTOR_AUTH_DATE, bot_token=OTHER_BOT_TOKEN
    )

    assert rejection(init_data).code == RejectionReason.INVALID_SIGNATURE


@pytest.mark.parametrize("copy", ["same", "uppercase"])
def test_duplicated_hash_is_rejected(copy: str) -> None:
    """`hash` не входит в строку проверки, поэтому подпись остаётся верной, — повтор поля
    ловится отдельно: `hash` должен встречаться ровно один раз."""
    (signature,) = field_values(VECTOR, "hash")
    duplicate = signature if copy == "same" else signature.upper()

    error = rejection(add_fields(VECTOR, ("hash", duplicate)))

    assert error.code == RejectionReason.INVALID_SIGNATURE


def test_signature_is_checked_before_other_fields() -> None:
    """Данные используются только после проверки подписи: у испорченного `hash` причина —
    всегда `invalid_signature`, даже если в данных нет ни `user`, ни `auth_date`."""
    without = remove_fields(VECTOR, "user", "auth_date")

    assert rejection(tamper_hash(without)).code == RejectionReason.INVALID_SIGNATURE


# --- Причины отказа: свежесть ---


def test_missing_auth_date_is_rejected() -> None:
    """Сценарий «auth_date отсутствует»: подпись верна, поля нет."""
    error = rejection(signed_vector_without("auth_date"))

    assert error.code == RejectionReason.MISSING_AUTH_DATE


def test_auth_date_is_checked_before_user() -> None:
    without_user = sign_init_data({"query_id": MARKER, "auth_date": str(FIXED_VECTOR_AUTH_DATE)})

    error = rejection(without_user, now=FIXED_VECTOR_AUTH_DATE + MAX_AGE + 1)

    assert error.code == RejectionReason.EXPIRED


@pytest.mark.parametrize("value", NON_INTEGER_AUTH_DATES, ids=NON_INTEGER_AUTH_DATES)
def test_non_integer_auth_date_is_rejected(value: str) -> None:
    error = rejection(signed_vector(auth_date=value), value)

    assert error.code == RejectionReason.INVALID_AUTH_DATE


@pytest.mark.parametrize(
    "value", OVERLONG_AUTH_DATES, ids=["14-digits", "4301-digits", "5000-digits"]
)
def test_overlong_auth_date_is_rejected_as_invalid(value: str) -> None:
    """Сценарий «auth_date непригоден» (длина): больше 13 цифр — отказ с кодом причины,
    а не внутренняя ошибка преобразования."""
    error = rejection(signed_vector(auth_date=value))

    assert error.code == RejectionReason.INVALID_AUTH_DATE


@pytest.mark.parametrize(
    "value", ["1700000000", "9999999999999"], ids=["current-time", "13-digits"]
)
def test_auth_date_up_to_13_digits_is_parsed(value: str) -> None:
    """13 цифр (10^13 секунд — XXIII век) — верхняя граница: такое значение разбирается
    и, будучи датой в будущем, принимается как расхождение часов."""
    assert verify(signed_vector(auth_date=value)).id == FIXED_VECTOR_TELEGRAM_ID


def test_duplicated_auth_date_is_rejected() -> None:
    """Сценарий «auth_date … поле повторяется»: подпись верна, значений два."""
    error = rejection(signed_vector_with_duplicates(("auth_date", "1700000000")))

    assert error.code == RejectionReason.INVALID_AUTH_DATE


def test_data_exactly_at_age_limit_is_accepted() -> None:
    limit = FIXED_VECTOR_AUTH_DATE + MAX_AGE

    assert verify(VECTOR, now=limit).id == FIXED_VECTOR_TELEGRAM_ID


def test_data_one_second_past_age_limit_is_rejected() -> None:
    """Сценарий «Данные устарели»."""
    error = rejection(VECTOR, now=FIXED_VECTOR_AUTH_DATE + MAX_AGE + 1)

    assert error.code == RejectionReason.EXPIRED


def test_age_limit_is_configurable() -> None:
    """Сценарий «Предел настраивается»: с пределом 300 секунд данные старше 300 секунд
    отклоняются, хотя с пределом по умолчанию они были бы приняты."""
    assert verify(VECTOR, max_age_seconds=300, now=FIXED_VECTOR_AUTH_DATE + 300).id == (
        FIXED_VECTOR_TELEGRAM_ID
    )
    error = rejection(VECTOR, max_age_seconds=300, now=FIXED_VECTOR_AUTH_DATE + 301)
    assert error.code == RejectionReason.EXPIRED
    assert verify(VECTOR, now=FIXED_VECTOR_AUTH_DATE + 301).id == FIXED_VECTOR_TELEGRAM_ID


def test_future_auth_date_is_accepted() -> None:
    """Дату в будущем подписал Telegram — значит, это расхождение часов, а не подделка."""
    assert verify(VECTOR, now=FIXED_VECTOR_AUTH_DATE - 3600).id == FIXED_VECTOR_TELEGRAM_ID


def test_now_defaults_to_the_current_time() -> None:
    current = int(time.time())

    assert verify(make_init_data(telegram_id=5, auth_date=current), now=None).id == 5
    assert (
        rejection(make_init_data(telegram_id=5, auth_date=current - MAX_AGE - 5), now=None).code
        == RejectionReason.EXPIRED
    )


# --- Причины отказа: пользователь ---


def test_missing_user_is_rejected() -> None:
    """Сценарий «user отсутствует»: подпись верна, поля нет."""
    error = rejection(signed_vector_without("user"))

    assert error.code == RejectionReason.MISSING_USER


@pytest.mark.parametrize("user", UNSUITABLE_USERS, ids=UNSUITABLE_USERS)
def test_unsuitable_user_is_rejected(user: str) -> None:
    """Сценарии «user не является JSON-объектом» и «id пользователя непригоден»."""
    error = rejection(signed_vector(user=user))

    assert error.code == RejectionReason.INVALID_USER


def test_deeply_nested_user_is_rejected_without_crashing() -> None:
    """Глубина вложенности, на которой `json` сдаётся (`RecursionError`), — тоже непригодный
    пользователь, а не 500. Через маршрут такая глубина недостижима (лимит `init_data`)."""
    user = '{"id":1,"first_name":"Иван","x":' + "[" * 20_000 + "]" * 20_000 + "}"

    error = rejection(signed_vector(user=user))

    assert error.code == RejectionReason.INVALID_USER


def test_duplicated_user_is_rejected() -> None:
    """Сценарий «поле `user` повторяется»: подпись верна, значений два."""
    error = rejection(signed_vector_with_duplicates(("user", FIXED_VECTOR_FIELDS["user"])))

    assert error.code == RejectionReason.INVALID_USER


@pytest.mark.parametrize(
    ("user", "expected"),
    [
        ('{"id":1,"first_name":"Иван","last_name":"Петров"}', "Иван Петров"),
        ('{"id":1,"first_name":"Иван"}', "Иван"),
        ('{"id":1,"first_name":"Иван","last_name":""}', "Иван"),
        ('{"id":1,"first_name":"","last_name":"Петров"}', "Петров"),
        ('{"id":1,"first_name":"   ","last_name":"Петров"}', "Петров"),
        ('{"id":1,"first_name":" Иван ","last_name":" Петров "}', "Иван Петров"),
        ('{"id":1,"first_name":"","last_name":""}', "Пользователь 1"),
        ('{"id":1,"first_name":"   "}', "Пользователь 1"),
        ('{"id":1}', "Пользователь 1"),
        ('{"id":42,"first_name":"\\t"}', "Пользователь 42"),
        ('{"id":1,"first_name":42,"last_name":null}', "Пользователь 1"),
        ('{"id":1,"first_name":"Иван","last_name":123}', "Иван"),
        ('{"id":1,"first_name":["Иван"],"last_name":{"a":1}}', "Пользователь 1"),
        ('{"id":1,"first_name":"\\ud800","last_name":"Петров"}', "Петров"),
    ],
)
def test_display_name(user: str, expected: str) -> None:
    """Имя — `first_name` и `last_name` без краевых пробелов через пробел; пустые и
    нестроковые части отбрасываются; пустое имя — «Пользователь <id>»."""
    result = verify(signed_vector(user=user))

    assert result.display_name == expected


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
