"""Generate the library-export golden vectors from the source app (web-contracts §5.3, file `library_export`).

Run ONLY in the source app's venv, from the repo root:
    /Users/will/workspace/tbr-deal-finder/.venv/bin/python -I tools/golden/library_export.py

Each case is one CSV file, given inline: `args` is `[{"kind": <LibraryExportKind>, "csv": <text>}]` and `expected` is
the `{title, authors}` list that `tracked_books._library_export_tbr_books` builds from that file, in result order.
Every name and title is made up. Imports nothing from the proxy.

Only files where the source succeeds are included (§5.3). Not covered, because the source raises on them (Plan 3
Decision 3 hand-tests these): leading blank lines before the header, a BOM directly before `Title`/`Authors`, a
short Goodreads row with no `Bookshelves` cell, and a row whose authors cell is missing.
"""

import csv
import io
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's directory off sys.path

from tbr_deal_finder import tracked_books  # noqa: E402
from vectorfile import write_vectors  # noqa: E402

KINDS = ("storygraph", "goodreads", "hardcover", "custom")
STORYGRAPH_HEADER = "Title,Authors,Contributors,ISBN/UID,Format,Read Status,Date Added,Last Date Read,Star Rating"
GOODREADS_HEADER = (
    "Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,"
    "Number of Pages,Date Read,Date Added,Bookshelves,Exclusive Shelf,My Review,Read Count"
)
HARDCOVER_HEADER = "Title,Author,ISBN,Status,Date Added,Rating"


def text(*lines: str, eol: str = "\n", end: str | None = None) -> str:
    """Join raw CSV lines (already quoted as they appear in the file). `end` defaults to one final `eol`."""
    return eol.join(lines) + (eol if end is None else end)


