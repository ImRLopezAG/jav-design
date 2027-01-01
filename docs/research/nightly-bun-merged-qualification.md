# Calificación tras integrar d6b20087

2027-01-01, macOS arm64. Estado: **IPC de salida, paquetes y MCP comprobados; comparación de app y cierre final bloqueados por la visibilidad**. No se ha hecho push, PR ni instalación.

La correspondencia entre los SHA locales de los recibos y la historia publicable está en `nightly-bun-publication-provenance.md`. Los recibos y firmas originales se conservan sin modificar.

## Fuente y paquetes

Se obtuvo del fork y verificó `d6b20087ccae943e0864cf25760df8daac69e19d`. La integración normal, sin rebase, es `088e5cf1bb74b424dcb707404b40ff0812985e6d`. Los cambios de escritorio ya estaban presentes mediante `143e4f35`; esta integración añadió los cambios mínimos del lienzo. Los arneses posteriores quedan en `aacd3871c8601644ee7eb829023f6465ea20a0d1`, commit limpio de los paquetes comprobados.

Paquetes conservados en `.factory/nightly-bun-final/packages/merged-aacd3871-current-editor/{node,bun}/Jav Design Nightly.app`. Comparten sourceHash `ff0659e7226c6e77e3b834e89de0840808e3e4e6688c5dd610f1f3f61fa96d01` y renderer `9fa46d5fcff75c649ba53105a580529895eba4afb54735c9541d3486107e7c1b`. Este último coincide también con `dist/` construido desde la base exacta `d6b20087`; el lienzo no cuenta como una ganancia de Bun. `merged-checks/artifact-match.json` conserva esa comprobación.

- Node buildId: `266eae9c49f1b00eb731f797839eaa72b0791b5cb03b67ec14ba93e3b00ae266`.
- Bun buildId: `05481179abd4734c42ac01edafe622de4d3031c8a656d624212507faf69fe6d1`.
- Producción se reconstruyó también en `release/mac-arm64/Jav Design.app`; no se instaló.

Se detectó y corrigió un error de preparación: `check-bundle.ts` construye en una carpeta temporal, por lo que la primera ronda había empaquetado un `dist/` anterior. Se conservan esos paquetes y la serie MCP en `packages/merged-aacd3871/` y `mcp-merged/06d74f50c5e7ea83/` como diagnóstico, **no como calificación final del renderer integrado**. Después de ejecutar `npm run build` explícitamente se reconstruyeron los tres paquetes y se repitieron suite Node, pruebas Bun dependientes del renderer, salida empaquetada, smokes y MCP. No se mezclan las series.

## Comprobaciones

Registros en `.factory/nightly-bun-final/merged-checks/`. Chrome 159 configurado mediante `CHROME_PATH`, Node local 26.1.0, Bun 1.5.0; padre de las pruebas de IPC: Electron 44.10.0 / Node embebido 24.22.1.

| Comprobación | Resultado |
| --- | --- |
| Suite Node completa, `aacd3871`, renderer corregido | 7.462 pruebas: 7.459 pasan, 2 fallan, 1 omitida; ninguna cancelada; 213,22 s (`full-node.log`). Incluye arquitectura. |
| Suite Node completa, base exacta d6b20087 con su editor construido | 7.349 pruebas: 7.347 pasan y las mismas 2 fallan; ninguna omitida; 193,37 s (`base-full-node.log`). La corrida inicial sin `dist/` queda aparte como preparación inválida (`base-full-node-unprepared.log`). |
| Suite Bun completa de core/servidor/MCP, `aacd3871` | 4.808 pruebas: 4.804 pasan, 3 fallan, 1 omitida; 214,92 s (`full-bun.log`). Se ejecutó antes de corregir `dist/`; después se repitieron los 8 casos de CLI/render real, todos pasan (`bun-fresh-renderer.log`). |
| Tres fallos Bun en d6b20087 | Los mismos tres `tests/server/mcpBuild.test.ts` fallan en la base exacta (`base-bun-mcp.log`). |
| Typecheck | Pasa sobre el código de `aacd3871`; no cambió código después. |
| Quit/startup y nuevo arnés | 13/13 pasan (`quit-unit.log`). |
| Arneses, workflow y banco | 54/54 pasan (`unit.log`). |
| Lint / fábrica / bundle | Cero errores y 165 avisos; 14/14 escenarios; 653 KiB gzip iniciales, bajo el límite de 660 (`lint.log`, `factory.log`, `bundle.log`). |
| Salida del servidor empaquetado | 30/30 por paquete: Node Nightly, Bun Nightly y Producción Node; padre real Electron como Node, no shell gráfico (`quit-{node,bun,production}/report.json`). |
| Smoke completo de paquetes corregidos | Los tres pasan; cada uno informa cero huérfanos (`smoke-node.log`, `smoke-bun-clean.log`, `smoke-production.log`). |

Los dos fallos Node son el cierre del fixture HTTP (`socket hang up`) y la comprobación de Host/Origin de `spawnSecurity` (`ECONNRESET`). Se reprodujeron en `d6b20087`; no se presenta la suite como verde. La omisión Node es la prueba del supervisor de CPU exclusiva de Bun. Los tres fallos Bun corresponden al cargador optimizado de MCP web basado en `node:module.registerHooks`, ausente en Bun; el camino de fuentes sigue siendo la reserva segura. La omisión Bun es la primera muestra de recursos mientras arranca el compilador. El MCP empaquetado se prueba por separado.

