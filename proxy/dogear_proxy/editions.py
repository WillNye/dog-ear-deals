"""Edition-language markers in result titles, such as "(Edizione Italiana)", "(Spanish Edition)" or "(Deutsche
Ausgabe)". Title matching cuts a title at its first `:` or `(`, so a translated edition matches the original; a
search that carries no language field can only tell them apart by such a marker.

Shared by every client that matches on title: Kindle, Libro.fm and Chirp read markers only (Libro.fm's and Chirp's
regions are all English-language, so they rank for `en`); Kobo and Audible also send a language field per result,
read by `edition_rank_with_language`. A subtitle in another language without a marker ("Dune: Der Wüstenplanet") can't
be detected from the title alone.
"""

import re

from dogear_proxy.schemas import Locale

STORE_LANGUAGE: dict[Locale, str] = {
    "us": "en",
    "uk": "en",
    "ca": "en",
    "au": "en",
    "in": "en",
    "fr": "fr",
    "de": "de",
    "it": "it",
    "es": "es",
    "jp": "ja",
    "br": "pt",
}
"""The language of each store's own editions (ISO 639-1)."""

_BRACKETED = re.compile(r"[(\[（［]([^)\]）］]*)[)\]）］]")
_WORD = re.compile(r"[^\W\d_]+")

_LANGUAGE_NAMES: dict[str, frozenset[str]] = {
    "en": frozenset({"english", "inglés", "ingles", "inglese", "anglais", "anglaise", "englisch", "englische",
                     "engelse", "angielski", "inglês"}),
    "es": frozenset({"spanish", "español", "espanol", "española", "espanola", "spagnolo", "spagnola", "espagnol",
                     "espagnole", "spanisch", "spanische", "castellano", "espanhol", "spaanse"}),
    "it": frozenset({"italian", "italiano", "italiana", "italien", "italienne", "italienisch", "italienische",
                     "italiaanse"}),
    "fr": frozenset({"french", "français", "francais", "française", "francaise", "francese", "französisch",
                     "französische", "francés", "francesa", "franse", "francês"}),
    "de": frozenset({"german", "deutsch", "deutsche", "deutschen", "tedesco", "tedesca", "allemand", "allemande",
                     "alemán", "aleman", "alemana", "alemão", "duitse"}),
    "pt": frozenset({"portuguese", "português", "portugues", "portuguesa", "portoghese", "portugais", "portugaise",
                     "portugiesisch", "portugiesische", "brazilian", "brasileira", "brasileiro"}),
    "nl": frozenset({"dutch", "nederlands", "nederlandse", "olandese", "néerlandais", "neerlandais",
                     "niederländisch", "niederländische"}),
    "sv": frozenset({"swedish", "svenska", "svensk"}),
    "da": frozenset({"danish", "dansk", "danske"}),
    "no": frozenset({"norwegian", "norsk", "norske"}),
    "pl": frozenset({"polish", "polska", "polskie", "polski"}),
    "ja": frozenset({"japanese", "japonais", "japonaise", "giapponese", "japanisch", "japanische", "japonés",
                     "japones", "japonesa"}),
    "zh": frozenset({"chinese", "chinois", "chinoise", "cinese", "chinesisch", "chinesische"}),
    "ko": frozenset({"korean", "coréen", "coreen", "coreano", "koreanisch"}),
    "ru": frozenset({"russian", "russe", "russo", "russisch", "russische", "ruso"}),
    "tr": frozenset({"turkish", "turc", "turque", "turco", "türkisch"}),
    "ca": frozenset({"catalan", "català", "catala", "catalana"}),
}  # fmt: skip
"""Language names, in English and in the main store languages."""

