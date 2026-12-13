import pytest

from domain.roads import best_rank, highway_refs, main_highways


@pytest.mark.parametrize(
    ("name", "refs"),
    [
        ("Ronald Reagan Memorial Tollway, I 88, IL 110", ["I 88", "IL 110"]),
        ("I 80 Expr", ["I 80"]),  # express lanes are the same highway
        ("Suncoast Parkway, SR 589 Toll", ["SR 589"]),
        ("I-35E", ["I 35E"]),
        ("I 25 Business", []),  # a different road from I 25
        ("US 99 Hist", []),
        ("County Road 2, CR 2", []),
        ("", []),
    ],
)
def test_highway_refs(name: str, refs: list[str]) -> None:
    assert highway_refs(name) == refs


def test_rank_orders_road_classes() -> None:
    assert best_rank("I 5") > best_rank("US 12") > best_rank("SR 7") > best_rank("Main St") == 0


def test_main_highways_put_the_interstate_before_a_shared_state_route() -> None:
    samples = ["I 80"] * 6 + ["I 88, IL 110"] * 3 + ["", "Main St"]
    assert main_highways(samples) == ["I 80", "I 88", "IL 110"]


def test_main_highways_leave_out_roads_barely_touched() -> None:
    assert main_highways(["I 45"] * 19 + ["I 45, US 190"]) == ["I 45"]
