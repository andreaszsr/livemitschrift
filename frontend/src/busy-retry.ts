/**
 * Many students load the same page at once: wait briefly while the server is busy.
 * Returns the last response, whatever its status.
 */
export async function retryWhileBusy(request: () => Promise<Response>, signal?: AbortSignal,
    wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))): Promise<Response> {
    let response = await request();
    for (let attempt = 0; (response.status === 503 || response.status === 429) && attempt < 4; attempt++) {
        await response.body?.cancel();
        await wait(1000 + attempt * 1500 + Math.random() * 1000);
        signal?.throwIfAborted();
        response = await request();
    }
    return response;
}
