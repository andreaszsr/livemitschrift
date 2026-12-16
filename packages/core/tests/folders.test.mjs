import test from 'node:test';
import assert from 'node:assert/strict';
import { folderOf, moveFolder, moveTopic, moveTopics, notebookStructure, topicGroups, validNotebookSnapshot } from '../dist/index.js';

const topic = (id, folder) => ({id, title: id, ...(folder ? {folder} : {}), pages: [{id: `${id}-page`, title: 'Seite 1', width: 1200, height: 1600, background: null, strokes: [], nextOrder: 0}]});
const notebook = () => ({id: 'book', title: 'Analysis', folders: [{id: 'f1', title: 'Teil 1'}, {id: 'f2', title: 'Teil 2'}], topics: [topic('a', 'f1'), topic('b', 'f1'), topic('c'), topic('d')]});
const places = result => result.topics.map(item => `${item.folder ?? '-'}:${item.id}`);

test('folders come first, empty folders stay visible and top-level topics follow', () => {
  assert.deepEqual(topicGroups(notebook()).map(group => [group.folder?.title ?? null, group.topics.map(item => item.id)]), [['Teil 1', ['a', 'b']], ['Teil 2', []], [null, ['c', 'd']]]);
  assert.deepEqual(topicGroups({id: 'x', title: 'x', topics: [topic('a')]}).map(group => group.folder), [null]);
  assert.equal(folderOf(notebook(), 'b-page'), 'f1'); assert.equal(folderOf(notebook(), 'c-page'), null);
});

test('topics move into folders, between them, within them and back to the top level', () => {
  assert.deepEqual(places(moveTopic(notebook(), 'c', 'f2')), ['f1:a', 'f1:b', 'f2:c', '-:d']);
  assert.deepEqual(places(moveTopic(notebook(), 'a', 'f2')), ['f1:b', 'f2:a', '-:c', '-:d']);
  assert.deepEqual(places(moveTopic(notebook(), 'b', 'f1', 'a')), ['f1:b', 'f1:a', '-:c', '-:d']);
  assert.deepEqual(places(moveTopic(notebook(), 'a', null, 'd')), ['f1:b', '-:c', '-:a', '-:d']);
  assert.deepEqual(places(moveTopic(notebook(), 'a', null)), ['f1:b', '-:c', '-:d', '-:a']);
  assert.throws(() => moveTopic(notebook(), 'a', 'missing'));
});

test('several topics move together in display order, also onto one of themselves', () => {
  assert.deepEqual(places(moveTopics(notebook(), ['d', 'a'], 'f2')), ['f1:b', 'f2:a', 'f2:d', '-:c']);
  assert.deepEqual(places(moveTopics(notebook(), ['a', 'b'], null, 'c')), ['-:a', '-:b', '-:c', '-:d']);
  assert.deepEqual(places(moveTopics(notebook(), ['a', 'c'], null, 'c')), ['f1:b', '-:a', '-:c', '-:d']);
  assert.throws(() => moveTopics(notebook(), ['a', 'missing'], null));
  assert.throws(() => moveTopics(notebook(), [], null));
});

test('folders change places with their topics and stop at the ends', () => {
  const moved = moveFolder(notebook(), 'f2', -1);
  assert.deepEqual(moved.folders, ['f2', 'f1']); assert.deepEqual(places(moved), ['f1:a', 'f1:b', '-:c', '-:d']);
  assert.deepEqual(moveFolder(notebook(), 'f2', 1).folders, ['f1', 'f2']);
});

test('snapshots with folders are validated and structures keep them', () => {
  const snapshot = change => { const book = notebook(); change?.(book); return {type: 'notebook', notebook: book, position: {pageId: 'a-page', y: 0}}; };
  assert.equal(validNotebookSnapshot(snapshot()), true);
  assert.equal(validNotebookSnapshot(snapshot(book => { delete book.folders; })), false, 'unknown folder');
  assert.equal(validNotebookSnapshot(snapshot(book => { book.folders[1].id = 'f1'; })), false, 'duplicate');
  assert.equal(validNotebookSnapshot(snapshot(book => { book.folders[0].title = ' '; })), false);
  assert.equal(validNotebookSnapshot(snapshot(book => { book.topics[0].folder = null; })), false);
  assert.deepEqual(notebookStructure(notebook()).folders, notebook().folders);
});
