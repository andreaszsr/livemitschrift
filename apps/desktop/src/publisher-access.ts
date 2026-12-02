import { text as t } from './messages.js';

/** Credentials are sent only after choosing an exact HTTPS or loopback origin. */
export function publisherServer(server: string): URL {
    const base=new URL(server);
    const local=['localhost','127.0.0.1','[::1]'].includes(base.hostname);
    if (!(base.protocol==='https:' || (base.protocol==='http:' && local)) || base.username || base.password || base.pathname!=='/' || base.search || base.hash)
        throw new Error(t().useHttps);
    return base;
}
export function publisherKey(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(t().enterKey);
    return key;
}
export function accessError(code: number): string | null {
    if (code===4401) return t().keyInvalid;
    if (code===4403) return t().notebookForeign;
    if (code===4413) return t().quotaReached;
    if (code===4429) return t().tooManyAttempts;
    if (code===4426) return t().httpsRequired;
    if (code===4503) return t().publishingLocked;
    return null;
}

/** Message for an upload the server refuses permanently. */
export function uploadError(status: number, label: string): string {
    if (status===413) return t().uploadTooLarge(label);
    return t().uploadRejected(label, status);
}

/** Read identity of a notebook on the server: SHA-256 of its private publishing secret. */
export async function notebookIdentity(secret: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Remove a notebook from the server (owner or administrator). Unknown notebooks count as removed. */
export async function withdrawFromServer(server: string, key: string, secret: string): Promise<void> {
    const base = publisherServer(server);
    const response = await fetch(new URL(`/api/notebook/${await notebookIdentity(secret)}`, base), {method: 'DELETE', redirect: 'error', headers: {'X-LiveMitschrift-Publisher-Key': publisherKey(key)}});
    if (response.status === 204 || response.status === 404) return;
    if (response.status === 403) throw new Error(t().withdrawForeign);
    if (response.status === 401) throw new Error(t().withdrawKeyInvalid);
    throw new Error(t().withdrawFailed(response.status));
}
