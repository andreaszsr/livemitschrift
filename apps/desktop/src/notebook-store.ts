import { invoke } from "@tauri-apps/api/core";
import type { Grid, Notebook, PageEdit, PdfBackground, TopicArrangement } from "@livemitschrift/core";
export interface Library {
    notebooks: {
        id: string;
        title: string;
    }[];
    preferences: Record<string, string>;
    syncTargets?: {notebookId:string;server:string}[];
}
export interface NotebookLoad {
    notebook: Notebook;
    secret: string;
}
export const loadLibrary = (): Promise<Library> => invoke("load_library");
export const loadNotebook = (notebookId: string): Promise<NotebookLoad> => invoke("load_notebook", { notebookId });
export const createNotebook = (title: string): Promise<string> => invoke("create_notebook", { title });
export const createTopic = (notebookId: string, title: string, backgrounds: (PdfBackground | null)[]): Promise<string> => invoke("create_topic", { notebookId, title, backgrounds });
export const insertBlankPage = (afterPageId: string): Promise<string> => invoke("insert_blank_page", { afterPageId });
export const editPage = (edit: PageEdit): Promise<void> => invoke("edit_page", { edit });
export const setPreference = (key: string, value: string): Promise<void> => invoke("set_preference", { key, value });

export const renameItem = (notebookId:string,itemId:string,title:string):Promise<void> => invoke('rename_item',{notebookId,itemId,title});
export const reorderItems = (notebookId:string|null,ids:string[]):Promise<void> => invoke('reorder_items',{notebookId,ids});
/** Grid of the notebook, a topic or a page; null removes it, so the next level applies. */
export const setGrid = (notebookId:string,itemId:string,grid:Grid|null):Promise<void> => invoke('set_grid',{notebookId,itemId,grid});
export const createFolder = (notebookId:string,title:string):Promise<string> => invoke('create_folder',{notebookId,title});
/** Deletes the folder and every topic in it; a notebook left without topics gets a blank one. */
export const deleteFolder = (notebookId:string,folderId:string):Promise<void> => invoke('delete_folder',{notebookId,folderId});
export const arrangeTopics = (notebookId:string,arrangement:TopicArrangement):Promise<void> => invoke('arrange_topics',{notebookId,...arrangement});
/** Deletes all given topics in one step. If none is left, the notebook gets a new blank one. */
export const deleteTopics = (notebookId:string,topicIds:string[]):Promise<void> => invoke('delete_topics',{notebookId,topicIds});
export const deleteNotebook = (notebookId:string):Promise<void> => invoke('delete_notebook',{notebookId});
export const syncStatus = (notebookId:string):Promise<{sequence:number;head:string;firstPending:number|null}> => invoke('sync_status',{notebookId});
export const syncCheckpoint = (notebookId:string):Promise<{sequence:number;head:string;notebook:Notebook;pending:number}> => invoke('sync_checkpoint',{notebookId});
export const outgoingChanges = (notebookId:string,after:number):Promise<{sequence:number;head:string;change:unknown}[]> => invoke('outgoing_changes',{notebookId,after});
export const acknowledgeChanges = (notebookId:string,sequence:number):Promise<void> => invoke('acknowledge_changes',{notebookId,sequence});
export const syncTarget = (notebookId:string,server:string,enabled:boolean):Promise<void> => invoke('sync_target',{notebookId,server,enabled});
export const chooseExportFolder = (current:string|null, title:string):Promise<string|null> => invoke('choose_export_folder',{current,title});
/** Write a PDF into the export folder; "exists" means nothing was written because `replace` is false. */
export function exportPdfToFolder(folder:string, name:string, replace:boolean, pdf:Uint8Array):Promise<'saved'|'exists'> {
    const header = new TextEncoder().encode(JSON.stringify({folder, name, replace}));
    const body = new Uint8Array(4 + header.length + pdf.length);
    new DataView(body.buffer).setUint32(0, header.length);
    body.set(header, 4); body.set(pdf, 4 + header.length);
    return invoke('export_pdf_to_folder', body);
}
export const backupNotebook = (notebookId:string):Promise<boolean> => invoke('backup_notebook',{notebookId});
export const restoreNotebook = (bytes:Uint8Array):Promise<string> => invoke('restore_notebook',bytes);

/** `stored` is false if the system keychain lost the entry while it was replaced. */
export const loadPublisherKey = (server:string,interactive=false):Promise<{key:string|null;stored:boolean}> => invoke('load_publisher_key',{server,interactive});
export const savePublisherKey = (server:string,key:string):Promise<void> => invoke('save_publisher_key',{server,key});
export const forgetPublisherKey = (server:string):Promise<void> => invoke('forget_publisher_key',{server});
