# Calificación local del backend Bun embebido

La ronda posterior a la integración de `d6b20087`, con paquetes reconstruidos y nueva serie MCP, está en `nightly-bun-merged-qualification.md`. Este documento conserva los artefactos y resultados anteriores; no se reasignan a los paquetes nuevos.

Estado: **en curso; no acredita C/D completas ni una mejora global del 40 %**. Rama `feat/nightly-bun-backend`, runtime integrado en `3a65f85383d45347df813c119b8f2550f96107a3`. Los cambios posteriores de arneses se verifican por separado. Solo macOS arm64 tiene ejecución local; macOS x64, Windows y Linux están configurados, no verificados.

## Artefacto de esta ronda

`release-nightly/mac-arm64/Jav Design Nightly.app`, buildId `f4dff461cba90dc01f3e5614238d23baec3c9106c7236b776f758f2d3087bb30`. Recibo construido durante la integración sobre `d4ec53a8`, con fuentes modificadas: sirve para calificación funcional del runtime, **no es el artefacto limpio congelado para las medidas finales**. Archivos regulares: 516.468.539 bytes; no es tamaño comprimido.

## Evidencia

Registros locales en `.factory/nightly-bun-final/qualification/`; los anteriores están en `integrated/`.

| Comprobación | Resultado y alcance |
| --- | --- |
| Suite completa Node 26.1.0 | 7.447 pruebas: 7.443 pasan, 3 fallan, 1 omitida, ninguna cancelada; 185,7 s. Chrome configurado y concurrencia 8 (`qualification/full-node.log`). Los tres fallos coinciden con el registro de la base exacta: cierre del fixture, socket de spawnSecurity y plazo global de cinco turnos de teamRuntime (`.factory/nightly-bun/base-node-full.log`). No se presenta como suite verde. |
| Suite Bun 1.5.0 core/servidor/MCP | 4.808 pruebas en 533 archivos: 4.804 pasan, 3 fallan, 1 omitida; 175,92 s (`full-bun.log`). Los tres fallos son `mcpBuild.test.ts`: Bun ofrece transformación TypeScript pero no `node:module.registerHooks` (`bun-capabilities.log`). `webMcpLaunch` rechaza esa optimización y conserva el camino de fuentes; no se debilita su verificación. El MCP empaquetado Bun se acredita por separado con 72 herramientas y cierre limpio. |
| Typecheck / lint / fábrica | Typecheck pasa; lint: cero errores, 165 avisos. Factory: 14/14 escenarios. |
| Paridad actor/checkpoints/recuperación/zstd | 165 pruebas pasan en Node y Bun (`integrated/parity-*.log`). |
| Runtime/decoder/arquitectura | 101 pruebas pasan por runtime; la limpieza de exitCode de la prueba Bun se corrigió y se verificó por separado. |
| Arneses/manifiestos/workflow/banco | 44 pruebas pasan, cero omitidas (`qualification/unit.log`). |
| Workers del ejecutable empaquetado | Serialización, registry React/Tailwind y compilador JSX correctos; tres anfitriones recogidos (`workers.json`). No acredita la UI de registry. |
| Smoke de la app empaquetada | Pasa: archivos nativos, segunda instancia, Inicio/editor, 72 herramientas MCP, exportaciones, entrega, código, guardado grande, snapshot/descarga, cerrar/reabrir y cero huérfanos (`smoke.log`). |
| Consentimiento de entrega | Cancelar referencia sale con 9; permitir referencia y recursos sale con 0. Comparación registra recibo sin diálogo adicional. No acepta la entrega por la persona. |
| Transporte privado del decoder | OOM real con host instrumentado 16/4/4 MiB y asignación acotada; host nuevo del paquete decodifica el fixture completo; Bun/Electron siguen vivos y se recogen ambos hosts y el cliente. `.factory/desktop-decoder/transport-report.json`. El cliente es una sonda mínima, no el servidor de la app. |
| Frames web vivos | 36/36 comprobaciones: posición, zoom, menús, comentarios, captura, pantalla completa, Esc, dirección confirmada y reapertura sin red (`web-frame/report.json`). Inspección visual de la captura de menú completada. |
| Descargas del editor | 8/8 casos, incluidos HTML, React, tema y `.jav`; enlace directo a API cancelado (`downloads/report.json`). |
| Flujos del editor | Compositor, selección MCP, atajos, navegación, fallo real de escritura y reintento persistido pasan (`editor.log`). |
| Presentación y público | Pasa en el paquete Bun: audiencia única sin globals Node, sincronización de diapositivas, fullscreen real de público/editor, cierre de audiencia y descargas PPTX con/sin notas (`presentation/report.json`). Captura del presentador inspeccionada. El arnés entra explícitamente al editor tras crear el fixture. No acredita PowerPoint ni segunda pantalla. |
| Inspector y sesión del navegador | Ambos recorridos pasan en el paquete Bun (`inspector/report.json`, `browser-session/report.json`), con identidad del servidor y cierre comprobados. La sesión conserva pestaña/datos al cerrar y reabrir el panel, importa capas y borra cookies/almacenamientos. |
| Captura integrada real | 26/27 comprobaciones: visible/página/elemento, permisos y red, datos de sesión y cierre pasan. Falla el presupuesto de rectángulo, descrito abajo. |

