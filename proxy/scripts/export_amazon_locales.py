"""Export the Amazon locale table (the single source of truth) as JSON for the web app's drift test.

Usage: python scripts/export_amazon_locales.py <output path>
The committed copy lives at web/src/amazon/fixtures/amazon_locales.json; tests/amazon/test_locales_export.py
fails if it drifts from AMAZON_LOCALES, and the web test fails if the TypeScript table drifts from the JSON.
"""

import json
import sys
from pathlib import Path

from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES


def export() -> dict[str, dict[str, str]]:
    return {
        locale: {"countryCode": e.country_code, "domain": e.domain, "marketplaceId": e.marketplace_id}
        for locale, e in AMAZON_LOCALES.items()
    }


def render() -> str:
    return json.dumps(export(), indent=2) + "\n"


if __name__ == "__main__":
    Path(sys.argv[1]).write_text(render(), encoding="utf-8")
