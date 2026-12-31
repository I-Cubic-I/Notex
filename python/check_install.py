"""Check the active Python environment before installing notex-sdk."""

import sys
from importlib import metadata, util
from pathlib import Path


def check():
    # The script lives outside src/. Never import an unknown package to check it.
    try:
        other = metadata.distribution("notex")
    except metadata.PackageNotFoundError:
        pass
    else:
        raise SystemExit(
            f"Another distribution named notex is installed at {other.locate_file('')}. "
            "Install notex-sdk in a separate virtual environment."
        )

    spec = util.find_spec("notex")
    if spec is None:
        return
    location = spec.origin or list(spec.submodule_search_locations or ())
    try:
        sdk = metadata.distribution("notex-sdk")
    except metadata.PackageNotFoundError:
        sdk = None
    if sdk and spec.origin and any(
        str(entry) == "notex/__init__.py"
        and Path(sdk.locate_file(entry)).resolve() == Path(spec.origin).resolve()
        for entry in sdk.files or ()
    ):
        return  # Upgrade of a previous wheel installed by this SDK.

    raise SystemExit(
        f"Another package provides the notex import at {location}. "
        "Install notex-sdk in a separate virtual environment."
    )


if __name__ == "__main__":
    check()
    print(f"Python package name check passed for {sys.executable}")
