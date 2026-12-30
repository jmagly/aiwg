// Observe exact durable writes within one host operation, isolated across async callers.
import { AsyncLocalStorage } from 'node:async_hooks';

const observer = new AsyncLocalStorage<(filename: string) => Promise<void>>();
export function withWrittenFileObserver<T>(observe: (filename: string) => Promise<void>, work: () => Promise<T>): Promise<T> {
  return observer.run(observe, work);
}
export async function observeWrittenFile(filename: string): Promise<void> {
  await observer.getStore()?.(filename);
}
