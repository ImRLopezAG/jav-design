# Contrato de medición: Electron + Node frente a Electron + Bun (Nightly)

## Comparación del código actual (contrato independiente 1)

`--mode current` compara dos paquetes Nightly limpios del mismo código: la reserva compilada con Node y el backend Bun 1.5.0 embebido con bytecode (D). Exige el mismo `sourceHash`, commit, Electron y renderer; valida los modos y la excepción del decoder en el manifiesto. No sustituye ni mezcla los registros históricos de A/B contra `4885001c` descritos más abajo.

Antes de ejecutar, guarda `freeze.json` con la huella del contenido completo de ambos paquetes, las fuentes del banco y el colector v7 fijado. Reanudar con otra huella se rechaza. Después de cada corrida vuelve a calcularla: cualquier cambio invalida la muestra y detiene la serie. El registro conserva medianas, rangos, número de muestras y causas de rechazo; preparar el banco no acredita resultados.

El escenario adicional `startup-fresh` usa una copia nueva aislada por corrida mediante `ditto`; registra identidad, duración de copia, atributos y verificación de firma. No vacía cachés ni modifica cuarentena o ajustes de seguridad. Sus tiempos no se denominan arranque en frío. El tiempo de copia queda separado del arranque.

El banco MCP independiente acepta también `--mode current`, con el Node de reserva como primer `--arm nombre=app:ruta` y D como segundo. Mantiene el trabajo de una y cinco conexiones, la contabilidad por procesos propios y el orden intercalado. Sin esa opción sigue vigente el contrato histórico.

Todos los bancos toman primero el directorio atómico compartido `/tmp/jav-bench.lock`, con dueño y token, y después el candado v7 dentro. El lote dura como máximo 44 minutos y no inicia una corrida si quedan menos de seis. Si sobreviven procesos propios o falla la confirmación de limpieza conserva ambos candados y el recibo de propiedad; solo se libera después de comprobar su cierre. Nunca retira un candado ajeno. Las medidas de ventana siguen exigiendo pantalla desbloqueada, visibilidad y foco; un diálogo del sistema que impida el foco deja esas medidas pendientes.

Si se intentó `open` y no se identificó una raíz única, el cierre queda desconocido: conserva perfil, su ruta en la evidencia y ambos candados. No interpreta la ausencia de identidad como ausencia de procesos ni intenta señalizar candidatos ambiguos. Un rechazo previo al lanzamiento sí permite liberar la propiedad.

```sh
npx tsx scripts/bench/nightly-bun/run.ts --mode current --baseline '<Node.app>' --candidate '<D.app>' --stage quick
npx tsx scripts/bench/nightly-bun/mcpBench.ts --mode current --arm 'node=app:<Node.app>' --arm 'bun=app:<D.app>'
```

Ambas órdenes solo preparan el plan; `--execute` inicia las medidas después de validar las entradas y obtener la ventana exclusiva. La serie final exige diez muestras válidas por celda. El tamaño se informa para el paquete completo, separando bytes de archivos regulares y distribución comprimida.

Código: `scripts/bench/nightly-bun/{contract,manifest,plan,measure,v7,exec,run}.ts` · pruebas: `tests/scripts/bench/nightly-bun/plan.test.ts`. Versión del contrato: **5** (v1: solo planificador; v2 añade fases, manifiesto de runtime y ejecución; v3 restaura la lectura de visibilidad de v7 al comenzar la ventana y activa sus latidos durante MCP).

## Pregunta

Queremos saber qué cambia al ejecutar el servidor empaquetado y el MCP con Bun en lugar de Node (`ELECTRON_RUN_AS_NODE`). Los dos brazos usan el **mismo Electron** como renderer, en la misma versión y con el mismo bundle del editor. Cualquier otra diferencia invalida la comparación.

| Brazo | Artefacto | Servidor | MCP |
|---|---|---|---|
| `baseline` | `4885001c…` · buildId `e6587c0e…` · Electron 44.10.0, sin `runtime` | Node (`ELECTRON_RUN_AS_NODE`) | Node, `server/mcp.mjs` |
| `candidate`, `--phase A` | build de fase A (`8a093c41`) con `runtime` | Node | Bun compilado, `server/jav-mcp` |
| `candidate`, `--phase B` | build de fase B (`3b8e8825`) con `runtime` v2 | Bun, `jav-backend server` | Bun, `jav-backend mcp` |