El smoke usa `--offline-fonts`, Inter del fixture local y perfiles/documentos privados temporales. No prueba proveedores ni turnos de modelo reales.

## Paquetes limpios de comparación

Los tres paquetes nativos macOS arm64 se construyeron desde `9fa75d2e9cbf1b91b97306243fa7e7a118196d7b` limpio. El chequeo de bundle pasa (653 KiB gzip iniciales, tope 660). Producción Node, reserva Nightly Node y Nightly Bun pasan cada uno el smoke empaquetado completo, incluido cierre sin huérfanos (`qualification/smoke-production.log`, `smoke-node.log`, `smoke-bun-clean.log`).

Los dos Nightly conservados en `.factory/nightly-bun-final/packages/9fa75d2e/{node,bun}/Jav Design Nightly.app` tienen el mismo `sourceHash` `881a5d891b39b62a8758af716de6e12509068c5ca4d535d7a6f128f6d5044de5` y renderer `a62bed57d80026106c18438d6db5bd011a0a37851d6a920bea167252222bb09f`. BuildId Node: `bfcb38f3c7d645298e69bf310e4f9374843a4e01a8636488dd24d2e918341308`; Bun: `1648914d7f1c23252874212b4a3b4cb0bf8c5b9d43b8f214cff03a92ae36b268`. Las pruebas funcionales anteriores conservan su artefacto y alcance propios; no se reasignan a este recibo.

Payload de archivos regulares, sin seguir enlaces: Node 358.328.325 bytes (473 archivos), Bun 516.468.540 bytes (472). El tamaño comprimido de la reconstrucción posterior se registra abajo; no son tamaños de instalador.

Después del arreglo de limpieza del colector se congeló otro par limpio en `.factory/nightly-bun-final/packages/a04f71dc/{node,bun}/Jav Design Nightly.app`. Ambos proceden de `a04f71dce76da93aa7ea0ea688d872f3b4f339a9`, comparten sourceHash `e002b3d46dd153d972a21ee53c2cefa007c08301e097988b6200948cdaa8b32f` y el mismo renderer anterior. BuildId Node: `34202cd3290ead73bbef0f255b95a587582f7c03909ef125228af63ae7c20b27`; Bun: `a5751a00b339e7b5149bc978047dbf28f16f73a5c09ee7d7eca6ee56f9a75c66`. El ejecutable Bun y los bundles Node `server.mjs`/`mcp.mjs` son idénticos byte por byte a los de `9fa75d2e` (SHA-256 registrados en `runtime-equivalence.json` junto al par). La evidencia de MCP conserva su procedencia original; las nuevas series de app usarán la nueva huella.

| Paquete `a04f71dc` | Payload regular | Archivo gzip tar |
| --- | ---: | ---: |
| Node Nightly | 358.328.325 bytes | 144.788.047 bytes |
| Bun Nightly | 516.468.540 bytes | 225.991.921 bytes |

Archivos creados con bsdtar/gzip predeterminado y `COPYFILE_DISABLE=1`; **no son instaladores**. `sizes.json` conserva identidades y rutas. El paquete Bun actual vuelve a estar en `release-nightly/mac-arm64/`; Producción permanece en `release/mac-arm64/`, sin instalar.

## Comprobaciones adicionales del paquete `a04f71dc`

Evidencia en `.factory/nightly-bun-final/qualification-next/`:

