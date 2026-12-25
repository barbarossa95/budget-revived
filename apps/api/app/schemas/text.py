"""Общее правило текста: какие символы в текстовых полях запрещены и какой текст считается
непустым.

Одно определение для имён счетов и описаний операций: «управляющий символ» и «видимый
символ» должны означать одно и то же во всех правилах — иначе две проверки расходились бы
при правке одной."""

import unicodedata


def has_control_character(text: str) -> bool:
    """Есть ли в тексте управляющий символ — категория Unicode `Cc`: U+0000–U+001F и
    U+007F–U+009F (табуляция, перевод строки, NUL и другие)."""
    return any(unicodedata.category(character) == "Cc" for character in text)


def has_visible_character(text: str) -> bool:
    """Есть ли в тексте видимый символ: печатный и не пробельный — буква, цифра, знак,
    эмодзи."""
    return any(character.isprintable() and not character.isspace() for character in text)
