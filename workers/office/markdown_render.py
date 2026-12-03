"""Pure-Python GFM Markdown to native DOCX and PPTX renderer.

Parses bounded UTF-8 GitHub Flavored Markdown using only the Python standard
library and renders directly via python-docx, python-pptx, and Pillow while
enforcing strict resource and raw-HTML security invariants.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import io
import re
from typing import Callable


MAX_EMBEDDED_BYTES = 512 * 1024
MAX_EMBEDDED_IMAGES = 8
MAX_NESTING_DEPTH = 16

_FENCE_OPEN_RE = re.compile(r'^[ ]{0,3}(`{3,}|~{3,})(.*)$')
_REF_DEF_RE = re.compile(
    r'^[ ]{0,3}\[([^\]]+)\]:[ \t]*(\S+)(?:[ \t]+(?:"[^"]*"|\'[^\']*\'|\([^)]*\)))?[ \t]*$'
)
_REF_DEF_MULTILINE_RE = re.compile(r'^[ ]{0,3}\[([^\]]+)\]:[ \t]*$')
_REF_DEF_URL_LINE_RE = re.compile(
    r'^[ \t]*(\S+)(?:[ \t]+(?:"[^"]*"|\'[^\']*\'|\([^)]*\)))?[ \t]*$'
)
_HEADING_RE = re.compile(r'^[ ]{0,3}(#{1,6})(?:[ \t]+(.*))?$')
_HR_RE = re.compile(r'^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$')
_UL_RE = re.compile(r'^([ ]*)([-*+])[ \t]+(.*)$')
_OL_RE = re.compile(r'^([ ]*)(\d{1,9})[.)][ \t]+(.*)$')
_BQ_RE = re.compile(r'^[ ]{0,3}> ?(.*)$')
_TABLE_SEP_CELL_RE = re.compile(r'^[ \t]*:?-{1,}:?[ \t]*$')
_AUTOLINK_RE = re.compile(r'^<(https?://[^\s<>]+|mailto:[^\s<>]+)>')
_RAW_HTML_TAG_RE = re.compile(
    r'^(?:<!--|<\?|<!\[CDATA\[|<![A-Za-z]|<[/?]?[A-Za-z][A-Za-z0-9-]*(?:[\s/][^>]*)?>)'
)
_ASCII_PUNCT = set(r'!"#$%&\'()*+,-./:;<=>?@[\]^_`{|}~')
_XML_SPACE = '{http://www.w3.org/XML/1998/namespace}space'


# --- AST Nodes ----------------------------------------------------------------


@dataclass
class Text:
    text: str


@dataclass
class CodeSpan:
    text: str


@dataclass
class Emphasis:
    children: list = field(default_factory=list)


@dataclass
class Strong:
    children: list = field(default_factory=list)


@dataclass
class Strike:
    children: list = field(default_factory=list)


@dataclass
class Link:
    url: str
    children: list = field(default_factory=list)


@dataclass
class ImageNode:
    alt: str
    data: bytes
    width: int
    height: int
    fmt: str


@dataclass
class LineBreak:
    pass


@dataclass
class Heading:
    level: int
    inlines: list = field(default_factory=list)


@dataclass
class Paragraph:
    inlines: list = field(default_factory=list)


@dataclass
class CodeBlock:
    language: str
    code: str


@dataclass
class Table:
    headers: list[list] = field(default_factory=list)
    rows: list[list[list]] = field(default_factory=list)
    alignments: list[str] = field(default_factory=list)


@dataclass
class ListItem:
    inlines: list = field(default_factory=list)
    level: int = 0
    ordered: bool = False


@dataclass
class ListBlock:
    ordered: bool
    items: list[ListItem] = field(default_factory=list)


@dataclass
class Blockquote:
    blocks: list = field(default_factory=list)


@dataclass
class HorizontalRule:
    pass


# --- Resource & Link Validation Context ---------------------------------------


class _ParseContext:
    def __init__(
        self,
        ref_defs: dict[str, str],
        read_embedded_image: Callable[[str], bytes],
        web_link: Callable[[str], bool],
        error_cls: type[Exception],
    ):
        self.ref_defs = ref_defs
        self.read_embedded_image = read_embedded_image
        self.web_link = web_link
        self.error_cls = error_cls
        self.image_count = 0
        self.image_bytes = 0
        self.image_hashes: set[str] = set()

    def validate_link(self, target: str) -> str:
        if not target or any(ord(ch) < 32 for ch in target):
            raise self.error_cls('Markdown links must use web, email or same-document targets')
        if not target.startswith('#') and not self.web_link(target):
            raise self.error_cls('Markdown links must use web, email or same-document targets')
        return target

    def load_image(self, alt: str, target: str) -> ImageNode:
        from PIL import Image

        self.image_count += 1
        if self.image_count > MAX_EMBEDDED_IMAGES:
            raise self.error_cls('Markdown sources support at most 8 embedded image references')
        data = self.read_embedded_image(target)
        self.image_bytes += len(data)
        if self.image_bytes > MAX_EMBEDDED_BYTES:
            raise self.error_cls('Embedded images exceed 512 KiB in total')
        self.image_hashes.add(hashlib.sha256(data).hexdigest())
        with Image.open(io.BytesIO(data)) as img:
            width, height = img.size
            fmt = img.format or 'PNG'
        return ImageNode(alt=alt, data=data, width=width, height=height, fmt=fmt)


# --- Markdown Parser ----------------------------------------------------------


def _normalize_label(label: str) -> str:
    return ' '.join(label.strip().split()).casefold()


def _strip_angle_brackets(target: str) -> str:
    target = target.strip()
    if len(target) >= 2 and target.startswith('<') and target.endswith('>'):
        return target[1:-1]
    return target


def _extract_reference_definitions(lines: list[str]) -> tuple[list[str], dict[str, str]]:
    """Collect reference link/image definitions outside fenced code blocks."""
    ref_defs: dict[str, str] = {}
    remaining: list[str] = []
    in_fence = False
    fence_char = ''
    fence_len = 0
    i = 0
    total = len(lines)
    while i < total:
        line = lines[i]
        if in_fence:
            remaining.append(line)
            stripped = line.lstrip(' ')
            indent = len(line) - len(stripped)
            if indent <= 3 and stripped.startswith(fence_char * fence_len):
                rest = stripped.lstrip(fence_char)
                if not rest.strip():
                    in_fence = False
            i += 1
            continue

        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match:
            marker, info = fence_match.group(1), fence_match.group(2)
            if not (marker[0] == '`' and '`' in info):
                in_fence = True
                fence_char = marker[0]
                fence_len = len(marker)
                remaining.append(line)
                i += 1
                continue

        ref_match = _REF_DEF_RE.match(line)
        if ref_match:
            key = _normalize_label(ref_match.group(1))
            target = _strip_angle_brackets(ref_match.group(2))
            if key and key not in ref_defs:
                ref_defs[key] = target
            i += 1
            continue

        ml_match = _REF_DEF_MULTILINE_RE.match(line)
        if ml_match and i + 1 < total:
            url_match = _REF_DEF_URL_LINE_RE.match(lines[i + 1])
            if url_match and not _FENCE_OPEN_RE.match(lines[i + 1]):
                key = _normalize_label(ml_match.group(1))
                target = _strip_angle_brackets(url_match.group(1))
                if key and key not in ref_defs:
                    ref_defs[key] = target
                i += 2
                continue

        remaining.append(line)
        i += 1
    return remaining, ref_defs


def _split_table_row(line: str) -> list[str]:
    """Split a GFM pipe table row respecting escaped pipes and inline code spans."""
    text = line.strip()
    if text.startswith('|'):
        text = text[1:]
    if text.endswith('|') and not text.endswith('\\|'):
        text = text[:-1]
    cells: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == '\\' and i + 1 < n and text[i + 1] == '|':
            buf.append('|')
            i += 2
            continue
        if ch == '`':
            tick_end = i
            while tick_end < n and text[tick_end] == '`':
                tick_end += 1
            ticks = text[i:tick_end]
            close = text.find(ticks, tick_end)
            if close != -1:
                buf.append(text[i : close + len(ticks)])
                i = close + len(ticks)
                continue
        if ch == '|':
            cells.append(''.join(buf).strip())
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    cells.append(''.join(buf).strip())
    return cells


def _parse_table_separator(line: str, expected_cols: int) -> list[str] | None:
    if '|' not in line and '-' not in line:
        return None
    if expected_cols == 1 and '|' not in line:
        return None
    cells = _split_table_row(line)
    if len(cells) != expected_cols or not cells:
        return None
    alignments: list[str] = []
    for cell in cells:
        if not _TABLE_SEP_CELL_RE.match(cell):
            return None
        stripped = cell.strip()
        left = stripped.startswith(':')
        right = stripped.endswith(':')
        if left and right:
            alignments.append('center')
        elif right:
            alignments.append('right')
        elif left:
            alignments.append('left')
        else:
            alignments.append('left')
    return alignments


def _is_table_start(lines: list[str], index: int) -> list[str] | None:
    if index + 1 >= len(lines):
        return None
    header_line = lines[index]
    if '|' not in header_line:
        return None
    headers = _split_table_row(header_line)
    if not headers:
        return None
    return _parse_table_separator(lines[index + 1], len(headers))


def _is_block_starter(lines: list[str], index: int) -> bool:
    line = lines[index]
    if not line.strip():
        return True
    if _HEADING_RE.match(line):
        return True
    fence_match = _FENCE_OPEN_RE.match(line)
    if fence_match and not (fence_match.group(1)[0] == '`' and '`' in fence_match.group(2)):
        return True
    if _HR_RE.match(line):
        return True
    if _BQ_RE.match(line):
        return True
    if _UL_RE.match(line) or _OL_RE.match(line):
        return True
    if _is_table_start(lines, index) is not None:
        return True
    return False


def _parse_blocks(lines: list[str], ctx: _ParseContext, depth: int = 0) -> list:
    blocks: list = []
    i = 0
    total = len(lines)
    while i < total:
        line = lines[i]
        if not line.strip():
            i += 1
            continue

        # 1. Fenced code block
        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match and not (fence_match.group(1)[0] == '`' and '`' in fence_match.group(2)):
            marker = fence_match.group(1)
            fence_char = marker[0]
            fence_len = len(marker)
            indent = len(line) - len(line.lstrip(' '))
            info = fence_match.group(2).strip()
            language = info.split()[0] if info else ''
            code_lines: list[str] = []
            i += 1
            while i < total:
                cur = lines[i]
                stripped = cur.lstrip(' ')
                cur_indent = len(cur) - len(stripped)
                if cur_indent <= 3 and stripped.startswith(fence_char * fence_len):
                    if not stripped.lstrip(fence_char).strip():
                        i += 1
                        break
                if indent > 0 and cur.startswith(' ' * indent):
                    code_lines.append(cur[indent:])
                else:
                    code_lines.append(cur)
                i += 1
            blocks.append(CodeBlock(language=language, code='\n'.join(code_lines)))
            continue

        # 2. ATX heading
        heading_match = _HEADING_RE.match(line)
        if heading_match:
            level = len(heading_match.group(1))
            raw_text = (heading_match.group(2) or '').strip()
            # Strip optional closing # sequence preceded by whitespace (CommonMark).
            raw_text = re.sub(r'[ \t]+#+[ \t]*$', '', raw_text).strip()
            if re.fullmatch(r'#+', raw_text):
                raw_text = ''
            blocks.append(Heading(level=level, inlines=_parse_inlines(raw_text, ctx)))
            i += 1
            continue

        # 3. Horizontal rule (checked before unordered list)
        if _HR_RE.match(line):
            blocks.append(HorizontalRule())
            i += 1
            continue

        # 4. Blockquote
        bq_match = _BQ_RE.match(line)
        if bq_match:
            bq_lines: list[str] = []
            while i < total:
                m = _BQ_RE.match(lines[i])
                if not m:
                    break
                bq_lines.append(m.group(1))
                i += 1
            if depth < MAX_NESTING_DEPTH:
                inner_blocks = _parse_blocks(bq_lines, ctx, depth + 1)
            else:
                inner_blocks = [Paragraph(inlines=_parse_inlines(' '.join(bq_lines), ctx))]
            blocks.append(Blockquote(blocks=inner_blocks))
            continue

        # 5. GFM Pipe Table
        alignments = _is_table_start(lines, i)
        if alignments is not None:
            raw_headers = _split_table_row(lines[i])
            col_count = len(raw_headers)
            header_cells = [_parse_inlines(cell, ctx) for cell in raw_headers]
            i += 2
            body_rows: list[list[list]] = []
            while i < total:
                row_line = lines[i]
                if not row_line.strip() or '|' not in row_line:
                    break
                if _HEADING_RE.match(row_line) or _HR_RE.match(row_line) or _BQ_RE.match(row_line):
                    break
                fm = _FENCE_OPEN_RE.match(row_line)
                if fm and not (fm.group(1)[0] == '`' and '`' in fm.group(2)):
                    break
                raw_cells = _split_table_row(row_line)
                if len(raw_cells) < col_count:
                    raw_cells.extend([''] * (col_count - len(raw_cells)))
                elif len(raw_cells) > col_count:
                    raw_cells = raw_cells[:col_count]
                body_rows.append([_parse_inlines(cell, ctx) for cell in raw_cells])
                i += 1
            blocks.append(Table(headers=header_cells, rows=body_rows, alignments=alignments))
            continue

        # 6. Lists (Unordered / Ordered)
        ul_match = _UL_RE.match(line)
        ol_match = _OL_RE.match(line) if not ul_match else None
        if ul_match or ol_match:
            root_ordered = ol_match is not None
            items: list[ListItem] = []
            while i < total:
                cur = lines[i]
                if not cur.strip():
                    # Look ahead: continue list only if next non-blank line is another list item
                    # of the same root kind or indented continuation.
                    j = i + 1
                    while j < total and not lines[j].strip():
                        j += 1
                    if j < total and not _HR_RE.match(lines[j]):
                        next_ul = _UL_RE.match(lines[j])
                        next_ol = _OL_RE.match(lines[j])
                        if (next_ul and not root_ordered) or (next_ol and root_ordered):
                            i = j
                            continue
                    break
                if _HR_RE.match(cur):
                    break
                m_ul = _UL_RE.match(cur)
                m_ol = _OL_RE.match(cur) if not m_ul else None
                if not m_ul and not m_ol:
                    break
                item_ordered = m_ol is not None
                indent = len((m_ul or m_ol).group(1))
                # Start a new list block if top-level list kind switches.
                if indent == 0 and item_ordered != root_ordered and items:
                    break
                text_parts = [(m_ul or m_ol).group(3)]
                level = min(indent // 2, 4)
                i += 1
                # Collect indented continuation lines that aren't new items or blocks.
                while i < total:
                    nxt = lines[i]
                    if not nxt.strip():
                        break
                    nxt_indent = len(nxt) - len(nxt.lstrip(' '))
                    if nxt_indent > indent and not _is_block_starter(lines, i):
                        text_parts.append(nxt.strip())
                        i += 1
                    else:
                        break
                item_text = ' '.join(text_parts)
                # GFM task list checkbox normalization.
                if item_text.startswith('[ ] '):
                    item_text = '☐ ' + item_text[4:]
                elif item_text.startswith(('[x] ', '[X] ')):
                    item_text = '☑ ' + item_text[4:]
                items.append(
                    ListItem(
                        inlines=_parse_inlines(item_text, ctx),
                        level=level,
                        ordered=item_ordered,
                    )
                )
            blocks.append(ListBlock(ordered=root_ordered, items=items))
            continue

        # 7. Paragraph
        para_lines: list[str] = [line]
        i += 1
        while i < total and not _is_block_starter(lines, i):
            para_lines.append(lines[i])
            i += 1
        blocks.append(Paragraph(inlines=_parse_paragraph_inlines(para_lines, ctx)))

    return blocks


def _parse_paragraph_inlines(para_lines: list[str], ctx: _ParseContext) -> list:
    """Join wrapped paragraph lines, preserving hard line breaks and catching multiline HTML."""
    # Join lines with '\n' for raw-HTML scanning across wrapped lines, then parse.
    joined_parts: list[str] = []
    hard_breaks: set[int] = set()
    for idx, raw in enumerate(para_lines):
        if idx < len(para_lines) - 1 and (raw.endswith('  ') or raw.endswith('\\')):
            hard_breaks.add(idx)
            cleaned = raw[:-1] if raw.endswith('\\') else raw.rstrip(' ')
            joined_parts.append(cleaned)
        else:
            joined_parts.append(raw.strip() if idx > 0 else raw.rstrip())
    if not hard_breaks:
        return _parse_inlines(' '.join(joined_parts).strip(), ctx)
    # Build combined text with sentinel for hard line breaks, preserving multiline HTML detection.
    segments: list[str] = []
    cur: list[str] = []
    for idx, part in enumerate(joined_parts):
        cur.append(part)
        if idx in hard_breaks:
            segments.append(' '.join(cur))
            cur = []
    if cur:
        segments.append(' '.join(cur))
    # First validate full joined text for multiline HTML tags spanning a hard break.
    _check_multiline_html('\n'.join(segments), ctx)
    nodes: list = []
    for seg_idx, segment in enumerate(segments):
        if seg_idx > 0:
            nodes.append(LineBreak())
        nodes.extend(_parse_inlines(segment.strip(), ctx))
    return nodes


def _check_multiline_html(text: str, ctx: _ParseContext) -> None:
    """Reject raw HTML tags/comments outside inline code spans across line boundaries."""
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == '\\' and i + 1 < n and text[i + 1] in _ASCII_PUNCT:
            i += 2
            continue
        if ch == '`':
            tick_end = i
            while tick_end < n and text[tick_end] == '`':
                tick_end += 1
            ticks = text[i:tick_end]
            close = _find_code_span_close(text, tick_end, len(ticks))
            if close != -1:
                i = close + len(ticks)
                continue
            i = tick_end
            continue
        if ch == '<':
            if not _AUTOLINK_RE.match(text[i:]) and _RAW_HTML_TAG_RE.match(text[i:]):
                raise ctx.error_cls('Raw HTML is unsupported in native export')
        i += 1


def _find_code_span_close(text: str, start: int, tick_count: int) -> int:
    """Find matching run of exact length `tick_count` backticks."""
    n = len(text)
    pos = start
    while pos < n:
        found = text.find('`', pos)
        if found == -1:
            return -1
        end = found
        while end < n and text[end] == '`':
            end += 1
        if end - found == tick_count:
            return found
        pos = end
    return -1


def _find_matching_bracket(text: str, start: int) -> int:
    """Find matching ']' for '[' at `start`, skipping escapes, code spans, and nested brackets."""
    n = len(text)
    depth = 0
    i = start
    while i < n:
        ch = text[i]
        if ch == '\\' and i + 1 < n:
            i += 2
            continue
        if ch == '`':
            tick_end = i
            while tick_end < n and text[tick_end] == '`':
                tick_end += 1
            close = _find_code_span_close(text, tick_end, tick_end - i)
            if close != -1:
                i = close + (tick_end - i)
                continue
            i = tick_end
            continue
        if ch == '[':
            depth += 1
        elif ch == ']':
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _parse_inline_destination(text: str, start: int) -> tuple[str, int] | None:
    """Parse `(destination "optional title")` starting at `(` index `start`."""
    n = len(text)
    if start >= n or text[start] != '(':
        return None
    i = start + 1
    while i < n and text[i] in ' \t\n':
        i += 1
    if i >= n:
        return None
    # Empty `()`
    if text[i] == ')':
        return '', i + 1

    # Angle-bracketed destination `<...>`
    if text[i] == '<':
        close_angle = text.find('>', i + 1)
        if close_angle == -1:
            return None
        dest = text[i + 1 : close_angle]
        j = close_angle + 1
        while j < n and text[j] in ' \t\n':
            j += 1
        if j < n and text[j] == ')':
            return dest, j + 1
        # Optional title after angle-bracketed URL
        end_paren = _skip_optional_title(text, j)
        if end_paren is not None:
            return dest, end_paren
        return None

    # Standard destination with balanced parentheses
    dest_start = i
    paren_depth = 0
    while i < n:
        ch = text[i]
        if ch == '\\' and i + 1 < n and text[i + 1] in _ASCII_PUNCT:
            i += 2
            continue
        if ch in ' \t\n':
            break
        if ch == '(':
            paren_depth += 1
        elif ch == ')':
            if paren_depth == 0:
                return text[dest_start:i], i + 1
            paren_depth -= 1
        i += 1
    dest = text[dest_start:i]
    while i < n and text[i] in ' \t\n':
        i += 1
    if i < n and text[i] == ')':
        return dest, i + 1
    end_paren = _skip_optional_title(text, i)
    if end_paren is not None:
        return dest, end_paren
    return None


def _skip_optional_title(text: str, start: int) -> int | None:
    """Skip an optional quoted/parenthesized link title followed by `)`."""
    n = len(text)
    if start >= n:
        return None
    quote = text[start]
    if quote not in ('"', "'", '('):
        return None
    end_quote = ')' if quote == '(' else quote
    i = start + 1
    while i < n:
        ch = text[i]
        if ch == '\\' and i + 1 < n:
            i += 2
            continue
        if ch == end_quote:
            j = i + 1
            while j < n and text[j] in ' \t\n':
                j += 1
            if j < n and text[j] == ')':
                return j + 1
            return None
        i += 1
    return None


def _find_delim_close(text: str, start: int, delim: str) -> int:
    """Find closing emphasis/strong/strike delimiter skipping escapes and code spans."""
    n = len(text)
    dlen = len(delim)
    dchar = delim[0]
    i = start
    while i <= n - dlen:
        ch = text[i]
        if ch == '\\' and i + 1 < n:
            i += 2
            continue
        if ch == '`':
            tick_end = i
            while tick_end < n and text[tick_end] == '`':
                tick_end += 1
            close = _find_code_span_close(text, tick_end, tick_end - i)
            if close != -1:
                i = close + (tick_end - i)
                continue
            i = tick_end
            continue
        if text[i : i + dlen] == delim:
            # Closing delimiter must not be preceded by whitespace.
            prev_ch = text[i - 1] if i > start else ''
            next_ch = text[i + dlen] if i + dlen < n else ''
            # Avoid consuming part of a longer run of the same character for single/double delims
            # unless it can cleanly close.
            if prev_ch and not prev_ch.isspace():
                if dchar == '_' and next_ch.isalnum():
                    i += 1
                    continue
                if dlen == 1 and next_ch == dchar:
                    # Skip over double delimiter like ** while searching for single *
                    i += 2
                    continue
                return i
        i += 1
    return -1


def _merge_text_nodes(nodes: list) -> list:
    merged: list = []
    for node in nodes:
        if isinstance(node, Text) and merged and isinstance(merged[-1], Text):
            merged[-1] = Text(merged[-1].text + node.text)
        else:
            merged.append(node)
    return merged


def _parse_inlines(text: str, ctx: _ParseContext, depth: int = 0) -> list:
    nodes: list = []
    n = len(text)
    i = 0
    # Negative memoization for unclosed delimiters to ensure linear worst-case behavior.
    unclosed: set[str] = set()
    no_closing_bracket = False

    def append_text(chunk: str) -> None:
        if not chunk:
            return
        if nodes and isinstance(nodes[-1], Text):
            nodes[-1] = Text(nodes[-1].text + chunk)
        else:
            nodes.append(Text(chunk))

    while i < n:
        ch = text[i]

        # 1. Backslash escape
        if ch == '\\' and i + 1 < n and text[i + 1] in _ASCII_PUNCT:
            append_text(text[i + 1])
            i += 2
            continue

        # 2. Inline code span
        if ch == '`':
            tick_end = i
            while tick_end < n and text[tick_end] == '`':
                tick_end += 1
            tick_len = tick_end - i
            close = _find_code_span_close(text, tick_end, tick_len)
            if close != -1:
                content = text[tick_end:close]
                if len(content) >= 2 and content.startswith(' ') and content.endswith(' ') and content.strip():
                    content = content[1:-1]
                nodes.append(CodeSpan(content))
                i = close + tick_len
                continue
            append_text(text[i:tick_end])
            i = tick_end
            continue

        # 3. Autolink or Raw HTML rejection
        if ch == '<':
            rest = text[i:]
            auto = _AUTOLINK_RE.match(rest)
            if auto:
                url = ctx.validate_link(auto.group(1))
                nodes.append(Link(url=url, children=[Text(url)]))
                i += auto.end()
                continue
            if _RAW_HTML_TAG_RE.match(rest):
                raise ctx.error_cls('Raw HTML is unsupported in native export')
            append_text('<')
            i += 1
            continue

        # 4. Image: ![alt](target) / ![alt][ref] / ![alt][] / ![alt]
        if ch == '!' and i + 1 < n and text[i + 1] == '[' and not no_closing_bracket:
            close_bracket = _find_matching_bracket(text, i + 1)
            if close_bracket == -1:
                no_closing_bracket = True
                append_text('!')
                i += 1
                continue
            alt_raw = text[i + 2 : close_bracket]
            after = close_bracket + 1
            target: str | None = None
            next_index = after

            if after < n and text[after] == '(':
                parsed_dest = _parse_inline_destination(text, after)
                if parsed_dest is not None:
                    target, next_index = parsed_dest
            elif after < n and text[after] == '[':
                ref_close = text.find(']', after + 1)
                if ref_close != -1:
                    ref_label = text[after + 1 : ref_close] or alt_raw
                    ref_key = _normalize_label(ref_label)
                    if ref_key in ctx.ref_defs:
                        target = ctx.ref_defs[ref_key]
                        next_index = ref_close + 1
            else:
                ref_key = _normalize_label(alt_raw)
                if ref_key in ctx.ref_defs:
                    target = ctx.ref_defs[ref_key]
                    next_index = after

            if target is not None:
                # Reject any raw HTML smuggled inside image alt text.
                _check_multiline_html(alt_raw, ctx)
                nodes.append(ctx.load_image(alt_raw, target))
                i = next_index
                continue

            append_text('!')
            i += 1
            continue

        # 5. Link: [label](target) / [label][ref] / [label][] / [label]
        if ch == '[' and not no_closing_bracket:
            close_bracket = _find_matching_bracket(text, i)
            if close_bracket == -1:
                no_closing_bracket = True
                append_text('[')
                i += 1
                continue
            label_raw = text[i + 1 : close_bracket]
            after = close_bracket + 1
            target = None
            next_index = after

            if after < n and text[after] == '(':
                parsed_dest = _parse_inline_destination(text, after)
                if parsed_dest is not None:
                    target, next_index = parsed_dest
            elif after < n and text[after] == '[':
                ref_close = text.find(']', after + 1)
                if ref_close != -1:
                    ref_label = text[after + 1 : ref_close] or label_raw
                    ref_key = _normalize_label(ref_label)
                    if ref_key in ctx.ref_defs:
                        target = ctx.ref_defs[ref_key]
                        next_index = ref_close + 1
            else:
                ref_key = _normalize_label(label_raw)
                if ref_key in ctx.ref_defs:
                    target = ctx.ref_defs[ref_key]
                    next_index = after

            if target is not None:
                url = ctx.validate_link(target)
                children = (
                    _parse_inlines(label_raw, ctx, depth + 1)
                    if depth < MAX_NESTING_DEPTH
                    else [Text(label_raw)]
                )
                nodes.append(Link(url=url, children=children))
                i = next_index
                continue

            append_text('[')
            i += 1
            continue

        # 6. Bold / Italic / Bold+Italic / Strikethrough
        if ch in ('*', '_', '~') and depth < MAX_NESTING_DEPTH:
            prev_ch = text[i - 1] if i > 0 else ''
            matched_delim = False
            candidates = ('***', '**', '*') if ch == '*' else ('___', '__', '_') if ch == '_' else ('~~',)
            for delim in candidates:
                dlen = len(delim)
                if not text.startswith(delim, i):
                    continue
                if delim in unclosed:
                    continue
                # Avoid intraword underscore emphasis like foo_bar_baz.
                if ch == '_' and prev_ch.isalnum():
                    continue
                # Opening delimiter must not be followed by whitespace or same char.
                if i + dlen >= n or text[i + dlen].isspace():
                    continue
                if dlen < 3 and i + dlen < n and text[i + dlen] == ch:
                    continue
                close = _find_delim_close(text, i + dlen, delim)
                if close == -1:
                    unclosed.add(delim)
                    continue
                inner_text = text[i + dlen : close]
                inner_nodes = _parse_inlines(inner_text, ctx, depth + 1)
                if dlen == 3:
                    nodes.append(Strong(children=[Emphasis(children=inner_nodes)]))
                elif delim in ('**', '__'):
                    nodes.append(Strong(children=inner_nodes))
                elif delim == '~~':
                    nodes.append(Strike(children=inner_nodes))
                else:
                    nodes.append(Emphasis(children=inner_nodes))
                i = close + dlen
                matched_delim = True
                break
            if matched_delim:
                continue

        append_text(ch)
        i += 1

    return _merge_text_nodes(nodes)


def parse_markdown(
    source_text: str,
    *,
    read_embedded_image: Callable[[str], bytes],
    web_link: Callable[[str], bool],
    error_cls: type[Exception] = Exception,
) -> tuple[list, set[str]]:
    normalized = source_text.replace('\r\n', '\n').replace('\r', '\n')
    raw_lines = normalized.split('\n')
    body_lines, ref_defs = _extract_reference_definitions(raw_lines)
    ctx = _ParseContext(ref_defs, read_embedded_image, web_link, error_cls)
    blocks = _parse_blocks(body_lines, ctx)
    return blocks, ctx.image_hashes


def _plain_text(inlines: list) -> str:
    parts: list[str] = []
    for node in inlines:
        if isinstance(node, (Text, CodeSpan)):
            parts.append(node.text)
        elif isinstance(node, (Emphasis, Strong, Strike, Link)):
            parts.append(_plain_text(node.children))
        elif isinstance(node, ImageNode):
            if node.alt:
                parts.append(node.alt)
        elif isinstance(node, LineBreak):
            parts.append('\n')
    return ''.join(parts)


# --- DOCX Renderer ------------------------------------------------------------


def _fit_dimensions_inches(width_px: int, height_px: int, max_w: float, max_h: float) -> tuple[float, float]:
    w = max(width_px / 96.0, 0.1)
    h = max(height_px / 96.0, 0.1)
    scale = min(1.0, max_w / w, max_h / h)
    return w * scale, h * scale


def _append_docx_hyperlink(
    paragraph,
    url: str,
    children: list,
    *,
    bold: bool = False,
    italic: bool = False,
    strike: bool = False,
) -> None:
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    hyperlink = OxmlElement('w:hyperlink')
    if url.startswith('#'):
        hyperlink.set(qn('w:anchor'), url[1:])
    else:
        rel_id = paragraph.part.relate_to(url, RT.HYPERLINK, is_external=True)
        hyperlink.set(qn('r:id'), rel_id)

    def emit_runs(nodes: list, b: bool, it: bool, st: bool, code: bool) -> None:
        for node in nodes:
            if isinstance(node, Text):
                if not node.text:
                    continue
                _add_hyperlink_run(hyperlink, node.text, bold=b, italic=it, strike=st, code=code)
            elif isinstance(node, CodeSpan):
                if node.text:
                    _add_hyperlink_run(hyperlink, node.text, bold=b, italic=it, strike=st, code=True)
            elif isinstance(node, Strong):
                emit_runs(node.children, True, it, st, code)
            elif isinstance(node, Emphasis):
                emit_runs(node.children, b, True, st, code)
            elif isinstance(node, Strike):
                emit_runs(node.children, b, it, True, code)
            elif isinstance(node, Link):
                emit_runs(node.children, b, it, st, code)
            elif isinstance(node, ImageNode):
                if node.alt:
                    _add_hyperlink_run(hyperlink, node.alt, bold=b, italic=it, strike=st, code=code)
            elif isinstance(node, LineBreak):
                run_el = OxmlElement('w:r')
                run_el.append(OxmlElement('w:br'))
                hyperlink.append(run_el)

    emit_runs(children, bold, italic, strike, False)
    if len(hyperlink) == 0:
        _add_hyperlink_run(hyperlink, url, bold=bold, italic=italic, strike=strike, code=False)
    paragraph._p.append(hyperlink)

    # Ensure any images nested inside a link still preserve exact image bytes in the document.
    for image in _collect_images(children):
        _add_docx_image(paragraph, image)


def _add_hyperlink_run(
    hyperlink,
    text: str,
    *,
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    run_el = OxmlElement('w:r')
    r_pr = OxmlElement('w:rPr')
    color = OxmlElement('w:color')
    color.set(qn('w:val'), '0563C1')
    r_pr.append(color)
    underline = OxmlElement('w:u')
    underline.set(qn('w:val'), 'single')
    r_pr.append(underline)
    if bold:
        r_pr.append(OxmlElement('w:b'))
    if italic:
        r_pr.append(OxmlElement('w:i'))
    if strike:
        r_pr.append(OxmlElement('w:strike'))
    if code:
        fonts = OxmlElement('w:rFonts')
        fonts.set(qn('w:ascii'), 'Consolas')
        fonts.set(qn('w:hAnsi'), 'Consolas')
        fonts.set(qn('w:cs'), 'Consolas')
        r_pr.append(fonts)
    run_el.append(r_pr)
    t_el = OxmlElement('w:t')
    if text.startswith(' ') or text.endswith(' '):
        t_el.set(_XML_SPACE, 'preserve')
    t_el.text = text
    run_el.append(t_el)
    hyperlink.append(run_el)


def _add_docx_image(paragraph, image: ImageNode, max_w: float = 5.5, max_h: float = 7.0) -> None:
    from docx.shared import Inches

    width_in, _ = _fit_dimensions_inches(image.width, image.height, max_w, max_h)
    run = paragraph.add_run()
    run.add_picture(io.BytesIO(image.data), width=Inches(width_in))


def _render_inlines_docx(
    paragraph,
    inlines: list,
    *,
    bold: bool = False,
    italic: bool = False,
    strike: bool = False,
) -> None:
    for node in inlines:
        if isinstance(node, Text):
            if not node.text:
                continue
            run = paragraph.add_run(node.text)
            if bold:
                run.bold = True
            if italic:
                run.italic = True
            if strike:
                run.font.strike = True
        elif isinstance(node, CodeSpan):
            run = paragraph.add_run(node.text)
            run.font.name = 'Consolas'
            if bold:
                run.bold = True
            if italic:
                run.italic = True
            if strike:
                run.font.strike = True
        elif isinstance(node, Strong):
            _render_inlines_docx(paragraph, node.children, bold=True, italic=italic, strike=strike)
        elif isinstance(node, Emphasis):
            _render_inlines_docx(paragraph, node.children, bold=bold, italic=True, strike=strike)
        elif isinstance(node, Strike):
            _render_inlines_docx(paragraph, node.children, bold=bold, italic=italic, strike=True)
        elif isinstance(node, Link):
            _append_docx_hyperlink(paragraph, node.url, node.children, bold=bold, italic=italic, strike=strike)
        elif isinstance(node, ImageNode):
            _add_docx_image(paragraph, node)
        elif isinstance(node, LineBreak):
            paragraph.add_run().add_break()


def _render_blocks_docx(doc, blocks: list, *, in_quote: bool = False) -> None:
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Inches, Pt, RGBColor

    styles = {s.name for s in doc.styles}
    align_map = {
        'left': WD_ALIGN_PARAGRAPH.LEFT,
        'center': WD_ALIGN_PARAGRAPH.CENTER,
        'right': WD_ALIGN_PARAGRAPH.RIGHT,
    }

    for block in blocks:
        if isinstance(block, Heading):
            level = min(max(block.level, 1), 4)
            paragraph = doc.add_heading('', level=level)
            _render_inlines_docx(paragraph, block.inlines)
        elif isinstance(block, Paragraph):
            style = 'Quote' if in_quote and 'Quote' in styles else None
            paragraph = doc.add_paragraph(style=style)
            _render_inlines_docx(paragraph, block.inlines)
        elif isinstance(block, CodeBlock):
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.left_indent = Inches(0.25)
            lines = block.code.split('\n')
            for idx, code_line in enumerate(lines):
                if idx > 0:
                    paragraph.add_run().add_break()
                run = paragraph.add_run(code_line)
                run.font.name = 'Consolas'
                run.font.size = Pt(9.5)
                run.font.color.rgb = RGBColor(0x1F, 0x29, 0x37)
        elif isinstance(block, ListBlock):
            for item in block.items:
                base = 'List Number' if item.ordered else 'List Bullet'
                if item.level == 0:
                    style_name = base
                elif item.level == 1:
                    style_name = f'{base} 2'
                else:
                    style_name = f'{base} 3'
                paragraph = doc.add_paragraph(style=style_name if style_name in styles else None)
                if item.level >= 3:
                    paragraph.paragraph_format.left_indent = Inches(0.25 * (item.level + 1))
                _render_inlines_docx(paragraph, item.inlines)
        elif isinstance(block, Blockquote):
            _render_blocks_docx(doc, block.blocks, in_quote=True)
        elif isinstance(block, Table):
            col_count = len(block.headers)
            if col_count == 0:
                continue
            table = doc.add_table(rows=1 + len(block.rows), cols=col_count)
            if 'Table Grid' in styles:
                table.style = 'Table Grid'
            for col_idx, header_inlines in enumerate(block.headers):
                cell = table.cell(0, col_idx)
                p = cell.paragraphs[0]
                if col_idx < len(block.alignments):
                    p.alignment = align_map.get(block.alignments[col_idx], WD_ALIGN_PARAGRAPH.LEFT)
                _render_inlines_docx(p, header_inlines, bold=True)
            for row_idx, row in enumerate(block.rows, start=1):
                for col_idx, cell_inlines in enumerate(row):
                    cell = table.cell(row_idx, col_idx)
                    p = cell.paragraphs[0]
                    if col_idx < len(block.alignments):
                        p.alignment = align_map.get(block.alignments[col_idx], WD_ALIGN_PARAGRAPH.LEFT)
                    _render_inlines_docx(p, cell_inlines)
        elif isinstance(block, HorizontalRule):
            paragraph = doc.add_paragraph()
            p_pr = paragraph._p.get_or_add_pPr()
            p_bdr = OxmlElement('w:pBdr')
            bottom = OxmlElement('w:bottom')
            bottom.set(qn('w:val'), 'single')
            bottom.set(qn('w:sz'), '6')
            bottom.set(qn('w:space'), '1')
            bottom.set(qn('w:color'), 'CCCCCC')
            p_bdr.append(bottom)
            p_pr.append(p_bdr)


def _render_docx(blocks: list, candidate) -> None:
    from docx import Document

    doc = Document()
    _render_blocks_docx(doc, blocks)
    doc.save(candidate)


# --- PPTX Renderer ------------------------------------------------------------


def _collect_images(inlines: list) -> list[ImageNode]:
    images: list[ImageNode] = []
    for node in inlines:
        if isinstance(node, ImageNode):
            images.append(node)
        elif isinstance(node, (Emphasis, Strong, Strike, Link)):
            images.extend(_collect_images(node.children))
    return images


def _strip_images(inlines: list) -> list:
    out: list = []
    for node in inlines:
        if isinstance(node, ImageNode):
            continue
        if isinstance(node, Emphasis):
            children = _strip_images(node.children)
            if children:
                out.append(Emphasis(children))
        elif isinstance(node, Strong):
            children = _strip_images(node.children)
            if children:
                out.append(Strong(children))
        elif isinstance(node, Strike):
            children = _strip_images(node.children)
            if children:
                out.append(Strike(children))
        elif isinstance(node, Link):
            children = _strip_images(node.children)
            if children:
                out.append(Link(node.url, children))
        else:
            out.append(node)
    return out


@dataclass
class _SlideSpec:
    title: str | None = None
    is_title_slide: bool = False
    blocks: list = field(default_factory=list)


def _split_slides(blocks: list) -> list[_SlideSpec]:
    """Group blocks into slides using --slide-level=2 semantics."""
    slides: list[_SlideSpec] = []
    current: _SlideSpec | None = None
    has_h2 = any(isinstance(b, Heading) and b.level == 2 for b in blocks)

    for block in blocks:
        if isinstance(block, Heading) and block.level in (1, 2):
            title_text = _plain_text(block.inlines)
            heading_images = _collect_images(block.inlines)
            is_title = block.level == 1 and not slides and has_h2 and not heading_images
            current = _SlideSpec(title=title_text, is_title_slide=is_title)
            if heading_images:
                current.blocks.append(Paragraph(inlines=heading_images))
            slides.append(current)
            continue
        if isinstance(block, HorizontalRule):
            # Ignore decorative dividers on slides; start a fresh slide only if content follows
            # without a heading.
            current = None
            continue
        if current is None:
            current = _SlideSpec(title=None, is_title_slide=False)
            slides.append(current)
        # If a title slide receives structured content (tables, images, lists, code), promote to
        # standard content slide so everything lays out cleanly.
        if current.is_title_slide and not isinstance(block, Paragraph):
            current.is_title_slide = False
        current.blocks.append(block)

    return slides


def _render_inlines_pptx(
    paragraph,
    inlines: list,
    *,
    bold: bool = False,
    italic: bool = False,
    font_size_pt: float | None = None,
    url: str | None = None,
) -> None:
    from pptx.dml.color import RGBColor
    from pptx.util import Pt

    for node in inlines:
        if isinstance(node, Text):
            if not node.text:
                continue
            run = paragraph.add_run()
            run.text = node.text
            if bold:
                run.font.bold = True
            if italic:
                run.font.italic = True
            if font_size_pt is not None:
                run.font.size = Pt(font_size_pt)
            if url:
                run.font.color.rgb = RGBColor(0x05, 0x63, 0xC1)
                if not url.startswith('#'):
                    run.hyperlink.address = url
        elif isinstance(node, CodeSpan):
            run = paragraph.add_run()
            run.text = node.text
            run.font.name = 'Consolas'
            if bold:
                run.font.bold = True
            if italic:
                run.font.italic = True
            if font_size_pt is not None:
                run.font.size = Pt(font_size_pt)
            if url:
                run.font.color.rgb = RGBColor(0x05, 0x63, 0xC1)
                if not url.startswith('#'):
                    run.hyperlink.address = url
        elif isinstance(node, Strong):
            _render_inlines_pptx(
                paragraph, node.children, bold=True, italic=italic, font_size_pt=font_size_pt, url=url
            )
        elif isinstance(node, Emphasis):
            _render_inlines_pptx(
                paragraph, node.children, bold=bold, italic=True, font_size_pt=font_size_pt, url=url
            )
        elif isinstance(node, Strike):
            _render_inlines_pptx(
                paragraph, node.children, bold=bold, italic=italic, font_size_pt=font_size_pt, url=url
            )
        elif isinstance(node, Link):
            _render_inlines_pptx(
                paragraph, node.children, bold=bold, italic=italic, font_size_pt=font_size_pt, url=node.url
            )
        elif isinstance(node, LineBreak):
            run = paragraph.add_run()
            run.text = '\n'


def _flatten_slide_content(blocks: list) -> tuple[list, list[Table], list[ImageNode]]:
    """Separate text-frame entries, tables, and embedded images for clean PPTX layout."""
    text_entries: list = []
    tables: list[Table] = []
    images: list[ImageNode] = []

    def walk(block_list: list, quote_prefix: bool = False) -> None:
        for block in block_list:
            if isinstance(block, Heading):
                images.extend(_collect_images(block.inlines))
                cleaned = _strip_images(block.inlines)
                if cleaned:
                    text_entries.append(('heading', block.level, cleaned))
            elif isinstance(block, Paragraph):
                images.extend(_collect_images(block.inlines))
                cleaned = _strip_images(block.inlines)
                if cleaned:
                    kind = 'quote' if quote_prefix else 'paragraph'
                    text_entries.append((kind, 0, cleaned))
            elif isinstance(block, ListBlock):
                for item in block.items:
                    images.extend(_collect_images(item.inlines))
                    cleaned = _strip_images(item.inlines)
                    if cleaned:
                        text_entries.append(('list', item.level, cleaned))
            elif isinstance(block, CodeBlock):
                text_entries.append(('code', 0, block.code))
            elif isinstance(block, Blockquote):
                walk(block.blocks, quote_prefix=True)
            elif isinstance(block, Table):
                for cell in block.headers:
                    images.extend(_collect_images(cell))
                for row in block.rows:
                    for cell in row:
                        images.extend(_collect_images(cell))
                tables.append(block)

    walk(blocks)
    return text_entries, tables, images


def _populate_text_frame_pptx(text_frame, text_entries: list, default_size_pt: float = 18.0) -> None:
    from pptx.dml.color import RGBColor
    from pptx.util import Pt

    text_frame.word_wrap = True
    first = True
    for kind, level, payload in text_entries:
        if kind == 'code':
            for code_line in payload.split('\n'):
                p = text_frame.paragraphs[0] if first else text_frame.add_paragraph()
                first = False
                run = p.add_run()
                run.text = code_line
                run.font.name = 'Consolas'
                run.font.size = Pt(13)
                run.font.color.rgb = RGBColor(0x1F, 0x29, 0x37)
            continue

        p = text_frame.paragraphs[0] if first else text_frame.add_paragraph()
        first = False
        if kind == 'heading':
            _render_inlines_pptx(p, payload, bold=True, font_size_pt=20.0)
        elif kind == 'list':
            p.level = min(level, 4)
            _render_inlines_pptx(p, payload, font_size_pt=default_size_pt)
        elif kind == 'quote':
            _render_inlines_pptx(p, payload, italic=True, font_size_pt=default_size_pt)
        else:
            _render_inlines_pptx(p, payload, font_size_pt=default_size_pt)


def _render_pptx(blocks: list, candidate) -> None:
    from pptx import Presentation
    from pptx.util import Inches, Pt

    prs = Presentation()
    slides = _split_slides(blocks)

    for spec in slides:
        text_entries, tables, images = _flatten_slide_content(spec.blocks)

        if spec.is_title_slide and not tables and not images:
            slide = prs.slides.add_slide(prs.slide_layouts[0])
            if slide.shapes.title is not None and spec.title is not None:
                slide.shapes.title.text = spec.title
            if text_entries and len(slide.placeholders) > 1:
                _populate_text_frame_pptx(slide.placeholders[1].text_frame, text_entries, default_size_pt=20.0)
            continue

        has_visuals = bool(tables or images)
        if spec.title is not None and text_entries and not has_visuals:
            slide = prs.slides.add_slide(prs.slide_layouts[1])
            slide.shapes.title.text = spec.title
            _populate_text_frame_pptx(slide.placeholders[1].text_frame, text_entries)
            continue

        if spec.title is not None:
            slide = prs.slides.add_slide(prs.slide_layouts[5])  # Title Only
            slide.shapes.title.text = spec.title
            cursor_top = 1.65
        else:
            slide = prs.slides.add_slide(prs.slide_layouts[6])  # Blank
            cursor_top = 0.6

        # Place text block above visuals if both exist.
        if text_entries:
            est_lines = sum(
                len(payload.split('\n')) if kind == 'code' else 1 for kind, _, payload in text_entries
            )
            box_height = min(2.4 if has_visuals else 5.4, max(0.7, est_lines * 0.42))
            textbox = slide.shapes.add_textbox(Inches(0.6), Inches(cursor_top), Inches(8.8), Inches(box_height))
            _populate_text_frame_pptx(textbox.text_frame, text_entries, default_size_pt=16.0)
            cursor_top += box_height + 0.2

        # Render tables.
        for table_block in tables:
            col_count = len(table_block.headers)
            row_count = 1 + len(table_block.rows)
            if col_count == 0:
                continue
            avail_h = max(1.0, 6.9 - cursor_top)
            table_h = min(avail_h, max(0.8, row_count * 0.48))
            table_shape = slide.shapes.add_table(
                row_count, col_count, Inches(0.6), Inches(cursor_top), Inches(8.8), Inches(table_h)
            )
            tbl = table_shape.table
            for col_idx, header_inlines in enumerate(table_block.headers):
                cell = tbl.cell(0, col_idx)
                p = cell.text_frame.paragraphs[0]
                _render_inlines_pptx(p, _strip_images(header_inlines), bold=True, font_size_pt=14.0)
            for row_idx, row in enumerate(table_block.rows, start=1):
                for col_idx, cell_inlines in enumerate(row):
                    cell = tbl.cell(row_idx, col_idx)
                    p = cell.text_frame.paragraphs[0]
                    _render_inlines_pptx(p, _strip_images(cell_inlines), font_size_pt=13.0)
            cursor_top += table_h + 0.25

        # Render embedded images preserving exact verbatim bytes.
        if images:
            avail_h = max(1.0, 7.0 - cursor_top)
            per_image_h = max(0.8, (avail_h - 0.15 * (len(images) - 1)) / len(images))
            for img in images:
                w_in, h_in = _fit_dimensions_inches(img.width, img.height, 8.4, per_image_h)
                left_in = max(0.6, (10.0 - w_in) / 2.0)
                slide.shapes.add_picture(
                    io.BytesIO(img.data),
                    Inches(left_in),
                    Inches(cursor_top),
                    width=Inches(w_in),
                    height=Inches(h_in),
                )
                cursor_top += h_in + 0.15

    prs.save(candidate)


# --- Public Entrypoint --------------------------------------------------------


def render_markdown_native(
    source_text: str,
    fmt: str,
    candidate,
    *,
    read_embedded_image: Callable[[str], bytes],
    web_link: Callable[[str], bool],
    error_cls: type[Exception] = Exception,
) -> set[str]:
    if fmt not in ('docx', 'pptx'):
        raise error_cls(f'Unsupported Markdown render format: {fmt}')
    blocks, image_hashes = parse_markdown(
        source_text,
        read_embedded_image=read_embedded_image,
        web_link=web_link,
        error_cls=error_cls,
    )
    if fmt == 'docx':
        _render_docx(blocks, candidate)
    else:
        _render_pptx(blocks, candidate)
    return image_hashes