_FOREIGN_EDITION_WORDS: dict[str, str] = {
    "edizione": "it",
    "versione": "it",
    "edición": "es",
    "edicion": "es",
    "versión": "es",
    "édition": "fr",
    "ausgabe": "de",
    "fassung": "de",
    "edição": "pt",
    "edicao": "pt",
    "versão": "pt",
    "editie": "nl",
    "uitgave": "nl",
    "utgåva": "sv",
    "udgave": "da",
    "utgave": "no",
    "wydanie": "pl",
}
"""Words meaning "edition" or "version" in another language, and that language when the marker names none: the
language of "(Edizione Italiana)" is the one it names, "(Edición en inglés)" is English, "(Edizione speciale)" is
Italian."""
_EDITION_WORDS = frozenset({"edition", "version", "translation"})
"""English "edition" words: a marker only with a language name ("(Spanish Edition)"), never alone ("(Kindle
Edition)", "(Anniversary Edition)")."""

_CJK_LANGUAGES = {"日本語": "ja", "英語": "en", "中国語": "zh", "韓国語": "ko", "スペイン語": "es", "フランス語": "fr",
                  "ドイツ語": "de", "イタリア語": "it"}  # fmt: skip
"""Japanese language names, marking an edition with 版 ("(日本語版)", "(英語版)")."""


def edition_language(title: str) -> str | None:
    """The language an edition marker in a bracketed part of `title` names, or None when there is no marker."""
    for part in _BRACKETED.findall(title):
        if "版" in part:
            found = next((code for name, code in _CJK_LANGUAGES.items() if name in part), None)
            if found is not None:
                return found
        words = set(_WORD.findall(part.lower()))
        named = next((code for code, names in _LANGUAGE_NAMES.items() if words & names), None)
        foreign = next((_FOREIGN_EDITION_WORDS[w] for w in sorted(words) if w in _FOREIGN_EDITION_WORDS), None)
        if foreign is not None:
            return named or foreign
        if named is not None and words & _EDITION_WORDS:
            return named
    return None


def edition_rank(title: str, store_language: str) -> int | None:
    """How a matching result's edition ranks for a store: 0 unmarked, 1 marked in the store's language, 2 marked
    English on a non-English store. None (excluded) when the marker names any other language."""
    language = edition_language(title)
    if language is None:
        return 0
    if language == store_language:
        return 1
    if language == "en":
        return 2
    return None


_ISO_639_2 = {"eng": "en", "fre": "fr", "fra": "fr", "ger": "de", "deu": "de", "ita": "it", "spa": "es", "jpn": "ja",
              "por": "pt", "dut": "nl", "nld": "nl"}  # fmt: skip
"""Three-letter codes of the store languages (and Dutch), for a field that sends ISO 639-2."""
_CODE = re.compile(r"([a-z]{2,3})(?:[-_][a-z0-9]+)*")


def language_code(value: object) -> str | None:
    """The ISO 639-1 code a result's language field names: a code (Kobo's `"en"`, `"en-US"`, `"eng"`) or a language
    name (Audible's `"english"`, `"german"`), case ignored. None when the field is absent or blank. A value this table
    doesn't know (`"hindi"`, an unlisted three-letter code) comes back lower-cased as itself: it still names a
    language, and it is not the store's or English."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().lower()
    named = next((code for code, names in _LANGUAGE_NAMES.items() if text in names), None)
    if named is not None:
        return named
    if (found := _CODE.fullmatch(text)) is not None:
        code = found.group(1)
        return _ISO_639_2.get(code, code) if len(code) == 3 else code
    return text


def edition_rank_with_language(language: object, title: str, store_language: str) -> int | None:
    """`edition_rank` for a result that also carries a language field. Excluded (None) when the field names a
    language other than the store's or English, or the title's marker does; else 0 unmarked, 1 marked in the store's
    language, 2 English on a non-English store (by field or marker). No field: the marker alone decides."""
    code = language_code(language)
    if code is not None and code not in (store_language, "en"):
        return None
    marker = edition_rank(title, store_language)
    if marker is None:
        return None
    return max(marker, 2 if code == "en" and store_language != "en" else 0)
