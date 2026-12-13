# The app's own files: every .py file under its root, except virtual
# environments, tests and hidden folders (ADR-0033 §12). Paths the CLI sees
# are relative to the root, with "/".
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

SKIPPED = frozenset({"__pycache__", "node_modules", "site-packages", "tests", "test"})


@dataclass
class Root:
    """The app root, and what it knows about the folders under it."""

    path: Path
    _venvs: dict[Path, bool] = field(default_factory=dict)

    def files(self) -> list[Path]:
        """Every .py file of the app's own, in path order."""
        found: list[Path] = []
        self._walk(self.path, found)
        return sorted(found, key=self.relative)

    def _walk(self, folder: Path, found: list[Path]) -> None:
        for entry in sorted(folder.iterdir()):
            if entry.is_dir():
                if not self._skipped(entry):
                    self._walk(entry, found)
            elif entry.suffix == ".py" and not _test_file(entry.name):
                found.append(entry)

    def _skipped(self, folder: Path) -> bool:
        name = folder.name
        return name.startswith(".") or name in SKIPPED or self._is_venv(folder)

    def _is_venv(self, folder: Path) -> bool:
        if folder not in self._venvs:
            self._venvs[folder] = (folder / "pyvenv.cfg").exists()
        return self._venvs[folder]

    def owns(self, file: str | None) -> bool:
        """Whether a module's file is the app's own: under the root, and not skipped."""
        if file is None or not Path(file).is_absolute():
            return False
        path = Path(file).resolve()
        try:
            parts = path.relative_to(self.path).parts
        except ValueError:
            return False
        folder = self.path
        for part in parts[:-1]:
            folder /= part
            if self._skipped(folder):
                return False
        return True

    def relative(self, file: Path | str) -> str:
        """The file's path from the root, with "/"."""
        path = Path(file).resolve()
        try:
            return path.relative_to(self.path).as_posix()
        except ValueError:
            return path.as_posix()

    def source_folder(self, module: str) -> Path | None:
        """src/, when the module's top package is there, as the src layout puts it."""
        top = module.split(".", 1)[0]
        src = self.path / "src"
        if (src / top).is_dir() or (src / f"{top}.py").is_file():
            return src
        return None

    def module_of(self, file: Path) -> str:
        """The name a file imports by, from the root or from src/."""
        relative = Path(self.relative(file))
        if relative.parts[:1] == ("src",):
            relative = Path(*relative.parts[1:])
        parts = list(relative.with_suffix("").parts)
        if parts[-1] == "__init__":
            parts.pop()
        return ".".join(parts)


def _test_file(name: str) -> bool:
    return name == "conftest.py" or name.startswith("test_") or name.endswith("_test.py")
