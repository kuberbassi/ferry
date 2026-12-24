/// <reference lib="webworker" />

type WorkerRequest =
  | { id: number; type: 'open'; dirName: string; fileName: string }
  | { id: number; type: 'write'; buffer: ArrayBuffer }
  | { id: number; type: 'close' }
  | { id: number; type: 'abort' };

type WorkerResponse =
  | { id: number; ok: true; written?: number }
  | { id: number; ok: false; errorName: string; errorMessage: string };

interface SyncAccessHandle {
  write(buffer: ArrayBufferView | ArrayBuffer, options?: { at?: number }): number;
  flush(): void;
  close(): void;
  getSize(): number;
}

let activeHandle: SyncAccessHandle | null = null;
let activeDir: FileSystemDirectoryHandle | null = null;
let activeFileName: string | null = null;
let writeOffset = 0;

function reply(msg: WorkerResponse) {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'open') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(req.dirName, { create: true });
      const fileHandle = await dir.getFileHandle(req.fileName, { create: true });
      const createSync = (
        fileHandle as unknown as { createSyncAccessHandle?: () => Promise<SyncAccessHandle> }
      ).createSyncAccessHandle;
      if (typeof createSync !== 'function') {
        await dir.removeEntry(req.fileName).catch(() => {});
        reply({
          id: req.id,
          ok: false,
          errorName: 'NotSupportedError',
          errorMessage: 'createSyncAccessHandle not supported',
        });
        return;
      }
      activeHandle = await createSync.call(fileHandle);
      activeDir = dir;
      activeFileName = req.fileName;
      writeOffset = 0;
      reply({ id: req.id, ok: true });
    } else if (req.type === 'write') {
      if (!activeHandle) {
        reply({
          id: req.id,
          ok: false,
          errorName: 'InvalidStateError',
          errorMessage: 'OPFS handle not open',
        });
        return;
      }
      const bytes = new Uint8Array(req.buffer);
      const written = activeHandle.write(bytes, { at: writeOffset });
      writeOffset += written;
      reply({ id: req.id, ok: true, written });
    } else if (req.type === 'close') {
      if (activeHandle) {
        activeHandle.flush();
        activeHandle.close();
        activeHandle = null;
      }
      reply({ id: req.id, ok: true, written: writeOffset });
    } else if (req.type === 'abort') {
      if (activeHandle) {
        try {
          activeHandle.close();
        } catch {
          // Ignore close failure on abort
        }
        activeHandle = null;
      }
      if (activeDir && activeFileName) {
        await activeDir.removeEntry(activeFileName).catch(() => {});
      }
      activeDir = null;
      activeFileName = null;
      writeOffset = 0;
      reply({ id: req.id, ok: true });
    }
  } catch (err) {
    const e = err as { name?: string; message?: string };
    reply({
      id: req.id,
      ok: false,
      errorName: e?.name || 'Error',
      errorMessage: e?.message || 'OPFS worker operation failed',
    });
  }
};