La fase se elige **explícitamente** con `--phase`. El candidato declara en `Contents/Resources/build-identity.json` el `runtime` que escribe `scripts/build-desktop.ts`. Las rutas son relativas a `Contents/Resources`:

```
runtime: { server: "node", mcp: "bun" | "node", bun: "1.5.0" | null, mcpBinary: "server/jav-mcp" | "server/mcp.mjs" }
```

`parseRuntime` valida el manifiesto:

- Exige exactamente esas claves y `server: "node"`.
- `mcp: "bun"` va con `mcpBinary: "server/jav-mcp"` y una versión exacta de Bun. `mcp: "node"` va con `mcpBinary: "server/mcp.mjs"` y `bun: null`.
- `mcpBinary` debe ser un archivo regular, no un enlace. Con Bun debe ser ejecutable.
- El candidato debe tener el mismo Electron y el mismo `hashes.editor` que la base.

Fase B (`3b8e8825`, `desktopBuild.ts · runtimeManifest`) añade un esquema exacto de siete claves, sin runtimes mezclados:

```
Bun:  { server: "bun", mcp: "bun", handoff: "bun", bun: "1.5.0", backendBinary: "server/jav-backend", mcpBinary: "server/jav-backend", mcpArgs: ["mcp"] }
Node: { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] }
```

`jav-backend` es un único ejecutable con el modo como argumento simple (`server|mcp|handoff|worker-host`, no `--mode`). `--phase A` solo acepta el esquema A y `--phase B` solo el B con Bun. La base exacta sin `runtime` sigue valiendo.

`mcpCommand` reproduce `packagedMcpLaunchFor`. Con Bun lanza el ejecutable declarado con `mcpArgs`: `jav-mcp` sin argumentos en A y `jav-backend mcp` en B. Con Node lanza el ejecutable de la app con `ELECTRON_RUN_AS_NODE=1` y `mcp.mjs`. En los dos casos el MCP recibe las variables `JAV_*` del perfil aislado y un HOME temporal. `expectedFor` exige `Helper (Renderer)` y dos `Helper`, además de, con servidor Node, al menos dos ejecutables principales (shell y servidor) y, con servidor Bun, la shell y un proceso `jav-backend`.

Ruta de la base (solo lectura, no instalada): `<workspace>/.factory/electrobun-baseline/4885001c9e343cbb3a9a2af99270fe3f4c84e01a/Jav Design Nightly.app`. Su `build-identity.json` indica `commit 4885001c…`, `dirty: false`, `channel: nightly`, Node v26.1.0 y fecha de compilación 2026-12-31T18:30:20Z. `checkBaseline` exige que coincidan.

## Escenarios

- `home-idle`, `editor-idle`, `normal-doc`, `large-doc` (10 065 capas): ventanas de 30 s. Usan la línea de tiempo y el conductor v7 (`gateScenario.ts`).
- `startup`: mide el tiempo desde el lanzamiento hasta `/api/health` sano y hasta que el renderer está listo en Inicio.
- `save`: edición de 20 caracteres y espera hasta que el `.jav` en disco contiene el texto.
- `mcp-1`, `mcp-5`: 1 o 5 MCP empaquetados lanzados con el runtime de su brazo. Cada uno hace `initialize` y 10 `jav_get_state`. Se miden el RSS de todos los procesos y el arranque hasta `initialize`.
- Tamaño de paquete: lectura estática con `packageSize`. Cuenta los bytes y archivos de `Contents/` sin seguir enlaces y los desglosa por carpeta superior.

## Orden

El orden es interleavado y determinista según la semilla. Primero hay 1 calentamiento descartado. Después vienen 3 repeticiones por celda (`quick`) y, solo tras revisar ese resumen, 10 (`final`). En cada ronda los escenarios se barajan y los dos brazos van seguidos, con orden ABBA entre rondas.

## Contabilidad y ejecución

