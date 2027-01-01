/**
 * Hilo de prueba (nunca en el producto): al recibir `decode` reserva memoria en bloques de 1 MiB hasta un total
 * acotado (`ALLOC_TOTAL_MB`), muy por encima del montón pequeño que le fija la sonda y muy por debajo de la memoria de
 * la máquina. Si V8 aplica el límite, el hilo muere con `ERR_WORKER_OUT_OF_MEMORY` antes de terminar; si llega al
 * final responde `plan` vacío y la sonda lo anota como límite no aplicado.
 */
import { parentPort, workerData } from "node:worker_threads";
import { SNAPSHOT_WORKER_TAG } from "../../src/server/web/decoderProtocol.ts";

export const ALLOC_TOTAL_MB = 256;

if (parentPort && workerData === SNAPSHOT_WORKER_TAG) {
  const port = parentPort;
  port.on("message", (msg: { type?: string }) => {
    if (msg?.type !== "decode") return;
    const keep: number[][] = [];
    for (let mb = 0; mb < ALLOC_TOTAL_MB; mb++) {
      // Objetos del montón de V8 (no `ArrayBuffer`, que vive fuera del montón viejo).
      const block = new Array<number>(131_072);
      for (let i = 0; i < block.length; i++) block[i] = i + mb + 0.5;
      keep.push(block);
    }
    port.postMessage({ type: "plan", targets: { svg: [], topLayer: [], select: [keep.length] } });
  });
}
