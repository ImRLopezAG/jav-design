# Calificación tras integrar d6b20087

2027-01-01, macOS arm64. Estado: **IPC de salida, paquetes y MCP comprobados; comparación relativa de app no disponible; rama autorizada para calificación nativa**. No se ha hecho push, PR ni instalación.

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

## Calificación relativa final y bloqueo restante

Se aplicó la enmienda autorizada **relative comparison, window possibly covered**: misma geometría, obstrucción estable por muestra e idéntica entre brazos, foco emulado, flags fijos de lanzamiento y rAF visible cercano a los 100 Hz de la pantalla. No se relajaron las cotas ni se mezclaron intentos de pares. El arnés final corresponde a `e1615a9a`.

Tras unas 2 h 40 min se detuvo la serie por rechazos recurrentes en ambos brazos. El cuarto lote terminó por el límite temporal del ejecutor. El ledger contiene 174 entradas, 61 individualmente válidas y 36 de calentamiento. Solo cuentan los pares completos aceptados: arranque 4/10, guardado 4/10, Inicio 1/10; editor, documento normal y 10.065 capas 0/10. No hay medianas finales de app ni afirmación de ahorro global. Incluso la memoria parcial de Inicio/guardado queda «unproven» por cotas superiores incompletas.

Recuento directo del ledger: 81 motivos de cambio de obstrucción, 69 de hueco de muestreo y 7 restantes; un intento puede tener varios motivos. Los huecos registrados van de 204 a 1.038 ms y el retraso del bucle alcanza 386 ms. Los cambios de superficies registrados, incluida la preparación, pertenecen a Dock (113 corridas) y T3 Code Nightly (3). La presencia de SecurityAgent no demuestra que causara estos cambios; no se tocó ningún diálogo o proceso ajeno. En los pares aceptados la ventana se declaró visible, con geometría 80,80,1440×900 y rAF cercano a 100 fps.

Evidencia local: `.factory/nightly-bun-final/covered-qualified/63871503ec977ba9/`, con ledger, raw y resumen `complete:false`. Estado saneado: `nightly-bun-results/final-covered-status.json`. El ejecutor confirmó el cierre de sus cargas y la liberación de su candado; conservó tres perfiles de diagnóstico. No se reanuda automáticamente la misma serie ni se rebajan sus controles.

La suite Node final sobre `e1615a9a`, con concurrencia 8 y Chrome configurado, terminó en unos 186 s: **7.480 pruebas, 7.477 pasan, 2 fallan, 1 omitida**. Son los dos fallos de sockets contrastados con `d6b20087` (`fixtureServer` y `spawnSecurity`). `teamRuntime` pasa y no deja hijos. El intento anterior con concurrencia predeterminada quedó incompleto por timeout de `teamRuntime`; no se presenta como verde. Typecheck y 55 pruebas focalizadas del arnés pasan. El código de producto no cambió desde los paquetes acreditados; la suite Bun anterior conserva el alcance de la tabla.

Las revisiones independientes amplias de corrección y seguridad están completas. Se corrigió la lectura de contenido de un candado ajeno y tres casos de contabilidad del colector cubierto: reapertura de identidad desconocida, CPU previa a la promoción de procesos y doble cómputo de externos declarados. Los controles históricos v7 no cambiaron. Detalles del diagnóstico y de las revisiones en `nightly-bun-amended-qualification.md`.

Se autoriza publicar únicamente la rama para habilitar la calificación nativa; esto no aprueba una integración ni el backend como predeterminado. La comparación de app completa no está disponible (4/10 arranque, 4/10 guardado, 1/10 Inicio, 0/10 los otros escenarios), sin afirmación de ahorro. No se reintenta el banco. macOS x64, Windows y Linux están **configurados, no verificados**; no se lanzó el workflow remoto. Foco/teclado nativo, diálogo gráfico de salida, proveedores con credenciales, asociaciones instaladas, notificaciones y segunda pantalla mantienen sus límites anteriores. No se autoriza PR, instalación ni integración.
