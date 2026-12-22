"""Reads the cards from an Anki deck (.apkg) as plain text. Standard library only."""
import html
import io
import json
import re
import sqlite3
import tempfile
import zipfile
from pathlib import Path

MAX_COLLECTION = 500 * 1024 * 1024  # unpacked, so a tiny file cannot fill the disk


def read_deck(data):
    """Returns (cards, skipped). A card is (source, front, back); source stays the same between exports."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        names = archive.namelist()
        # Newest format first: new exports also hold an old file that only says "please update Anki".
        name = next((n for n in ("collection.anki21b", "collection.anki21", "collection.anki2") if n in names), None)
        if not name:
            raise ValueError("this is not an Anki deck (.apkg)")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "collection.db"
            with archive.open(name) as packed, open(path, "wb") as out:
                unpack(open_zstd(packed) if name.endswith("b") else packed, out)
            db = sqlite3.connect(path)
            try:
                # Newer collections sort names with a rule that only Anki has.
                db.create_collation("unicase", lambda a, b: (a.lower() > b.lower()) - (a.lower() < b.lower()))
                return read_cards(db)
            finally:
                db.close()
    except (zipfile.BadZipFile, sqlite3.DatabaseError, EOFError, KeyError, IndexError) as error:
        raise ValueError(f"this Anki deck could not be read ({error})") from error


def open_zstd(packed):
    try:
        from compression import zstd
    except ImportError:
        raise ValueError("this deck needs Python 3.14 or newer. Or export it again from Anki with "
                         "“Support older Anki versions” switched on") from None
    return zstd.open(packed)


def unpack(source, out):
    size = 0
    try:
        while chunk := source.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_COLLECTION:
                raise ValueError("this deck is too large")
            out.write(chunk)
    except (ValueError, OSError):
        raise
    except Exception as error:  # ZstdError only exists from Python 3.14
        raise ValueError(f"this Anki deck could not be unpacked ({error})") from error


def read_cards(db):
    types = note_types(db)
    cards, skipped = [], 0
    rows = db.execute("SELECT n.guid, n.mid, n.flds, c.ord FROM cards c JOIN notes n ON n.id = c.nid ORDER BY c.due, c.id")
    for guid, type_id, values, number in rows:
        note_type = types[type_id]
        # A cloze note has one template; the card number says which gap to hide.
        template = note_type["templates"][0 if note_type["cloze"] else number]
        fields = dict(zip(note_type["fields"], values.split("\x1f")))
        gap = number + 1 if note_type["cloze"] else None
        front = plain(fill(template[0], fields, gap, False))
        back = plain(fill(template[1], fields, gap, True))
        if front and back:
            cards.append((f"{guid}:{number}", front, back))
        else:
            skipped += 1
    return cards, skipped


def note_types(db):
    """{id: {cloze, fields, templates: {number: (front, back)}}} from the old or the new layout."""
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "notetypes" not in tables:
        models = json.loads(db.execute("SELECT models FROM col").fetchone()[0])
        return {int(key): {
            "cloze": m.get("type") == 1,
            "fields": [f["name"] for f in sorted(m["flds"], key=lambda f: f["ord"])],
            "templates": {t["ord"]: (t["qfmt"], t["afmt"]) for t in m["tmpls"]},
        } for key, m in models.items()}

    types = {}
    for key, config in db.execute("SELECT id, config FROM notetypes"):
        types[key] = {"cloze": protobuf(config).get(1) == 1, "fields": [], "templates": {}}
    for key, name in db.execute("SELECT ntid, name FROM fields ORDER BY ntid, ord"):
        if key in types:  # exports also hold rows of note types that were left out
            types[key]["fields"].append(name)
    for key, number, config in db.execute("SELECT ntid, ord, config FROM templates"):
        if key in types:
            parts = protobuf(config)
            types[key]["templates"][number] = (parts.get(1, b"").decode(), parts.get(2, b"").decode())
    return types


def protobuf(data):
    """The top-level values of a protobuf message, by field number."""
    values, at = {}, 0

    def number():
        nonlocal at
        result = shift = 0
        while True:
            byte = data[at]
            at += 1
            result |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return result

    while at < len(data):
        key = number()
        kind = key & 7
        if kind == 0:
            values[key >> 3] = number()
            continue
        size = {1: 8, 5: 4}.get(kind) or number()
        values[key >> 3] = data[at:at + size]
        at += size
    return values


def fill(template, fields, gap, is_answer):
    """Fills in an Anki card template: {{Field}}, {{filter:Field}}, {{#Field}}..{{/Field}} and {{^Field}}..{{/Field}}."""
    def section(match):
        filled = bool(plain(fields.get(match[2].strip(), "")))
        return match[3] if filled == (match[1] == "#") else ""

    before = None
    while before != template:  # from the inside out
        before = template
        template = re.sub(r"\{\{([#^])([^}]+)\}\}((?:(?!\{\{[#^]).)*?)\{\{/\2\}\}", section, template, flags=re.S)

    def field(match):
        *filters, name = [part.strip() for part in match[1].split(":")]
        if name == "FrontSide":
            return ""  # the front stays on screen, so it is not needed again
        value = fields.get(name, "")
        return cloze(value, gap, is_answer) if gap and "cloze" in filters else value

    return re.sub(r"\{\{([^}]+)\}\}", field, template)


def cloze(value, gap, is_answer):
    """Replaces {{c1::text::hint}}: hidden on the front when it is the gap being asked."""
    if not re.search(r"\{\{c%d::" % gap, value):
        return ""

    def show(match):
        text, _, hint = match[2].partition("::")
        return f"[{hint or '...'}]" if int(match[1]) == gap and not is_answer else text

    before = None
    while before != value:
        before = value
        value = re.sub(r"\{\{c(\d+)::((?:(?!\{\{c\d+::).)*?)\}\}", show, value, flags=re.S)
    return value


def plain(value):
    """HTML to readable text. Images and sound are left out."""
    value = re.sub(r"<(style|script)\b.*?</\1>|<!--.*?-->|\[sound:[^\]]*\]", "", value, flags=re.S | re.I)
    value = re.sub(r"<br\s*/?>|</?(div|p|li|tr|h\d|ul|ol|hr)\b[^>]*>", "\n", value, flags=re.I)
    value = html.unescape(re.sub(r"</?[a-zA-Z][^>]*>", "", value)).replace("\xa0", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in value.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
