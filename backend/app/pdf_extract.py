"""Extract one PDF page in a short-lived child process.

Uploaded PDFs often come from the web. A file that makes the parser loop or
allocate without bound must only cost its child process, never the server.
The child inherits no environment (no publisher key). It is a resource boundary,
not a sandbox: it runs as the same user.

This file is also the child's script, so it imports nothing from the package.
"""
import subprocess
import sys

# A 50 MB PDF needs about 240 MB of address space.
MEMORY_BYTES = 512 * 1024 * 1024
CPU_SECONDS = 15
WALL_SECONDS = 30
# Largest single-page extract. Some exporters attach all images of a deck to every
# page, so one page can be as large as the whole upload (protocol.MAX_PDF_BYTES,
# 50 MB) plus the writer's overhead; the delivery budget bounds the total.
MAX_PAGE_BYTES = 51_000_000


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
    writer = PdfWriter()
    writer.append(reader, pages=[number - 1], import_outline=False)
    output = io.BytesIO()
    writer.write(output)
    if output.tell() > MAX_PAGE_BYTES:
        raise SystemExit(1)
    sys.stdout.buffer.write(output.getbuffer())


if __name__ == '__main__':
    child(int(sys.argv[1]))
