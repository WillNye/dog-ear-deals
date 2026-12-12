from dogear_proxy.contracts import BookQuery
from dogear_proxy.matching import is_matching_authors, matches, normalized_authors, normalized_title, searchable_title


def q(title: str, authors: str) -> BookQuery:
    return BookQuery(key="k1", title=title, authors=authors)


def test_matches_requires_title_and_author() -> None:
    query = q("Glass Rivers: A Novel", "Avery Quill, Kit Sorrel")
    assert matches(query, "Glass Rivers (Ember Cycle, #1)", "Avery Quill")
    assert matches(query, "Glass Rivers", ["Kit Sorrel"])
    assert matches(query, "Glass Rivers", "Avery Quil")  # within the 0.8 ratio
    assert not matches(query, "Iron Rivers", "Avery Quill")
    assert not matches(query, "glass rivers", "Avery Quill")  # titles compare case-sensitively, like the source
    assert not matches(query, "Glass Rivers", "Borin Tash")
    assert not matches(query, "Glass Rivers", "")


def test_searchable_title_empty() -> None:
    for title in ("(Untitled)", ": A Novel", "  ", ""):
        assert searchable_title(title) is None
    assert searchable_title("  Glass Rivers: A Novel") == "Glass Rivers"


def test_normalization() -> None:
    assert normalized_title(" Dune: Messiah (Book 2)") == "Dune"
    assert normalized_authors("Zed Marlow, Renée Ørsted") == ["reneeorsted", "zedmarlow"]
    assert normalized_authors(["J. R. R. Tallow"]) == ["jrrtallow"]
    assert is_matching_authors(["averyquill"], ["averyquil"])
    assert not is_matching_authors([], ["averyquill"])
