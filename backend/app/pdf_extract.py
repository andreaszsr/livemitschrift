"""Extract one PDF page in a short-lived child process.

Uploaded PDFs often come from the web. A file that makes the parser loop or
allocate without bound must only cost its child process, never the server.
The child inherits no environment (no publisher key). It is a resource boundary,
not a sandbox: it runs as the same user.

This file is also the child's script, so it imports nothing from the package.
"""
import re
import subprocess
import sys

# A 50 MB PDF needs about 240 MB of address space.
MEMORY_BYTES = 512 * 1024 * 1024
CPU_SECONDS = 15
WALL_SECONDS = 30
# Largest single-page extract, after removing unused shared resources.
MAX_PAGE_BYTES = 25_000_000


class ExtractionFailed(Exception):
    """The page cannot be extracted within the limits; retrying will not help."""


def extract_page(data: bytes, number: int) -> bytes:
    """One-page PDF for the 1-based page `number` (blocking; call in a thread)."""
    try:
        result = subprocess.run([sys.executable, '-I', '-B', __file__, str(number)], input=data, env={},
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=WALL_SECONDS)
    except subprocess.TimeoutExpired as error:
        raise ExtractionFailed('PDF page extraction timed out.') from error
    if result.returncode != 0 or not result.stdout.startswith(b'%PDF-') or len(result.stdout) > MAX_PAGE_BYTES:
        raise ExtractionFailed('PDF page cannot be extracted.')
    return result.stdout


NAME = re.compile(rb'/([^\x00\t\n\x0c\r ()<>\[\]{}/%]*)')


def names_in(content: bytes) -> set[str]:
    """Every name token. May find too many (strings, inline images), never too few."""
    return {'/' + re.sub(rb'#([0-9a-fA-F]{2})', lambda code: bytes([int(code[1], 16)]), name).decode('latin1')
            for name in NAME.findall(content)}


def drop_unused_xobjects(page) -> None:
    """Some exporters share one resource dictionary between all pages, so that every
    single-page extract would carry all images of the document.

    Does nothing when other content could use the page's resources implicitly.
    """
    from pypdf.generic import DictionaryObject, NameObject
    resources = page['/Resources'].get_object()
    xobjects = resources['/XObject'].get_object()
    if any('/AP' in note.get_object() for note in page.get('/Annots') or []):
        return
    for font in (resources.get('/Font') or {}).values():
        font = font.get_object()
        if font.get('/Subtype') == '/Type3' and '/Resources' not in font:
            return
    for state in (resources.get('/ExtGState') or {}).values():
        mask = state.get_object().get('/SMask')
        mask = mask.get_object() if mask is not None else None
        if isinstance(mask, DictionaryObject) and '/Resources' not in mask['/G'].get_object():
            return
    for pattern in (resources.get('/Pattern') or {}).values():
        pattern = pattern.get_object()
        if pattern.get('/PatternType') == 1 and '/Resources' not in pattern:
            return
    contents = page.get_contents()
    pending = names_in(contents.get_data()) & xobjects.keys() if contents is not None else set()
    kept: set[str] = set()
    while pending:
        name = pending.pop()
        kept.add(name)
        form = xobjects[name].get_object()
        if form.get('/Subtype') == '/Form' and '/Resources' not in form:  # uses the page's resources
            pending |= (names_in(form.get_data()) & xobjects.keys()) - kept
    pruned = DictionaryObject(resources)
    pruned[NameObject('/XObject')] = DictionaryObject({key: xobjects.raw_get(key) for key in xobjects if key in kept})
    page[NameObject('/Resources')] = pruned


def child(number: int) -> None:
    import contextlib
    import io
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
    if sys.platform == 'linux':  # macOS (development) has neither
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY_BYTES, MEMORY_BYTES))
        # If the container runs out of memory, this child goes first.
        with contextlib.suppress(OSError):  # a preference; some hosts refuse it
            with open('/proc/self/oom_score_adj', 'w') as handle:
                handle.write('1000')
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(io.BytesIO(sys.stdin.buffer.read()))
    if not 1 <= number <= len(reader.pages):
        raise SystemExit(1)
    try:
        drop_unused_xobjects(reader.pages[number - 1])
    except Exception:
        pass  # only an optimisation: unusual documents keep all their resources
    writer = PdfWriter()
    writer.append(reader, pages=[number - 1], import_outline=False)
    output = io.BytesIO()
    writer.write(output)
    if output.tell() > MAX_PAGE_BYTES:
        raise SystemExit(1)
    sys.stdout.buffer.write(output.getbuffer())


if __name__ == '__main__':
    child(int(sys.argv[1]))