La herramienta v7 (`feat/electrobun-nightly@ef1260c9`) se reutiliza en **solo lectura**. `v7.ts` la importa dinámicamente desde su worktree solo después de que `verifyV7` compruebe el hash de cada archivo contra su blob en ese commit; el código no se copia.

`exec.ts` adapta el brazo Electron de `gateRun.ts` y lo aplica a los dos brazos:

- Lanza con `open -n -a` y `launchArgs`, con un perfil 0700 y variables `JAV_*`, y localiza la raíz con `pickRoot`.
- Evalúa por CDP el mismo conductor v7 (`gateDriverJs`) en los dos brazos.
- Mantiene el vigilante de bloqueo, visibilidad y foco.
- Cierra con SIGTERM a la raíz verificada y espera a todas las identidades propias, sin SIGKILL.

Qué mide cada escenario:

- **Ventanas** (`home-idle`, `editor-idle`, `normal-doc`, `large-doc`): `sampleGateWindow` con `expected` del manifiesto. Métricas: `footprintMedianMiB`, `footprintMedianUpperMiB` (solo si hay cota), pico, mediana y pico de RSS, `cpuSeconds`, `cpuSecondsUpper` y `unknownCount`. La corrida es válida solo si también pasan el recibo funcional (`receiptFrom`), la prueba de disco (`fixtureDocProof`) y la identidad del documento.
- **`startup`**: marcas desde el lanzamiento hasta la raíz, el primer 200 de `/api/health`, la página en CDP y la barrera del conductor en Inicio (`homeReadyMs`). También guarda `JAV_STARTUP_REPORT`.
- **`save`**: ventana v7 `save`. `saveMs` va del fin del tecleo hasta que el `.jav` en disco contiene el texto, con un sondeo cada 10 ms. `saveAckMs` va hasta el acuse del editor.
- **`mcp-1` / `mcp-5`**: con el editor en reposo, se lanzan N MCP a la vez como hijos del banco. Cada uno hace `initialize` y 10 `jav_get_state` por stdio. Métricas:
  - `mcpInitMedianMs` y `mcpInitMaxMs`;
  - en una ventana de 15 s posterior, el RSS y la huella de los MCP con sus descendientes atribuidos (`mcpRssMedianMiB`, pico y por cliente);
  - el RSS de la app antes y después.

  La contabilidad de los MCP es positiva y falla cerrada: una ambigüedad, una muestra ausente o un cambio del conjunto invalidan la corrida. El colector v7 exige que un proceso externo esté en la coalición de la raíz, y los MCP no lo están, así que la app no se mide en ventana en este escenario.
- **Paquete**: `packageSize`, fuera del orden.

El registro es reanudable en `<out>/<planHash>/ledger.jsonl`, con los datos crudos en `raw/`. Una corrida inválida se repite al final, hasta 3 veces por corrida. `summary.json` contiene la mediana, el rango, n y `change = (candidato − base) / base`. El cambio solo se calcula con n ≥ 3 (`quick`) o n ≥ 10 (`final`). `final` exige antes el `summary.json` de `quick` con los mismos artefactos, fase y semilla.

## Aislamiento

- Cada corrida usa una carpeta temporal 0700 para `JAV_DOCS_DIR`, `JAV_PRIVATE_DIR`, `JAV_FONTS_CACHE_DIR` y `JAV_MODELS_DIR`.
- Electron recibe `--user-data-dir` dentro de esa carpeta y `--use-mock-keychain`.
- `JAV_FONTS_OFFLINE=1`.
- El puerto es libre y se comprueba con `safePorts`; nunca 4573 ni 4583.
- No se instala nada y no se tocan las apps instaladas, `~/.jav-design` ni la configuración real.

## Invocación

```
# plan y verificación (solo lectura, no lanza nada)
npx tsx scripts/bench/nightly-bun/run.ts --phase A --candidate <A.app> --stage quick
# medida (tras el plan sin problemas; --expect = área de dibujo medida en esta pantalla)
npx tsx scripts/bench/nightly-bun/run.ts --phase A --candidate <A.app> --stage quick --execute --expect 1440x872@2
npx tsx scripts/bench/nightly-bun/run.ts --phase A --candidate <A.app> --stage final --execute --expect 1440x872@2
# fase B: igual con --phase B --candidate <B.app>
```