- `channels/report.json`: pasa la coexistencia de Producción Node y Nightly Bun, separación de documentos/MCP/exportes/entrega, restricciones entre puertos, nombres nativos y cierre de Producción conservando Nightly.
- `full-page/report.json`: pasa la importación completa en la app Bun; sin fallo fatal ni comprobaciones fallidas.
- `react-export.log`: pasan los proyectos React generados, incluidos variantes, tokens, kits e iconos, con tsc/Vite/Tailwind locales y sin instalación ni red. Es una comprobación de formato independiente del runtime; los exportes desde Bun se acreditan por los arneses empaquetados.
- `fidelity/report.json`: siete comprobaciones funcionales pasan, pero dos presupuestos visuales fallan. Node actual (`fidelity-node/`) y base exacta `4885001c` (`fidelity-base/`) reproducen las mismas cifras: título fuente→lienzo **76,2723 < 80,9**; imagen editada→sitio **98,7923 < 99,5**. No se relajaron umbrales y no se presenta como gate aprobado. La captura del lienzo fue inspeccionada.

La matriz funcional cubierta incluye Inicio/editor, creación/edición/guardado y reintento, reapertura, archivos nativos/segunda instancia, MCP/entrega, código/workers, HTML/React/tema/PNG/PDF/PPTX/`.jav`, descargas, captura integrada, frame web vivo, inspector, sesión de navegador y público. La UI de registry contra proveedores externos, turnos reales con credenciales, notificaciones del sistema y registro como asociación predeterminada del sistema no se acreditan con estas pruebas aisladas. No se instalaron apps ni se cambiaron asociaciones o permisos del usuario.

## MCP independiente: diez muestras por celda

Banco `mcpBench.ts --mode current`, ambos paquetes limpios anteriores, fixture local fijo (initialize + diez lecturas por cliente), una conexión y cinco simultáneas. Se completaron 44 corridas válidas (cuatro calentamientos y 40 medidas); ocho intentos se rechazaron por huecos de muestreo y se repitieron sin relajar límites. Todos los hijos propios se recogieron. Resumen versionado: `nightly-bun-results/final-current-mcp.json`; ledger y trazas en `.factory/nightly-bun-final/mcp-final/e2c2b81b55ca12c1/`.

Mediana [mínimo–máximo], n=10 en cada celda:

| Métrica | Node, 1 cliente | Bun, 1 cliente | Node, 5 clientes | Bun, 5 clientes |
| --- | ---: | ---: | ---: | ---: |
| Initialize, ms (mediana por corrida) | 103 [99–116] | 33 [31–36] | 116,5 [113–120] | 36 [35–38] |
| RSS por cliente, MiB | 122,31 [122,15–122,50] | 66,42 [66,22–66,61] | 122,37 [122,35–122,43] | 66,58 [66,43–66,68] |
| Footprint total, MiB | 44,22 [44,16–44,30] | 32,85 [32,59–33,19] | 221,39 [221,24–221,54] | 164,41 [163,94–164,61] |
| CPU total durante 5 s, segundos | 0,00339 [0,00247–0,00401] | 0,02090 [0,01610–0,02524] | 0,01837 [0,01230–0,02092] | 0,15544 [0,09199–0,19170] |

Bun mejora RSS e inicio por conexión, pero **consume más CPU en la ventana de reposo medida**. La diferencia absoluta es pequeña y consistente; su causa sigue pendiente de perfilado y se informó antes de continuar. No se atribuye a GC ni a otra causa sin evidencia. Este banco no abre la app ni mide su memoria total: RSS y footprint son métricas distintas y no se intercambian.

Diagnóstico posterior separado (una corrida por runtime, `ps` con resolución de 10 ms): CPU acumulada al completar las llamadas y a los 2/7/20/40 s: Node 0,16/0,16/0,17/0,17/0,27 s; Bun 0,06/0,11/0,15/0,22/0,24 s. Ambos procesos se recogieron. Sugiere trabajo temprano/tardío distinto, pero no demuestra la causa ni reemplaza las diez muestras. El muestreo nativo de tres segundos se hizo después de medir los 40 s; la pila principal de Bun aparece esperando en `kevent64`, sin una causa atribuible para el trabajo temprano. Evidencia privada: `qualification/cpu-diagnostic.json` y `cpu-{baseline,candidate}.sample.txt`.

## Revisión de la calificación

La revisión estática independiente de los commits de calificación/workflow encontró un caso de limpieza desconocida: después de intentar `open`, no identificar una raíz única podía liberar el perfil/candado. El colector ahora conserva ambos y registra el perfil retenido; no señaliza procesos ambiguos. Typecheck y las pruebas enfocadas de cierre/candado pasan. Las corridas registradas arriba identificaron y recogieron sus raíces; no ejecutaron esa rama. El cambio del colector exige una nueva huella para las series futuras. La revisión final de producto y el cierre LFG siguen pendientes.

## Inicio: serie rápida v7 de los paquetes limpios

