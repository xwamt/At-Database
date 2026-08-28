/**
 * Decides whether a host response should be applied (TASK-SQL-13). Responses
 * carry back the requestId the webview attached; a response whose id no
 * longer matches the latest issued id belongs to an outdated request and must
 * be dropped so a slow old response cannot overwrite a newer one.
 */
export function shouldAcceptResponse(
  latest: string | null,
  incoming: string | undefined
): boolean {
  if (incoming === undefined) {
    // Older hosts do not echo a requestId; accept for compatibility.
    return true;
  }
  return incoming === latest;
}