CASES: list[tuple[str, str, str]] = [
    # StoryGraph.
    (
        "storygraph-read-statuses",
        "storygraph",
        text(
            STORYGRAPH_HEADER,
            "The Salt Archive,Odile Marrow,,9780000000017,paperback,to-read,2025/01/04,,",
            "Brass Meridian,Tobias Venn,,9780000000024,hardcover,read,2025/01/05,2025/02/01,4.0",
            "Hollow Signal,Priya Castellane,,9780000000031,ebook,currently-reading,2025/01/06,,",
            "The Copper Gate,Ines Valtorre,,9780000000048,audio,did-not-finish,2025/01/07,,",
            "Night Ferries,Hamid Osterberg,,9780000000055,paperback,paused,2025/01/08,,",
            "Lantern Weather,Corwin Ashdale,,9780000000062,paperback,To-Read,2025/01/09,,",
            "Lantern Weather Two,Corwin Ashdale,,9780000000079,paperback, to-read,2025/01/10,,",
            "Paper Orchards,Mireille Faulk,,9780000000086,ebook,to-read,2025/01/11,,",
            "Quiet Engines,Basil Thorne,,9780000000093,ebook,,2025/01/12,,",
        ),
    ),
    (
        "storygraph-titles-and-authors",
        "storygraph",
        text(
            STORYGRAPH_HEADER,
            '"The Way of Lanterns (The Ember Cycle, #1)",Avery Quill,,9780000000109,ebook,to-read,2025/02/01,,',
            "Glass Rivers: A Novel,Borin Tash,,9780000000116,ebook,to-read,2025/02/02,,",
            '"Glass Rivers: Book Two (The Glass Cycle, #2)",Borin Tash,,9780000000123,ebook,to-read,2025/02/03,,',
            '"Moonwell, Again",Zed Marlow,,9780000000130,ebook,to-read,2025/02/04,,',
            '"Sixty Lighthouses","Ada Finch, Zed Marlow","Rhea Lune (Translator), Pell Ostrow (Narrator)",'
            "9780000000147,audio,to-read,2025/02/05,,",
            "Les Nuits d'Été,Renée Duval,,9780000000154,paperback,to-read,2025/02/06,,",
            "Søren's Ørchard,Åsa Lindqvär,,9780000000161,paperback,to-read,2025/02/07,,",
            "Łódź Nights,Zbigniew Wróblak,,9780000000178,paperback,to-read,2025/02/08,,",
            "海辺の図書館,山田 花子,,9780000000185,ebook,to-read,2025/02/09,,",
            "(Untitled),Mara Quell,,9780000000192,ebook,to-read,2025/02/10,,",
            "(…),Mara Quell,,9780000000208,ebook,to-read,2025/02/11,,",
            ": A Novel,Ivo Strand,,9780000000215,ebook,to-read,2025/02/12,,",
            "  Spaced Out Title  ,  Lior Bensal  ,,9780000000222,ebook,to-read,2025/02/13,,",
            "1984 Harbors,Marcus Vane Jr.,,9780000000239,ebook,to-read,2025/02/14,,",
        ),
    ),
    (
        "storygraph-crlf-quoted-multiline",
        "storygraph",
        text(
            STORYGRAPH_HEADER,
            '"The Long\r\nWay: A Novel",Nadia Ferrow,,9780000000246,ebook,to-read,2025/03/01,,',
            '"Thistle, Ash, and Rain",Oren Saltash,,9780000000253,ebook,to-read,2025/03/02,,',
            '"A ""Quoted"" Harbor",Cass Wendt,,9780000000260,ebook,to-read,2025/03/03,,',
            '"Two\nLines (Book 1)",Cass Wendt,,9780000000277,ebook,to-read,2025/03/04,,',
            "Brass Meridian,Tobias Venn,,9780000000284,hardcover,read,2025/03/05,2025/03/09,3.5",
            '"Ferns\r\n",Pell Ostrow,,9780000000291,ebook,to-read,2025/03/06,,',
            eol="\r\n",
        ),
    ),
    (
        "storygraph-dedupe",
        "storygraph",
        text(
            STORYGRAPH_HEADER,
            "Dune Harvest,Avery Quill,,9780000000307,ebook,read,2025/04/01,2025/04/02,5.0",
            "Dune Harvest,Avery Quill,,9780000000307,ebook,to-read,2025/04/03,,",
            "Dune Harvest: Messiah,Avery  Quill,,9780000000314,ebook,to-read,2025/04/04,,",
            '"Dune Harvest (Sands, #1)",avery quill,,9780000000321,audio,to-read,2025/04/05,,',
            '"Twin Keys","Bo Lark, Ann Lee",,9780000000338,ebook,to-read,2025/04/06,,',
            '"Twin Keys","Ann Lee, Bo Lark",,9780000000345,ebook,to-read,2025/04/07,,',
            "Les Nuits,Renée Duval,,9780000000352,ebook,to-read,2025/04/08,,",
            "Les Nuits,Renee Duval,,9780000000369,ebook,to-read,2025/04/09,,",
            "Les Nuits,R. Duval,,9780000000376,ebook,to-read,2025/04/10,,",
            "Dune Harvest,Brin Quill,,9780000000383,ebook,to-read,2025/04/11,,",
        ),
    ),
    (
        "storygraph-nothing-to-read",
        "storygraph",
        text(
            STORYGRAPH_HEADER,
            "Brass Meridian,Tobias Venn,,9780000000390,hardcover,read,2025/05/01,2025/05/02,4.0",
            "Hollow Signal,Priya Castellane,,9780000000406,ebook,currently-reading,2025/05/03,,",
        ),
    ),
    # Goodreads.
    (
        "goodreads-shelves",
        "goodreads",
        text(
            GOODREADS_HEADER,
            '1001,The Salt Archive,Odile Marrow,"Marrow, Odile",,"=""0000000011""","=""9780000000413""",0,3.91,'
            "Fennick House,320,,2025/01/04,to-read,to-read,,0",
            '1002,Brass Meridian,Tobias Venn,"Venn, Tobias",,"=""""","=""""",4,4.02,Fennick House,288,2025/02/01,'
            "2025/01/05,read,read,,1",
            '1003,"The Way of Lanterns (The Ember Cycle, #1)",Avery Quill,"Quill, Avery",,"=""""","=""""",0,4.10,'
            'Orrin Press,410,,2025/01/06,"favorites, to-read",to-read,,0',
            '1004,Hollow Signal,Priya Castellane,"Castellane, Priya",,,,0,3.75,Orrin Press,250,,2025/01/07,'
            "currently-reading,currently-reading,,0",
            '1005,Night Ferries,Hamid Osterberg,"Osterberg, Hamid",,,,0,3.60,Orrin Press,199,,2025/01/08,,to-read,,0',
            '1006,Paper Orchards,Mireille Faulk,"Faulk, Mireille",,,,0,3.88,Orrin Press,301,,2025/01/09,'
            "maybe-to-read-later,maybe-to-read-later,,0",
            '1007,Quiet Engines,Basil Thorne,"Thorne, Basil",,,,0,3.10,Orrin Press,180,,2025/01/10,To-Read,to-read,,0',
            '1008,Lantern Weather,Corwin Ashdale,"Ashdale, Corwin","Ada Finch, Zed Marlow",,,0,3.95,Orrin Press,'
            '222,,2025/01/11,"to-read, owned",to-read,,0',
            '1009,Sixty Lighthouses,Rhea Lune,"Lune, Rhea",Pell Ostrow,,,5,4.40,Orrin Press,333,2025/03/01,'
            '2025/01/12,"read, to-read",read,,2',
            '1010,Les Nuits d\'Été,Renée Duval,"Duval, Renée",Zoë Brontëe,,,0,3.70,Maison Lisière,150,,2025/01/13,'
            "to-read,to-read,,0",
            '1011,The Salt Archive: Deluxe,Odile  Marrow,"Marrow, Odile",,,,0,3.91,Fennick House,320,,2025/01/14,'
            "to-read,to-read,,0",
            '1012,(Untitled),Mara Quell,"Quell, Mara",,,,0,0.00,Orrin Press,10,,2025/01/15,to-read,to-read,,0',
            "1013,Glass Rivers: A Novel,,,,,,0,3.00,Orrin Press,99,,2025/01/16,to-read,to-read,,0",
        ),
    ),
    (
        "goodreads-resaved-bom-crlf",
        "goodreads",
        "﻿"
        + text(
            GOODREADS_HEADER,
            '2001,"Dune Harvest: Messiah\r\n(Book 2)",Avery Quill,"Quill, Avery",,,,0,3.90,Orrin Press,300,,'
            "2025/06/01,to-read,to-read,,0",
            "",
            '2002,"Kestrel, on ""the"" Shore",Haruki Tamsen,"Tamsen, Haruki","Lior Bensal, translator",,,0,4.00,'
            'Orrin Press,500,,2025/06/02,"favorites, to-read",to-read,,0',
            "",
            '2003,Brass Meridian,Tobias Venn,"Venn, Tobias",,,,3,4.02,Fennick House,288,2025/06/09,2025/06/03,read,'
            "read,,1",
            '2004,Ember Tide,Ines Valtorre,"Valtorre, Ines",,,,0,3.50,Orrin Press,210,,2025/06/04,to-read,to-read,,0',
            "",
            "",
            '2005,Open Quote Harbor,Cass Wendt,"Wendt, Cass",,,,0,3.20,Orrin Press,120,,2025/06/05,to-read,"to-read',
            eol="\r\n",
            end="",
        ),
    ),
    (
        "goodreads-lf-same-books",
        "goodreads",
        text(
            GOODREADS_HEADER,
            '2001,"Dune Harvest: Messiah\n(Book 2)",Avery Quill,"Quill, Avery",,,,0,3.90,Orrin Press,300,,'
            "2025/06/01,to-read,to-read,,0",
            '2002,"Kestrel, on ""the"" Shore",Haruki Tamsen,"Tamsen, Haruki","Lior Bensal, translator",,,0,4.00,'
            'Orrin Press,500,,2025/06/02,"favorites, to-read",to-read,,0',
            '2003,Brass Meridian,Tobias Venn,"Venn, Tobias",,,,3,4.02,Fennick House,288,2025/06/09,2025/06/03,read,'
            "read,,1",
            '2004,Ember Tide,Ines Valtorre,"Valtorre, Ines",,,,0,3.50,Orrin Press,210,,2025/06/04,to-read,to-read,,0',
            '2005,Open Quote Harbor,Cass Wendt,"Wendt, Cass",,,,0,3.20,Orrin Press,120,,2025/06/05,to-read,to-read,,0',
        ),
    ),
    (
        "goodreads-multiline-cells",
        "goodreads",
        text(
            GOODREADS_HEADER,
            '3001,"The Long\nWay: A Novel",Nadia Ferrow,"Ferrow, Nadia",,,,0,3.80,Orrin Press,280,,2025/07/01,'
            "to-read,to-read,,0",
            '3002,Moth Song,"Mira Okafor\n","Okafor, Mira",,,,0,3.70,Orrin Press,190,,2025/07/02,to-read,to-read,,0',
            '3003,"\nLeading Break",Oren Saltash,"Saltash, Oren","Pell Ostrow,\nRhea Lune",,,0,3.60,Orrin Press,'
            "200,,2025/07/03,to-read,to-read,,0",
            '3004,Shelf Breaks,Cass Wendt,"Wendt, Cass",,,,0,3.10,Orrin Press,140,,2025/07/04,"read,\nto-read",read,,1',
            '3005,Unshelved,Basil Thorne,"Thorne, Basil",,,,0,3.10,Orrin Press,140,,2025/07/05,"currently-\nreading",'
            "currently-reading,,0",
            '3006,"A Review Row",Ivo Strand,"Strand, Ivo",,,,4,3.90,Orrin Press,140,2025/07/09,2025/07/06,to-read,'
            'to-read,"Liked it.\nWould reread, maybe.",0',
        ),
    ),
    (
        "goodreads-additional-authors",
        "goodreads",
        text(
            GOODREADS_HEADER,
            '4001,Twin Keys,Ann Lee,"Lee, Ann",Bo Li,,,0,3.50,Orrin Press,100,,2025/08/01,to-read,to-read,,0',
            '4002,Triple Locks,Ann Lee,"Lee, Ann","Bo Li, Cy Moss",,,0,3.50,Orrin Press,100,,2025/08/02,to-read,'
            "to-read,,0",
            '4003,Single Door,Ann Lee,"Lee, Ann",,,,0,3.50,Orrin Press,100,,2025/08/03,to-read,to-read,,0',
            '4004,Spaced Additional,Ann Lee,"Lee, Ann",  ,,,0,3.50,Orrin Press,100,,2025/08/04,to-read,to-read,,0',
            '4005,Twin Keys,Bo Li,"Li, Bo",Ann Lee,,,0,3.50,Orrin Press,100,,2025/08/05,to-read,to-read,,0',
            '4006,Accent Pair,Zoë Brontëe,"Brontëe, Zoë",Renée Duval,,,0,3.50,Maison Lisière,100,,2025/08/06,'
            "to-read,to-read,,0",
            '4007,Read Pair,Ann Lee,"Lee, Ann",Bo Li,,,5,3.50,Orrin Press,100,2025/08/09,2025/08/07,read,read,,1',
        ),
    ),
    (
        "goodreads-authors-column-wins",
        "goodreads",
        text(
            "Book Id,Title,Author,Authors,Additional Authors,Bookshelves,Exclusive Shelf",
            "5001,Twin Keys,Ann Lee,Ann Lee,Bo Li,to-read,to-read",
            '5002,Spare Keys,Ann Lee,"Ann Lee, Cy Moss",Bo Li,to-read,to-read',
            "5003,Lost Keys,Ann Lee,,Bo Li,to-read,to-read",
            "5004,Found Keys,Ann Lee,,,to-read,to-read",
            "5005,Odd Keys,,Dara Venn,Bo Li,to-read,to-read",
        ),
    ),
    (
        "goodreads-read-status-wins",
        "goodreads",
        text(
            "Book Id,Title,Author,Additional Authors,Bookshelves,Read Status",
            "6001,Shelved Only,Ann Lee,,to-read,read",
            "6002,Status Only,Ann Lee,,read,to-read",
            "6003,Both,Ann Lee,,to-read,to-read",
            "6004,Short Row,Ann Lee,,to-read",
        ),
    ),
    # Hardcover.
    (
        "hardcover-statuses",
        "hardcover",
        text(
            HARDCOVER_HEADER,
            "The Salt Archive,Odile Marrow,9780000000420,Want to Read,2025/01/01,",
            "Brass Meridian,Tobias Venn,9780000000437,Read,2025/01/02,4",
            "Hollow Signal,Priya Castellane,9780000000444,Currently Reading,2025/01/03,",
            "The Copper Gate,Ines Valtorre,9780000000451,Did Not Finish,2025/01/04,",
            "Night Ferries,Hamid Osterberg,9780000000468,None,2025/01/05,",
            "Paper Orchards,Mireille Faulk,9780000000475,,2025/01/06,",
            "Quiet Engines,Basil Thorne,9780000000482,want to read,2025/01/07,",
            "Lantern Weather,Corwin Ashdale,9780000000499,none,2025/01/08,",
            "Short Row Book,Ada Finch,9780000000505",
            '"Glass Rivers (Glass, #1)",Borin Tash,9780000000512,Want to Read,2025/01/09,',
            "Glass Rivers: Two,Borin Tash,9780000000529,Want to Read,2025/01/10,",
            '"Sixty Lighthouses","Ada Finch, Zed Marlow",9780000000536,Want to Read,2025/01/11,',
            "Les Nuits d'Été,Renée Duval,9780000000543,Want to Read,2025/01/12,",
            "Les Nuits d'Été,Renee Duval,9780000000550,Want to Read,2025/01/13,",
            "Unknown Author,,9780000000567,Want to Read,2025/01/14,",
            "Long Row,Ada Finch,9780000000574,Want to Read,2025/01/15,5,extra,cells",
        ),
    ),
    (
        "hardcover-crlf-quoted",
        "hardcover",
        text(
            HARDCOVER_HEADER,
            '"Thistle, Ash, and Rain",Oren Saltash,9780000000581,Want to Read,2025/02/01,',
            '"The Long\r\nWay: A Novel",Nadia Ferrow,9780000000598,"Want to Read",2025/02/02,',
            "Brass Meridian,Tobias Venn,9780000000604,Read,2025/02/03,4",
            "",
            '"A ""Quoted"" Harbor","Cass Wendt",9780000000611,None,2025/02/04,',
            eol="\r\n",
        ),
    ),
    # Custom (Title + Author(s)).
    (
        "custom-read-status",
        "custom",
        text(
            "Title,Authors,Read Status",
            "The Salt Archive,Odile Marrow,to-read",
            "Brass Meridian,Tobias Venn,read",
            "Hollow Signal,Priya Castellane,",
            "Paper Orchards,Mireille Faulk,TO-READ",
            '"Glass Rivers: A Novel (Glass, #1)",Borin Tash,to-read',
            "Short Row,Ada Finch",
        ),
    ),
    (
        "custom-no-status",
        "custom",
        text(
            "Title,Authors",
            "The Salt Archive,Odile Marrow",
            "Brass Meridian,Tobias Venn",
            '"The Way of Lanterns (The Ember Cycle, #1)",Avery Quill',
            "Glass Rivers: A Novel,Borin Tash",
            '"Sixty Lighthouses","Ada Finch, Zed Marlow"',
            "Les Nuits d'Été,Renée Duval",
            "The Salt Archive,Odile Marrow",
            "The Salt Archive,Odile Marrow-Finch",
            "(Untitled),Mara Quell",
            "",
            "Trailing Blank Lines,Ivo Strand",
            "",
            "",
        ),
    ),
    (
        "custom-author-and-additional",
        "custom",
        text(
            "Title,Author,Additional Authors",
            "Twin Keys,Ann Lee,Bo Li",
            "Single Door,Ann Lee,",
            '"Triple Locks","Ann Lee","Bo Li, Cy Moss"',
            "Short Row,Ann Lee",
        ),
    ),
    (
        "custom-authors-beat-additional",
        "custom",
        text(
            "Title,Authors,Author,Additional Authors",
            "Twin Keys,Ann Lee,Ann Lee,Bo Li",
            '"Spare Keys","Ann Lee, Cy Moss",Ann Lee,Bo Li',
            "Lost Keys,,Ann Lee,Bo Li",
            "Found Keys,,Ann Lee,",
            "Odd Keys,Dara Venn,,Bo Li",
        ),
    ),
    (
        "custom-status-column",
        "custom",
        text(
            "Title,Authors,Status",
            "The Salt Archive,Odile Marrow,Want to Read",
            "Brass Meridian,Tobias Venn,Read",
            "Night Ferries,Hamid Osterberg,None",
            "Paper Orchards,Mireille Faulk,",
            "Short Row Book,Ada Finch",
        ),
    ),
    (
        "custom-bom-first-column",
        "custom",
        "﻿"
        + text(
            "Notes,Title,Authors",
            "gift idea,The Salt Archive,Odile Marrow",
            ",Brass Meridian,Tobias Venn",
            eol="\r\n",
        ),
    ),
    (
        "custom-cr-line-endings",
        "custom",
        text(
            "Title,Authors",
            "The Salt Archive,Odile Marrow",
            '"Two\rLines: Here",Cass Wendt',
            "Brass Meridian,Tobias Venn",
            eol="\r",
        ),
    ),
    (
        "custom-unicode-whitespace",
        "custom",
        text(
            "Title,Authors",
            "　Paper Boats　,Mireille Faulk",
            "Tidewater\u001f,Hamid Osterberg",
            " Lindenfall ,Corwin Ashdale",
            "Ember﻿,Ines Valtorre",
            "Tab\tTitle\t,Basil Thorne",
            "Line Sep ,Oren Saltash",
            "Glass　: Rivers,Borin Tash",
            "Moth Song,　Mira Okafor　",
            "Blank Author,　",
        ),
    ),
    (
        "custom-duplicate-header",
        "custom",
        text(
            "Title,Authors,Title",
            "Ignored First,Ann Lee,Kept Second",
            "Ignored Again,Bo Li,",
        ),
    ),
]


