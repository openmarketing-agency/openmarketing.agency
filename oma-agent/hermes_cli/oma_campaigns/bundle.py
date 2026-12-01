"""Locate the shared OMA skill bundle and seed packages during setup."""

import os
import shutil
import stat
import tempfile
from contextlib import suppress
from pathlib import Path

from agent.skill_selection import OMA_ANALYST_SKILLS, OMA_DEFAULT_STARTER_SKILLS, OMA_MAINTENANCE_ONLY_SKILLS
from hermes_cli._startup_fast import project_root_str
from hermes_constants import get_default_hermes_root, get_hermes_home
from tools.skill_usage import read_skill_name, skill_file_lock

HUMANIZER_SKILL = "humanizer"
CINETIC_SKILL = "cinetic"
OPENSCREEN_SKILLS = ("openscreen-demo", "openscreen-capture")
_HUMANIZER_PACKAGE = Path("writing") / HUMANIZER_SKILL
# Packages added to existing bundles on upgrade, by path under skills/.
SHARED_PACKAGES = (
    _HUMANIZER_PACKAGE, Path("video") / CINETIC_SKILL,
    *(Path("video") / name for name in OPENSCREEN_SKILLS),
)


def shared_skill_dir() -> Path | None:
    """Read-only discovery root shared by profiles of the same Hermes home."""
    root = get_default_hermes_root(home=get_hermes_home()).resolve()
    bundle = root / "oma-bundle"
    skills = bundle / "skills"
    if not bundle.is_symlink() and not skills.is_symlink() and skills.is_dir():
        return skills
    return None


def bundle_dir(home: Path) -> Path:
    path = home / "oma-bundle"
    if path.is_symlink():
        raise ValueError(f"Symlinked OMA bundle is not supported: {path}")
    return path


def _copy_skill_state(source: Path, target: Path) -> None:
    """Copy immutable templates into private state, keeping only file executability."""
    shutil.copytree(source, target, symlinks=True)
    for directory, _, files in os.walk(target):
        path = Path(directory)
        path.chmod(0o700)
        for name in files:
            item = path / name
            mode = item.lstat().st_mode
            if stat.S_ISREG(mode):
                item.chmod(0o700 if mode & 0o111 else 0o600)


def _seed_package(source: Path, package: Path) -> None:
    if package.exists() or package.is_symlink():
        return
    package.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".role-skill-", dir=package.parent) as staging:
        staged = Path(staging) / package.name
        _copy_skill_state(source, staged)
        if not package.exists() and not package.is_symlink():
            staged.rename(package)


def _seed_shared_package(source: Path, bundle: Path, relative: Path) -> None:
    """Add one shared package unless any skill with its name already exists."""
    package = source / "skills" / relative
    name = relative.name
    if not (package / "SKILL.md").is_file():
        return
    skills = bundle / "skills"
    destination = skills / relative
    if skills.is_symlink() or destination.parent.is_symlink():
        return  # Keep operator-managed directories outside this additive seed.
    if destination.exists() or destination.is_symlink():
        return
    # Preserve legacy and operator-supplied copies; duplicate IDs break resolution.
    for skill in skills.rglob("SKILL.md"):
        if skill.is_symlink() or any(part.startswith(".") for part in skill.relative_to(skills).parts):
            continue
        if read_skill_name(skill, "") == name:
            return
    _seed_package(package, destination)


def _seed_shared_packages(source: Path, bundle: Path) -> None:
    for relative in SHARED_PACKAGES:
        _seed_shared_package(source, bundle, relative)


def seed_humanizer(home: Path) -> None:
    """Make the package available when provisioning against an older shared bundle."""
    _seed_shared_package(Path(project_root_str()) / "oma-bundle", bundle_dir(home), _HUMANIZER_PACKAGE)


def seed_bundle(source: Path, home: Path) -> None:
    """Publish shared skill packages without replacing operator-owned data."""
    destination = bundle_dir(home)
    if destination.exists():
        _seed_shared_packages(source, destination)
        seed_analytics_skills(source, home)
        seed_seo_skills(source, home)
        return
    # Stage on the home filesystem so a failed copy never leaves a partial bundle.
    with tempfile.TemporaryDirectory(prefix=".oma-bundle-", dir=home) as staging:
        staged = Path(staging) / destination.name
        _copy_skill_state(source / "skills", staged / "skills")
        for filename in ("LICENSE", "README.md"):
            if (source / filename).is_file():
                shutil.copy2(source / filename, staged / filename)
        if not bundle_dir(home).exists():
            staged.rename(destination)
        else:
            _seed_shared_packages(source, destination)
            seed_analytics_skills(source, home)
            seed_seo_skills(source, home)


def seed_analytics_skills(source: Path, home: Path) -> None:
    """Add the managed Analyst packages without replacing existing skill copies."""
    skills = bundle_dir(home) / "skills"
    destination = skills / "analytics"
    if skills.is_symlink() or destination.is_symlink():
        raise ValueError("Refusing a symlinked OMA analytics skill destination")
    for name in sorted(OMA_ANALYST_SKILLS):
        package = source / "skills" / "analytics" / name
        if (package / "SKILL.md").is_file():
            _seed_package(package, destination / name)


def seed_seo_skills(source: Path, home: Path) -> None:
    """Add shipped SEO packages without replacing existing packages or duplicate IDs."""
    collection = source / "skills" / "seo"
    if not collection.is_dir():
        return
    bundle = bundle_dir(home)
    skills = bundle / "skills"
    destination = skills / "seo"
    if skills.is_symlink() or destination.is_symlink():
        raise ValueError("Refusing a symlinked OMA SEO skill destination")
    lock = bundle / ".seo-seed.lock"
    if lock.is_symlink():
        raise ValueError("Refusing a symlinked OMA SEO skill lock")
    with skill_file_lock(lock):
        names = {
            read_skill_name(path, "") for path in skills.rglob("SKILL.md")
            if path.is_file() and not path.is_symlink()
            and not any(part.startswith(".") for part in path.relative_to(skills).parts)
        }
        for path in sorted(collection.glob("*/SKILL.md")):
            name = read_skill_name(path, "")
            if name and name not in names:
                _seed_package(path.parent, destination / path.parent.name)
                names.add(name)
        license_file = collection / "LICENSE"
        target = destination / license_file.name
        if destination.is_dir() and license_file.is_file() and not target.exists() and not target.is_symlink():
            # Publish the collection license without overwriting an operator's copy.
            with tempfile.TemporaryDirectory(prefix=".seo-license-", dir=destination) as staging:
                staged = Path(staging) / license_file.name
                shutil.copyfile(license_file, staged)
                with suppress(FileExistsError):
                    os.link(staged, target)


def seed_role_skills(install_dir: Path, home: Path) -> None:
    """Publish missing role-only packages from their canonical shipped sources."""
    roots = {
        install_dir / "skills" / "oma": OMA_DEFAULT_STARTER_SKILLS,
        install_dir / "hermes_cli" / "data" / "profiles" / "maintenance" / "skills": OMA_MAINTENANCE_ONLY_SKILLS,
    }
    destination = bundle_dir(home) / "skills" / "oma"
    if destination.is_symlink() or destination.parent.is_symlink():
        raise ValueError("Refusing a symlinked OMA skill destination")
    destination.mkdir(parents=True, exist_ok=True)
    for root, names in roots.items():
        for name in sorted(names):
            _seed_package(root / name, destination / name)
