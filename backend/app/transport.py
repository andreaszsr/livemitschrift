"""HTTP connections that make no progress are aborted.

Closing a transport waits until the peer has read everything, so a peer that stops
reading would keep its connection forever, whatever the application does.
"""
import asyncio
import fcntl
import struct
import termios

from uvicorn.protocols.http.h11_impl import H11Protocol

PROGRESS_SECONDS = 30.0
PROGRESS_BYTES = 16_384


class ProgressProtocol(H11Protocol):
    """Checked every `PROGRESS_SECONDS`; WebSockets leave this protocol when they upgrade."""
    timer: asyncio.TimerHandle | None = None
    unsent = 0        # unacknowledged bytes at the previous check
    resumed = False   # the buffer was drained since then

    def connection_made(self, transport) -> None:
        super().connection_made(transport)
        self.timer = self.loop.call_later(PROGRESS_SECONDS, self.check_progress)

    def connection_lost(self, exc) -> None:
        if self.timer:
            self.timer.cancel()
        super().connection_lost(exc)

    def resume_writing(self) -> None:
        self.resumed = True
        super().resume_writing()

    def pending(self) -> int:
        """Bytes the peer has not acknowledged. The kernel's share matters: it can be
        megabytes, and the write buffer only shrinks in bursts of that size."""
        size = self.transport.get_write_buffer_size()
        try:
            return size + struct.unpack('i', fcntl.ioctl(self.transport.get_extra_info('socket').fileno(), termios.TIOCOUTQ, b'\0' * 4))[0]
        except OSError:
            return size  # not supported for sockets on this platform

    def check_progress(self) -> None:
        if self.transport.get_protocol() is not self:
            return
        unsent = self.pending()
        stalled = bool(self.unsent and unsent and not self.resumed and self.unsent - unsent < min(PROGRESS_BYTES, self.unsent))
        # `cycle` exists from the first complete request header on.
        if stalled or self.cycle is None:
            self.transport.abort()
            return
        self.unsent, self.resumed = unsent, False
        self.timer = self.loop.call_later(PROGRESS_SECONDS, self.check_progress)
