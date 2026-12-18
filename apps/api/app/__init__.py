"""API «Budgen Revived» — семейный учёт расходов."""

from importlib.metadata import PackageNotFoundError, version

try:
    # Версия задаётся в pyproject.toml и читается из метаданных установленного пакета.
    __version__ = version("budgen-api")
except PackageNotFoundError:  # пакет не установлен — запуск вне uv
    __version__ = "0.0.0"

__all__ = ["__version__"]