Opciones: `--only home-idle,mcp-5` para filtrar escenarios (cambia la huella del plan), `--seed n` y `--v7 <worktree>`. `--execute` compila el ayudante nativo v7 en `.factory/bench/` (clang) si no existe y toma el candado `/tmp/jav-bench.lock`.

## Límites

- La primera ejecución de v2 produjo dos calentamientos inválidos por una lectura de visibilidad anterior a `armed`; no produjo cifras válidas. v3 descarta ese registro y recalcula igual que v7; conserva lecturas del vigilante e informes del conductor en cada recibo.
- `--expect` no se calibra solo. Hay que medir el área de dibujo con una corrida manual, o con la calibración de v7, antes de `--execute`. Si no coincide, el conductor v7 invalida la corrida.
- Durante los escenarios MCP la app no se mide en ventana (ver arriba). El tiempo de arranque del MCP incluye la comprobación de salud que hace el propio MCP.
- `homeReadyMs` es la barrera del conductor v7, no el primer pintado.
- La ruta del worktree v7 está fijada en `run.ts`; se cambia con `--v7`.
- Cualquier cambio de valores exige subir `CONTRACT_VERSION` y descartar los registros anteriores.

### Corrección de ejecución v4

La navegación inicial de Electron puede reemplazar la página antes de `armed`: se reinstala el conductor solo antes de esa barrera, igual que v7. Las sondas HTTP locales usan `node:http` sin pool tras una excepción asíncrona `setTypeOfService EINVAL` de undici en Node 26. No cambia el trabajo medido. Los registros anteriores quedan separados por huella de contrato.

### Estado de acreditación de A

La serie completa y la aislada MCP5 del contrato v4 no completaron la muestra: procesos transitorios (`stickersd`, `git`) devolvieron responsabilidad ilegible. La contabilidad MCP estricta los rechaza y conserva el primer diagnóstico en `detail.mcpAttributionFailure`; no los descarta como ajenos por su nombre. Ver `nightly-bun-phase-a.md`. Para cerrar el gate hace falta una serie completa válida o implementar y revisar cotas conservadoras de desconocidos para MCP, como las del colector v7 de la app. No se dan cifras con los calentamientos.

## Banco MCP independiente (v1)

Código: `scripts/bench/nightly-bun/{mcpAccount,mcpBench}.ts` · pruebas: `tests/scripts/bench/nightly-bun/mcpAccount.test.ts`. Sustituye a `mcp-1`/`mcp-5` del banco de la app como fuente de cifras MCP. No lanza la app ni necesita ventana ni pantalla desbloqueada.

- **Servidor de prueba en proceso**: `127.0.0.1`, puerto libre comprobado con `safePorts`; `/api/health` y `/api/rpc`, con `getState` fijo de 165 nodos (`FIXTURE_STATE`) y `{}` para el resto. Recuento de métodos en el recibo. Perfil temporal 0700 (`makeProfile`), sin datos ni configuración reales.
- **Trabajo**: N MCP simultáneos (1 y 5), cada uno `initialize` + 10 `jav_get_state`; asentamiento fijo de 2 s; ventana fija de 5 s a 100 ms.
- **Identidad**: cada raíz es el hijo directo del banco con el PID devuelto por `spawn` y su arranque en la tabla nativa v7. Los descendientes entran por la cadena `ppid` (arranque ≥ al del padre) y se conservan por PID + arranque aunque se reparentalicen. No se usa la responsabilidad del sistema ni nombres: un proceso ajeno, transitorio o no (`stickersd`, `git`), nunca entra ni invalida.
- **Invalidan**: raíz ausente, error de lectura de un proceso conocido que no sea su salida, muestra ausente, hueco de muestreo, trabajo incompleto o restos tras el cierre. La salida de un descendiente solo se anota.
- **Métricas**: RSS y `phys_footprint` (mediana y máximo de la suma, y RSS por cliente), CPU acumulada desde el spawn (miembros vivos + hijos recogidos por cada raíz) y CPU de la ventana, procesos y spawn → `initialize` (mediana y máximo).
- **Orden**: 1 calentamiento + 10 repeticiones por brazo y cantidad de clientes, interleavadas (ABBA). Una ranura inválida se repite en el acto hasta 3 veces; después queda como hueco y la serie sigue. `summary.json` da medianas y rangos por celda, `missing` por celda y `complete: false` si hay algún hueco (el proceso sale con 3).
- **Cierre**: SIGTERM solo a los hijos propios y espera a todas las identidades conocidas, sin SIGKILL. `<out>/owned.json` guarda las identidades vivas; si el banco muere, la siguiente ejecución se niega mientras sigan vivas con PID + arranque exactos y `--reap-stale` les manda SIGTERM.
- **Brazos**: `--arm nombre=app:<.app>` usa el manifiesto (`checkBaseline`, o `checkCandidate` con `--phase`) y `mcpCommand`: en A, `Resources/server/jav-mcp` sin argumentos. `--arm nombre=exec:<archivo>` con `--arm-arg nombre=--mcp` y `--arm-env` admite un futuro backend compartido; queda registrado el hash del archivo.

