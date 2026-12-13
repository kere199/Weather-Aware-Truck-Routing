import pytest

from domain.models import LatLon
from domain.timezones import timezone_at


@pytest.mark.parametrize(
    ("point", "zone"),
    [
        (LatLon(32.78, -96.80), "America/Chicago"),  # Dallas
        (LatLon(39.74, -104.99), "America/Denver"),
        (LatLon(33.45, -112.07), "America/Phoenix"),  # no daylight saving time
        (LatLon(47.56, -52.71), "America/St_Johns"),  # half-hour offset
    ],
)
def test_timezone_at_known_cities(point: LatLon, zone: str) -> None:
    assert timezone_at(point) == zone


def test_timezone_at_sea_is_still_a_valid_zone() -> None:
    assert timezone_at(LatLon(25.0, -90.0)).startswith("Etc/")
