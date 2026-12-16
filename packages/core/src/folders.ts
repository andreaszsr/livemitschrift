import { record, validIdentity, validTitle } from './notebook.js';
import type { Notebook, Topic } from './notebook.js';

/** One folder level; topics without a folder belong to the top level. */
export const MAX_FOLDERS = 200;
export interface Folder { id: string; title: string }
export interface TopicGroup { folder: Folder | null; topics: Topic[] }
/** Complete order of folders and topics; storage replaces both in one step. */
export interface TopicArrangement { folders: string[]; topics: { id: string; folder: string | null }[] }

/** Display order shared by the editor and the reader view: folders first, then top-level topics. */
export function topicGroups(notebook: Notebook): TopicGroup[] {
  return [...(notebook.folders ?? []), null].map(folder => ({ folder, topics: notebook.topics.filter(topic => (topic.folder ?? null) === (folder?.id ?? null)) }));
}

export function folderOf(notebook: Notebook, pageId: string | undefined): string | null {
  return notebook.topics.find(topic => topic.pages.some(page => page.id === pageId))?.folder ?? null;
}

function arrangement(groups: TopicGroup[]): TopicArrangement {
  return { folders: groups.flatMap(group => group.folder ? [group.folder.id] : []),
    topics: groups.flatMap(group => group.topics.map(topic => ({ id: topic.id, folder: group.folder?.id ?? null }))) };
}

/** Move a topic into `folder` (null: top level), before another topic there or to the end. */
export function moveTopic(notebook: Notebook, id: string, folder: string | null, before: string | null = null): TopicArrangement {
  return moveTopics(notebook, [id], folder, before);
}

/** Move several topics together; they keep their display order. */
export function moveTopics(notebook: Notebook, ids: readonly string[], folder: string | null, before: string | null = null): TopicArrangement {
  const groups = topicGroups(notebook), moving = new Set(ids), topics = groups.flatMap(group => group.topics).filter(topic => moving.has(topic.id));
  if (!topics.length || topics.length !== moving.size) throw new Error('Unknown topic.');
  const target = groups.find(group => (group.folder?.id ?? null) === folder);
  if (!target) throw new Error('Unknown folder.');
  // The topic at the drop position may move itself; the next one that stays marks the place then.
  const from = target.topics.findIndex(topic => topic.id === before);
  const next = from < 0 ? undefined : target.topics.slice(from).find(topic => !moving.has(topic.id));
  for (const group of groups) group.topics = group.topics.filter(topic => !moving.has(topic.id));
  target.topics.splice(next ? target.topics.indexOf(next) : target.topics.length, 0, ...topics);
  return arrangement(groups);
}

/** Swap a folder with its neighbour; its topics move along. */
export function moveFolder(notebook: Notebook, id: string, step: -1 | 1): TopicArrangement {
  const groups = topicGroups(notebook), from = groups.findIndex(group => group.folder?.id === id), to = from + step;
  // The last group is the top level and stays there.
  if (from >= 0 && to >= 0 && to < groups.length - 1) [groups[from], groups[to]] = [groups[to]!, groups[from]!];
  return arrangement(groups);
}

/** Folder identities are unique and every topic refers to an existing folder. */
export function validFolders(value: unknown, topics: unknown[]): boolean {
  if (value !== undefined && (!Array.isArray(value) || value.length > MAX_FOLDERS)) return false;
  const ids = new Set<unknown>();
  for (const folder of (value ?? []) as unknown[]) {
    if (!record(folder) || !validIdentity(folder.id) || !validTitle(folder.title) || ids.has(folder.id)) return false;
    ids.add(folder.id);
  }
  return topics.every(topic => record(topic) && (topic.folder === undefined || ids.has(topic.folder)));
}
