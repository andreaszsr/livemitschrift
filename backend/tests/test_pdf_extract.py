"""Isolated PDF extraction and the bounds of PDF delivery."""
import asyncio
import io

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, NameObject, StreamObject

from app import pdf_extract
from app.budget import BudgetedResponse, ByteBudget, RecentFailures, SharedBodies


def document(pages=2):
    writer = PdfWriter()
    for number in range(pages):
        writer.add_blank_page(width=100 + number, height=200)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def test_child_returns_exactly_the_requested_page():
    page, = PdfReader(io.BytesIO(pdf_extract.extract_page(document(), 2))).pages
    assert abs(float(page.mediabox.width) - 101) <= 1e-6


@pytest.mark.parametrize(('data', 'number'), [(b'%PDF-broken', 1), (b'', 1), (document(), 0), (document(), 3)])
def test_invalid_documents_and_pages_fail(data, number):
    with pytest.raises(pdf_extract.ExtractionFailed):
        pdf_extract.extract_page(data, number)


@pytest.mark.parametrize(('limit', 'value'), [('WALL_SECONDS', .001), ('MAX_PAGE_BYTES', 100)])
def test_time_and_size_limits(monkeypatch, limit, value):
    monkeypatch.setattr(pdf_extract, limit, value)
    with pytest.raises(pdf_extract.ExtractionFailed):
        pdf_extract.extract_page(document(), 1)


def shared_resources(form_without_resources=False):
    """Two pages share one dictionary with a large image each; page 1 may draw through a form."""
    writer = PdfWriter()
    shared = DictionaryObject()
    for name, filling in (('/A', b'a'), ('/B#1', b'b')):
        image = StreamObject()
        image.set_data(filling * 50_000)
        image.update({NameObject('/Subtype'): NameObject('/Image')})
        shared[NameObject(name)] = writer._add_object(image)
    form = StreamObject()
    form.set_data(b'/A Do')
    form.update({NameObject('/Subtype'): NameObject('/Form')})
    if not form_without_resources:
        form[NameObject('/Resources')] = DictionaryObject()
    shared[NameObject('/F')] = writer._add_object(form)
    resources = writer._add_object(DictionaryObject({NameObject('/XObject'): shared}))
    for content in (b'q /F Do Q', b'q /B#231 % comment\nDo Q'):
        page = writer.add_blank_page(100, 100)
        stream = StreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        page[NameObject('/Resources')] = resources
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


@pytest.mark.parametrize(('form', 'number', 'kept'), [
    (False, 1, {'/F'}), (True, 1, {'/F', '/A'}), (False, 2, {'/B#1'}), (True, 2, {'/B#1'})])
def test_only_resources_the_page_can_use_are_kept(form, number, kept):
    page, = PdfReader(io.BytesIO(pdf_extract.extract_page(shared_resources(form), number))).pages
    assert set(page['/Resources']['/XObject']) == kept


def test_documents_with_implicit_resource_users_are_left_complete():
    reader = PdfReader(io.BytesIO(shared_resources()))
    page = reader.pages[0]
    page['/Resources'][NameObject('/Font')] = DictionaryObject({NameObject('/T3'): DictionaryObject({NameObject('/Subtype'): NameObject('/Type3')})})
    pdf_extract.drop_unused_xobjects(page)
    assert set(page['/Resources']['/XObject']) == {'/A', '/B#1', '/F'}


def test_child_does_not_inherit_the_publisher_key(monkeypatch):
    monkeypatch.setenv('LIVEMITSCHRIFT_PUBLISHER_KEY', 'd' * 64)
    seen = {}
    run = pdf_extract.subprocess.run
    monkeypatch.setattr(pdf_extract.subprocess, 'run', lambda *args, **options: seen.update(options) or run(*args, **options))
    pdf_extract.extract_page(document(), 1)
    assert seen['env'] == {}


def test_budget_waits_for_released_bytes_and_survives_cancelled_waiters():
    async def scenario():
        budget = ByteBudget(10)
        await budget.acquire(8)
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(budget.acquire(3), .05)
        waiting = asyncio.create_task(budget.acquire(3))
        await asyncio.sleep(0)
        assert not waiting.done()
        await budget.release(8)
        await waiting
        assert budget.free == 7
    asyncio.run(scenario())


@pytest.mark.parametrize('outcome', ['sent', 'aborted', 'slow'])
def test_response_always_returns_its_bytes(outcome):
    async def scenario():
        budget = ByteBudget(10)
        await budget.acquire(4)

        async def send(message):
            if outcome == 'aborted':
                raise OSError('disconnected')
            if outcome == 'slow':
                await asyncio.sleep(10)

        response = BudgetedResponse(b'data', lambda: budget.release(4), seconds=.05)
        try:
            await response({'type': 'http'}, None, send)
        except OSError:
            assert outcome == 'aborted'
        assert budget.free == 10
    asyncio.run(scenario())


def test_concurrent_deliveries_share_one_copy_charged_once():
    async def scenario():
        budget, calls = ByteBudget(10), []
        bodies = SharedBodies(budget, wait_seconds=.05)

        async def load():
            calls.append(1)
            await asyncio.sleep(.01)
            return b'x' * 8

        results = await asyncio.gather(*(bodies.acquire('page', 8, load) for _ in range(50)))
        assert len(calls) == 1 and budget.free == 2 and all(result is results[0] for result in results)
        with pytest.raises(TimeoutError):
            await bodies.acquire('other', 8, load)
        for _ in range(49):
            await bodies.release('page')
        assert budget.free == 2  # the last delivery still holds it
        await bodies.release('page')
        assert budget.free == 10 and not bodies.bodies
    asyncio.run(scenario())


def test_failed_and_cancelled_loads_return_their_bytes():
    async def scenario():
        budget = ByteBudget(10)
        bodies = SharedBodies(budget)

        async def failing():
            raise ValueError

        with pytest.raises(ValueError):
            await bodies.acquire('page', 8, failing)
        assert budget.free == 10 and not bodies.bodies

        async def slow():
            await asyncio.sleep(.05)
            return b'data'

        reader = asyncio.create_task(bodies.acquire('page', 8, slow))
        await asyncio.sleep(.01)
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        await asyncio.sleep(.1)
        assert budget.free == 10 and not bodies.bodies
    asyncio.run(scenario())


def test_failures_expire_and_are_bounded():
    failures = RecentFailures(seconds=600, limit=2)
    for key in 'abc':
        failures.add(key)
    assert [key in failures for key in 'abc'] == [False, True, True]
    expired = RecentFailures(seconds=-1)
    expired.add('a')
    assert 'a' not in expired
