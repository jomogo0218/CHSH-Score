/** 上傳／用量等長請求預設逾時（毫秒） */
export const DEFAULT_FETCH_TIMEOUT_MS = 45_000;
export const USAGE_FETCH_TIMEOUT_MS = 25_000;

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal, ...rest } = init;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();

  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(input, { ...rest, signal: ctrl.signal });
  } catch (err) {
    if (ctrl.signal.aborted && !signal?.aborted) {
      throw new Error("連線逾時，請稍候再試或檢查網路");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