def detect_kind(headers: list[str]) -> str | None:
    """Plan 3 Decision 4 (web `detectExportKind`), so every case's `kind` is what the web parser will report."""
    names = set(headers)
    if "Title" not in names or not names & {"Author", "Authors"}:
        return None
    if "Bookshelves" in names:
        return "goodreads"
    if {"Read Status", "Authors"} <= names and names & {"ISBN/UID", "Moods", "Pace", "Star Rating"}:
        return "storygraph"
    if {"Status", "Author"} <= names and "Read Status" not in names:
        return "hardcover"
    return "custom"


def web_rows(csv_text: str) -> list[list[str]]:
    """The rows the web parser sees: the BOM dropped, blank lines removed."""
    return [row for row in csv.reader(io.StringIO(csv_text.removeprefix("﻿"), newline="")) if row]


def run_source(csv_text: str, directory: Path) -> list[dict[str, str]]:
    path = directory / "export.csv"
    with open(path, "w", newline="", encoding="utf-8") as file:
        file.write(csv_text)
    config = SimpleNamespace(library_export_paths=[str(path)], run_time=datetime(2026, 1, 1))
    tbr_book_map: dict[str, Any] = {}
    tracked_books._library_export_tbr_books(config, tbr_book_map)
    return [{"title": book.title, "authors": book.authors} for book in tbr_book_map.values()]


def build_cases() -> list[dict[str, Any]]:
    cases = []
    with tempfile.TemporaryDirectory() as tmp:
        for case_id, kind, csv_text in CASES:
            rows = web_rows(csv_text)
            if detect_kind(rows[0]) != kind or len(rows) < 2:
                raise ValueError(f"{case_id}: headers detect as {detect_kind(rows[0])}, or no data rows")
            if "libby" in csv_text.lower():
                raise ValueError(f"{case_id}: Libby is not a supported export")
            cases.append(
                {"id": case_id, "args": [{"kind": kind, "csv": csv_text}], "expected": run_source(csv_text, Path(tmp))}
            )
    if {kind for _, kind, _ in CASES} != set(KINDS):
        raise ValueError("every kind needs a case")
    return cases


if __name__ == "__main__":
    out = write_vectors(
        "library_export", "tbr_deal_finder.tracked_books._library_export_tbr_books", build_cases(), ("Unidecode",)
    )
    print(out)