```
npx tsx scripts/bench/nightly-bun/mcpBench.ts --arm baseline=app:<base.app> --arm candidate=app:<A.app> --phase A            # plan
npx tsx scripts/bench/nightly-bun/mcpBench.ts --arm baseline=app:<base.app> --arm candidate=app:<A.app> --phase A --execute  # mide
```

En el banco de la app, `mcp-1`/`mcp-5` usan ahora el mismo árbol exacto (`ownedTree`) en lugar de la atribución por responsable. Las ventanas de la app siguen con `sampleGateWindow` v7: los desconocidos que desaparecen se registran con cotas (`cpuSecondsUpper`, `medianUpper`) y solo un desconocido vivo e ilegible tras dos relecturas invalida.

### Integración y revisión del banco independiente

Contrato de app v5: MCP usa solo las raíces lanzadas y sus descendientes; los tres reintentos son por corrida (incluida su ronda), no compartidos por todas las repeticiones de una celda. Una revisión corta independiente detectó persistencia incompleta de descendientes y falta de espera al recoger restos. Se corrigieron ambas: cada descubrimiento se registra, SIGTERM espera hasta 10 s y rechaza la serie si sobrevive una identidad. El seguimiento y la lectura de uso son secuenciales porque el colector nativo solo admite una orden a la vez. Typecheck completo y las 15 pruebas focalizadas pasaron antes de ejecutar medidas.

## Enmienda 2027-01-01: foco emulado (registrada antes de medir)

Autorizada por la persona antes de cualquier corrida. Solo se aplica con `--mode current --focus emulated --window X,Y,ANCHOxALTO`. El contrato histórico, el actual v1 de foco nativo, sus huellas y sus resultados no cambian. Las corridas estrictas anteriores pasaron con foco nativo después de que la persona cerrara el diálogo y conservan esa etiqueta.

- Contrato aparte: `CURRENT_FOCUS_CONTRACT_VERSION = 1` y `currentFocusContractDigest()`, que incluye la huella actual y `FOCUS_AMENDMENT`. `planHash` añade la etiqueta y la ventana, así que un registro emulado nunca reanuda ni se mezcla con uno nativo. `summarize` rechaza un registro con las dos etiquetas.
- Los dos brazos son Electron y reciben por igual `Emulation.setFocusEmulationEnabled {enabled: true}` por CDP al conectar y antes de reinstalar el conductor. Si CDP la rechaza, la corrida es inválida.
- `document.hasFocus()` es verdadero por emulación. Siguen exigiéndose pantalla desbloqueada, `visibilityState` visible, el trabajo del conductor completo (recibo v7) y la contabilidad positiva sin cambios. Se mantienen las cotas de desconocidos y la retención del candado ante restos o lanzamientos sin raíz.
- Geometría nativa de solo lectura (`windowGeometry.ts`: `CGWindowListCopyWindowInfo` + `NSScreen` por `osascript -l JavaScript`, sin compilar), con periodo objetivo de 500 ms. La ventana propia (PID de la contabilidad) debe ser de capa 0 y estar en pantalla, en la geometría exacta `--window`, entera dentro de un monitor y sin ninguna ventana delante que la cruce. Desde la primera ventana propia observada hasta terminar ambos sondeos rAF, un hueco de más de 1,5 s o una lectura mala invalida. La geometría nunca se deduce de CDP.
- El rAF se mide 1 s antes y después del trabajo medido, fuera de la ventana: exige ≥ 45 fps y una mediana de intervalo ≤ 20 ms. En arranque no puede sondearse antes de existir el renderer: los sondeos son posteriores y se etiquetan así. Su geometría se comprueba desde la primera ventana propia observada (exigida antes de conectar CDP), no desde «armed». El tramo previo a esa primera observación y el rAF anterior a CDP no quedan acreditados; se conserva el tiempo total de arranque sin restarlos.
- Nunca se toca, cierra, mata ni rodea SecurityAgent ni el bloqueo. Si un diálogo cubre la ventana, la corrida es inválida y el motivo lo nombra.
- Cada entrada, recibo, plan y resumen llevan la etiqueta `focus emulated`. Lo que depende del foco nativo (activación de la ventana, eventos de teclado nativos, anillo de foco del sistema) queda **pendiente**, no fallido ni bloqueante.

