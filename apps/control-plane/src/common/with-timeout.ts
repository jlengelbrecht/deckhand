/**
 * Reject if `promise` does not settle within `ms` — bounds a hung MCP call so a
 * silent Agent can never hold a request (registration handshake, health poll, or
 * a session spawn) open indefinitely (Story 2.1/2.2).
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err as Error);
      },
    );
  });
}