## Protección de salida y plazo de arranque

El código compartido mantiene `SERVER_START_TIMEOUT_MS = 30_000` para ambos backends. `quitIpc.ts` y `quitGuard.ts` no necesitaron cambios de producto: el servidor Bun compilado recibe y responde correctamente por el canal IPC real del padre Electron/Node.

`check-packaged-quit.ts` creó documentos y perfiles privados en rutas con espacios. Tras guardar, puso la carpeta de documentos en 0500 y editó por RPC: el flush devolvió `failed`, `stay` no ejecutó shutdown, el servidor permaneció conectado y atendiendo RPC, y el disco conservó el contenido anterior. El reintento restauró 0700, guardó la edición pendiente y terminó con código 0. También pasó la salida inmediata normal. Ambos recorridos se repitieron por `jav:shutdown` y por `killProcessTree(SIGTERM)`.

Una revisión independiente del arnés encontró un reintento ilimitado que podía ocultar una regresión; ahora permite un solo reintento y después conserva la sesión y registra el fallo. No se acredita con este arnés `before-quit`, el diálogo nativo ni el decoder: el padre ejecuta el guard real bajo el Node de Electron sin shell gráfico. El smoke separado abre la app real y comprueba persistencia y cierre.

## MCP final: diez muestras por celda

Serie independiente de la pantalla, con los paquetes corregidos anteriores y un fixture HTTP local. La contabilidad incluye las identidades exactas de los MCP lanzados y sus descendientes. Se completaron 44 corridas válidas (4 calentamientos y 40 medidas); 2 intentos por huecos de muestreo se rechazaron y repitieron, incluido un calentamiento. Todas las celdas tienen n=10. Registro: `.factory/nightly-bun-final/mcp-merged-current/5306dcaa9c933de8/`. Resumen acotado sin rutas personales: `nightly-bun-results/final-merged-mcp.json`.

Mediana [mínimo–máximo]:

| Métrica | Node, 1 conexión | Bun, 1 conexión | Node, 5 conexiones | Bun, 5 conexiones |
| --- | ---: | ---: | ---: | ---: |
| Initialize, ms (mediana por corrida) | 119 [103–356] | 35,5 [32–99] | 119 [115–201] | 37 [35–66] |
| RSS por conexión, MiB | 122,36 [120,94–122,55] | 66,46 [66,25–66,75] | 122,40 [122,34–122,49] | 66,58 [66,43–67,02] |
| Footprint total, MiB | 44,31 [44,14–44,45] | 32,93 [32,66–33,72] | 221,37 [221,16–222,18] | 164,46 [163,63–164,71] |
| CPU total en 5 s de reposo, s | 0,00289 [0,00228–0,00453] | 0,01675 [0,01559–0,01853] | 0,01556 [0,01188–0,02073] | 0,09448 [0,08866–0,17355] |

Bun inicializa antes y reduce RSS y footprint por conexión, pero **consume más CPU en la ventana de reposo medida**. Se informó esta regresión; no se atribuye a una causa sin perfilado concluyente. No es una comparación de la app completa y no permite afirmar un ahorro global del 40 %. Los valores extremos válidos se conservan.

| Paquete corregido | Archivos regulares | gzip tar |
| --- | ---: | ---: |
| Node Nightly | 358.329.045 bytes | 144.785.286 bytes |
| Bun Nightly | 516.469.260 bytes | 225.988.708 bytes |

Son archivos bsdtar/gzip predeterminados con `COPYFILE_DISABLE=1`, no instaladores. Identidades y tamaños en `packages/merged-aacd3871-current-editor/sizes.json`.

## Bloqueo restante y alcance

La pantalla estaba desbloqueada, pero el preflight de esta ronda observó dos ventanas de SecurityAgent. Una ocupa (830,209), 260×337 en una pantalla de 1920×1080: no queda un rectángulo libre del mínimo de la app, 960×600. También sigue registrada una superficie de Notification Center de pantalla completa por encima de las aplicaciones. No se tocó ningún diálogo, permiso, ajuste ni proceso ajeno. La ronda anterior ya había intentado dos inspecciones de solo lectura —capturar esa ventana y una región— y ambas fallaron; no se ignoró la superposición por nombre. Evidencia: `merged-checks/preflight.json` y el informe de calificación anterior.

Por ello no se ejecutó la comparación final de Inicio/editor/documento normal/10.065 capas, arranque ni guardado de app, ni se reasignaron los resultados históricos a estos paquetes. Los controles dependientes de foco nativo siguen pendientes bajo la enmienda autorizada; no se presentan como fallos de Bun. El solicitante de SecurityAgent no se ha determinado. Se liberaron los candados y no quedan cargas propias activas.

La revisión final amplia de código/seguridad y la publicación siguen pendientes hasta cerrar o resolver expresamente este bloqueo. La revisión del nuevo arnés sí se realizó y su hallazgo se corrigió. macOS x64, Windows y Linux permanecen **configurados, no verificados**; no se lanzó el workflow remoto. No se acreditan proveedores con credenciales, asociaciones instaladas, notificaciones nativas ni segunda pantalla. La evidencia anterior de esas áreas conserva el alcance descrito en `nightly-bun-final-qualification.md`.