## Segunda enmienda: ventana posiblemente cubierta (2027-01-01)

`--mode current --focus covered --window X,Y,ANCHOxALTO` es una comparación relativa independiente, etiquetada **relative comparison, window possibly covered**. Conserva la misma pantalla desbloqueada, geometría nativa y renderer, con foco emulado en ambos brazos. La obstrucción se registra por dueño, capa, alfa y rectángulo en cada muestra: debe permanecer estable y coincidir entre brazos. No se interactúa con SecurityAgent, llavero ni permisos.

Solo el lanzamiento del banco recibe `--disable-renderer-backgrounding`, `--disable-background-timer-throttling` y `--disable-backgrounding-occluded-windows`, además del llavero simulado existente. No se incluyen en la app distribuida. Se mantiene `visibilityState=visible`, rAF ≥45 fps y mediana de intervalo ≤20 ms antes y después del trabajo, con diferencia de ritmo ≤10% entre brazos. El conductor debe completar el trabajo programado. Un fallo rechaza ambos brazos y se reintenta el par completo; nunca se mezclan intentos. Sin prueba rAF no se acredita una cifra de app completa. Los registros de procesos se conservan aparte para diagnóstico.

Diez muestras válidas por celda, orden alternado entre brazos, sin mezclar con las series históricas. `--v7` o `JAV_BENCH_V7_ROOT` identifica el checkout del colector fijado; el valor predeterminado portable es `.factory/electrobun-v7`.

La segunda enmienda permite ejecutar directamente `--stage final` en modo cubierto (diez muestras por celda y calentamientos propios), sin exigir otra serie rápida de ese contrato nuevo. Los modos anteriores conservan su requisito de quick.

En el modo cubierto la observación nativa de arranque comienza cuando aparece la ventana; no se espera a esa observación para conectar CDP ni se afirma visibilidad anterior a CDP. El modo emulado anterior mantiene su condición más estricta.

La versión 2 del contrato cubierto usa `coveredCollector.ts`, adaptación auditable de v7 con sus ayudantes de atribución/coalición verificados. Un desconocido vivo tras dos relecturas deja de abortar: conserva identidad, vida posible, lecturas de uso y cotas; no suma a la nominal. Si no se lee su memoria, la cota superior queda incompleta (`null`). Las promociones tardías de procesos preexistentes cuentan solo incrementos observados como nominal y acotan el tramo no observado aparte. Los externos declarados no se duplican. Un miembro conocido ilegible, cambio de raíz, falta de proceso esperado, reloj/coalición inválidos o hueco de cadencia siguen invalidando. El resumen nunca infiere ganancia de memoria con cota superior incompleta.

La geometría cubierta se exige desde la primera lectura nativa posterior a `armed` y durante toda la medición. Las lecturas anteriores se conservan como preparación: macOS puede mostrar transitoriamente un borde 2 px más ancho al crear la ventana. No se espera a la geometría para registrar el instante de preparación del renderer, y no se tolera ninguna desviación durante la ventana medida.
