/**
 * Giving up on a promise that may never settle.
 *
 * @module
 */

/**
 * `promise`, or a rejection saying `message` if it hasn't settled within
 * `ms`: for browser promises that can hang forever, like
 * `navigator.serviceWorker.ready` while no worker manages to install
 */
export const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};
