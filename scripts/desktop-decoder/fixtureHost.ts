/** Entrada de prueba del anfitrión: mismo código que el de producción con el hilo de asignación y un montón pequeño. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runDecoderHost } from "../../desktop/decoderHost.ts";
import { SNAPSHOT_WORKER_TAG } from "../../src/server/web/decoderProtocol.ts";

export const FIXTURE_LIMITS = { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4, stackSizeMb: 4 } as const;

runDecoderHost({ workerUrl: pathToFileURL(join(__dirname, "allocFixture.mjs")), resourceLimits: { ...FIXTURE_LIMITS }, workerData: SNAPSHOT_WORKER_TAG });