Tras retirar la persona el diálogo del sistema, ambos calentamientos y tres medidas por brazo pasan visibilidad/foco, identidad y recibos. Una corrida adicional fue rechazada por dos procesos transitorios sin responsable legible; se conserva y se reemplazó, sin cambiar el colector. No quedaron procesos propios ni candado. Resumen: `nightly-bun-results/final-current-home-quick.json`; crudos: `.factory/nightly-bun-final/home-quick/fdad0f22b5a8079b/`.

| Métrica nominal, n=3 | Node, mediana [mín.–máx.] | Bun, mediana [mín.–máx.] |
| --- | ---: | ---: |
| Footprint, MiB | 280,01 [279,77–280,59] | 268,26 [267,66–268,73] |
| CPU durante 30 s, segundos | 1,386 [1,265–1,439] | 1,450 [1,347–1,526] |

**Sin conclusión de ganancia global:** la cota superior mediana de footprint es nula en todas las muestras Node y solo existe en una Bun; las cotas CPU son demasiado amplias. Las métricas nominales no sustituyen esas cotas. Esta serie rápida confirma que el bloqueo de foco se resolvió; no es la serie final de diez ni acredita editor/documentos/arranque/guardado.

## Fallo de latencia reproducido en la base

Mismo arnés, tres actualizaciones de rectángulo y una captura, paquetes macOS arm64 con Electron 44.10.0:

| Paquete | p50 viewRect → setBounds | p95 | Resultado |
| --- | ---: | ---: | --- |
| Base exacta `4885001c` | 124,008 ms | 126,871 ms | 26/27; supera el límite de 33 ms |
| Bun embebido de esta ronda | 124,506 ms | 127,098 ms | 26/27; mismo fallo |

Evidencia: `qualification/capture-base/report.json` y `qualification/capture/report.json`. Es una comparación diagnóstica del fallo con muestra pequeña, no una serie v7 ni una mejora/regresión atribuida al runtime. El presupuesto sigue incumplido; no se eliminó ni relajó.

## Pendientes

### Preflight de foco emulado, 2027-01-01 05:31 UTC

Typecheck y 31 pruebas focalizadas del contrato, geometría, rAF, plan, cierre, congelación y contabilidad MCP pasan (`.factory/nightly-bun-final/focus-validation.log`). La revisión independiente detectó que el intervalo de geometría de arranque empezaba demasiado tarde y que no cubría los huecos de los sondeos rAF. Se corrigió para empezar en la primera ventana propia observada (antes de conectar CDP para arranque) y terminar después de ambos sondeos. El rAF de arranque se etiqueta como comprobación posterior; no acredita el periodo anterior a CDP.

**Bloqueo de medición, no fallo del producto:** el lector nativo funciona y la pantalla consta desbloqueada, pero registra una superficie de Notification Center de 1920×1080, capa 23, alfa 1, delante de las aplicaciones. SecurityAgent sigue visible en una región de 434×186 en (743,247). No hay región que el comprobador pueda declarar libre a partir de esa lista. Puede tratarse de una superficie transparente, pero los metadatos no lo prueban. Dos intentos de inspección de solo lectura fallaron: captura de esa ventana (`could not create image from window`) y captura de la región propuesta (`could not create image from rect`). No se concedieron permisos, modificaron ajustes ni tocaron ventanas del sistema.

No se lanzó la app ni se generaron resultados `focus emulated`. Se liberó el candado y se devolvió la ventana de ejecución sin procesos propios pendientes. Es necesario poder verificar la visibilidad real antes de completar las series de app. No se sustituye esa comprobación por `document.hasFocus()` ni se ignora una capa superpuesta por nombre. La atribución del solicitante de SecurityAgent no se ha determinado; no se inspeccionaron registros con contenido potencialmente sensible. El cierre de implementación, revisión final y publicación siguen pendientes; no se ha hecho push.

Completar la matriz restante de uso y Browser Import, revisión final independiente y medidas finales. Los tres paquetes limpios y sus smoke ya pasan; las suites completas conservan los fallos enumerados arriba. La serie rápida anterior pasó con foco nativo tras retirar la persona el diálogo; el 2027-01-01 volvió a observarse SecurityAgent. La persona autorizó la enmienda de foco emulado por igual en ambos brazos, con pantalla desbloqueada y ventana libre comprobada por geometría nativa, sin tocar el diálogo. Esa serie tendrá huella, geometría y etiqueta propias; no se mezcla con la anterior. Las comprobaciones que necesitan foco nativo quedan pendientes. El tamaño comprimido ya está medido; la serie final de app sigue pendiente. La evidencia de los experimentos B/D anteriores no sustituye estas medidas.
