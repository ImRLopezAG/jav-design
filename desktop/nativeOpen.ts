/**
 * Abrir `.jav` del sistema (fase B): Electron elige la ruta (diálogo, Finder, argumentos) y el servidor la lee e importa
 * por el canal IPC privado con su hijo (`src/server/nativeFileReader.ts`). Igual con Node (producción) y con Bun
 * (Nightly): `process.send`/`message` funcionan entre Electron y un hijo de Bun compilado.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

const Reply = z.discriminatedUnion("ok", [
  z.strictObject({ type: z.literal("jav:native-open-result"), ref: z.uuid(), ok: z.literal(true), id: z.string().max(256), dropped: z.array(z.string().max(512)).max(10_000) }),
  z.strictObject({ type: z.literal("jav:native-open-result"), ref: z.uuid(), ok: z.literal(false), error: z.string().max(500) }),
]);

interface Child {
  connected: boolean;
  send(message: unknown, callback: (error: Error | null) => void): boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: () => void): unknown;
}

export function createNativeOpenClient(child: Child, timeoutMs = 30_000) {
  const pending = new Map<string, { resolve(v: { id: string; dropped: string[] }): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const fail = (ref: string, error: Error) => {
    const entry = pending.get(ref);
    if (!entry) return;
    pending.delete(ref); clearTimeout(entry.timer); entry.reject(error);
  };
  child.on("message", (message: unknown) => {
    const reply = Reply.safeParse(message);
    if (!reply.success) return;
    const entry = pending.get(reply.data.ref);
    if (!entry) return;
    pending.delete(reply.data.ref); clearTimeout(entry.timer);
    if (reply.data.ok) entry.resolve({ id: reply.data.id, dropped: reply.data.dropped });
    else entry.reject(new Error(reply.data.error));
  });
  child.on("exit", () => { for (const ref of [...pending.keys()]) fail(ref, new Error("el servidor se detuvo")); });
  return function open(path: string, importCopy = false): Promise<{ id: string; dropped: string[] }> {
    return new Promise((resolve, reject) => {
      if (!child.connected) return reject(new Error("el servidor no está conectado"));
      const ref = randomUUID();
      pending.set(ref, { resolve, reject, timer: setTimeout(() => fail(ref, new Error("el servidor no respondió")), timeoutMs) });
      try { child.send({ type: "jav:native-open", ref, path, ...(importCopy ? { importCopy } : {}) }, (error) => { if (error) fail(ref, error); }); }
      catch (error) { fail(ref, error instanceof Error ? error : new Error(String(error))); }
    });
  };
}
