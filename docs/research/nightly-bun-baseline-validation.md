# Electron + Bun Nightly: validación de la base

31 de diciembre de 2026, Mac Studio arm64. Base exacta
`4885001c9e343cbb3a9a2af99270fe3f4c84e01a`, sin cambios de producto.
Node 26.1.0, dependencias del lockfile instaladas con `npm ci --offline
--ignore-scripts --no-audit --no-fund`. Electron se preparó después con su
instalador local. Bun instalado: 1.5.0; estos resultados son de **Node**.

| Comprobación | Resultado |
| --- | --- |
| `npm run typecheck` | Pasa |
| `npm run build` | Pasa |
| `scripts/check-bundle.ts` | Pasa todos los topes D5 |
| `npm run lint` | Pasa: 0 errores, 163 advertencias |
| `npm run factory:eval` | 14/14 |
| Pruebas MCP/registro/canales seleccionadas | 19/19 |
| Smoke del paquete Nightly de referencia | Pasa, salida 0; cierre/reapertura y 0 procesos huérfanos |
| `npm test` con Chrome explícito | 7.322 pruebas, 7.319 pasan, 3 fallan, 0 omitidas; 149,74 s |

Chrome: `~/.cache/jav-cft/chrome/mac_arm-159.0.8154.112/chrome-mac-arm64/Google
Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, pasado mediante
`CHROME_PATH`. Logs locales en `.factory/nightly-bun/base-*.log`.

Fallos observados directamente en esta base:

- `tests/scripts/webCapture/fixtureServer.test.ts:225`: «cierra limpio:
  idempotente y sin aceptar más conexiones»; el predicado de rechazo no acepta
  `socket hang up`.
- `tests/server/agents/spawnSecurity.test.ts:302`: «Host/Origin/x-jav-client en
  /api/rpc»; `ECONNRESET` (`socket hang up`).
- `tests/server/agents/teamRuntime.test.ts:226`: «cinco turnos simultáneos»;
  agotó el plazo global y devolvió `stopped` en lugar de `completed`.

La suite terminó por sí sola. No se declara verde ni se deduce la causa de esos
fallos. Una coincidencia posterior debe compararse con estos diagnósticos.
Build, lint y otras comprobaciones coincidieron parcialmente con esta corrida;
no es una medición de rendimiento.

Paquete de referencia ya existente, no instalado ni modificado:
`<workspace>/.factory/electrobun-baseline/4885001c9e343cbb3a9a2af99270fe3f4c84e01a/Jav Design Nightly.app`.
Su manifiesto declara el commit exacto, `dirty: false`, Electron 44.10.0 y buildId
`e6587c0e89a34751dabbcb7597d888ecf51c3c1bacc4d1e0646e57d65b128fb1`.
La lectura del manifiesto no sustituye la comprobación de los hashes del paquete
antes de medirlo. No hay todavía cifras nuevas de rendimiento del candidato.

`scripts/smoke-desktop-packaged.ts --channel nightly --app <paquete de referencia>`
completó apertura de archivos, segunda instancia, exportes PNG/HTML/React por el
editor y MCP, lectura MCP administrada, descarga de snapshot, guardado al cerrar,
reapertura en Inicio y miniaturas nativas. Perfil y documentos temporales; sin
agente de proveedor real. Log: `.factory/nightly-bun/base-packaged-smoke.log`.
