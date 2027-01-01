# Nightly con MCP en Bun: fase A

31 de diciembre de 2026, Mac Studio arm64. La fase A conserva el servidor
Node y cambia únicamente el MCP empaquetado de Nightly a un ejecutable Bun
1.5.0. Producción conserva Node. La elección queda fijada al construir;
`--mcp-runtime node` permite volver al MCP anterior en Nightly.

## Implementación y revisión

`6026e699` incorpora el MCP compilado, la selección de canal y la actualización
confirmada de registros propios. `5114f64c` corrige los dos hallazgos medios de
la revisión independiente: rechaza empaquetado cruzado con un Bun del host y
cierra el proceso del smoke cuando falla o vence `initialize`. No hubo hallazgos
altos ni críticos. El smoke empaquetado selecciona ahora el lanzador del
manifiesto para MCP externo y administrado.

## Validación

| Comprobación | Resultado |
| --- | --- |
| Typecheck | Pasa |
| Pruebas focalizadas de MCP/build/cierre | 12/12 |
| Pruebas del banco | 8/8 |
| Suite completa Node con `CHROME_PATH` explícito | 7.342 total, 7.339 pasan, 3 fallan, 0 omitidas; 152,24 s |
| Build Nightly y paquete macOS arm64 | Pasan; firma ad hoc |
| Smoke de paquete usando MCP Bun | Pasa, salida 0, 0 huérfanos |

Los tres fallos completos coinciden con los observados directamente en la base:
`fixtureServer.test.ts:225` (socket hang up), `spawnSecurity.test.ts:302`
(ECONNRESET) y `teamRuntime.test.ts:226` (plazo global). La comparación y la
base están en `nightly-bun-baseline-validation.md`; no se declara verde la suite.
Logs locales: `.factory/nightly-bun/phase-a-*.log`.

Artefacto medido: `release-nightly/mac-arm64/Jav Design Nightly.app`, generado
con árbol limpio desde `6026e699`, buildId
`e9617d99d91fd4e952ba82269a966ef14b7ffad2536014f6579c465e2d5400a1`.
Su bundle de editor coincide con el de la base. Los commits posteriores cambian
herramientas de validación y la guarda del empaquetador; no se ha reconstruido
este artefacto. No está instalado.

## Rendimiento y alcance pendiente

**Bloqueo de acreditación:** no se ha completado la serie rápida. No hay
medianas comparables ni afirmación de ahorro de memoria, CPU, arranque o guardado.
Se probaron dos recorridos sin builds, suites ni otros agentes propios en marcha:
la serie completa y una serie aislada `--only mcp-5`, dejando de lanzar comandos
durante la ventana. Ambos encontraron procesos del usuario que desaparecen entre
las lecturas nativas: `stickersd` y `git`, con `errno=3/self`, identidad PID+arranque
y ruta ya ilegible. El banco MCP falla cerrado ante cualquier ambigüedad; a
diferencia de las ventanas de app, todavía no calcula las cotas v7 para estos
procesos. No se cerraron procesos ajenos ni se relajó la atribución para obtener
cifras. B no se inicia con esta acreditación pendiente.

Los problemas concretos de ejecución encontrados antes se corrigieron:

- v2: dos calentamientos inválidos por usar una lectura de visibilidad anterior a
  `armed`. v3 restaura el cálculo de v7 y activa latidos durante MCP.
- v3: la navegación inicial de Inicio podía perder el conductor; v4 lo reinstala
  solo antes de `armed`, como v7. Una excepción asíncrona de undici/Node 26,
  `setTypeOfService EINVAL`, interrumpió el proceso del banco. v4 usa `node:http`
  sin pool para las sondas locales. La app temporal que dejó esa excepción fue
  identificada por su recibo `desktopPid` y perfil, cerrada por SIGTERM, y se
  comprobó que tanto ella como su servidor terminaron. Se retiró únicamente el
  candado de ese proceso ya muerto.

Los intentos anteriores quedan separados por huella y no se mezclan. Los cierres
controlados siguientes terminaron sin huérfanos. Hay calentamientos válidos de
editor, arranque, guardado y MCP, pero **no son las tres repeticiones pedidas**.

| Métrica | Base Electron+Node | Fase A | Estado |
| --- | ---: | ---: | --- |
| Tamaño `.app` sin comprimir, bytes | 358.404.330 | 502.479.110 | Medido; +144.074.780 (+40,2 %) |
| Inicio/editor/documentos: memoria y CPU | — | — | Serie incompleta |
| Arranque y guardado | — | — | Solo calentamientos; sin comparación acreditada |
| MCP 1 y 5: RSS y arranque | — | — | Atribución ambigua; sin comparación acreditada |

Recibos locales del contrato v4:
`.factory/nightly-bun/a4a7624b38ca5600/` (serie completa) y
`.factory/nightly-bun/955d3edee0c3279f/` (aislada MCP5). El segundo conserva en
`raw/*.json · detail.mcpAttributionFailure` la razón y las identidades exactas.
Ambos `summary.json` declaran `complete: false`. Los intentos v2/v3 siguen en sus
carpetas originales para diagnóstico. La pantalla estaba desbloqueada; cada
intento tuvo `caffeinate` propio y acotado.

El servidor, los workers y la utilidad de entrega aún usan Node: corresponden
a B. El smoke usa clientes MCP de protocolo y el flujo administrado; no acredita
una sesión real con Claude Code o Codex. La paridad manual completa corresponde
a C, y la matriz de plataformas a D. Windows y Linux no están verificados.

## Continuación autorizada y clientes reales

El coordinador acepta A funcionalmente y autoriza comenzar B sin esperar la
acreditación anterior. La medición MCP pasa a un banco independiente: solo PID y
arranque de los hijos que lanzó el cliente de prueba, y sus descendientes. Un
proceso ajeno no invalida ese banco. Las ventanas de la app conservan las cotas
v7 y se informan celdas faltantes tras agotar tres reintentos.

Clientes instalados comprobados con el paquete A:

| Cliente | Operación sin turno de modelo | Resultado |
| --- | --- | --- |
| Claude Code 2.1.354 | `mcp list`; protocolo de control `initialize` + `mcp_status` | Conectado, 72 herramientas; salida 0 |
| Codex 0.177.3 | `app-server --stdio`, `initialize` + `mcpServerStatus/list` | Conectado, 72 herramientas; salida 0 |

`HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, proyecto y archivos privados son
carpetas temporales propias. El MCP usa puerto 1 y autostart desactivado: descubrir
herramientas no requiere servidor ni llamadas RPC. La enumeración de herramientas
se ejecutó bajo `sandbox-exec` con red denegada. No se enviaron mensajes de usuario,
no se consumieron turnos de modelo y no se modificó ninguna configuración real.
Claude registró el cierre limpio de su MCP. Evidencia local y scripts de
reproducción: `.factory/nightly-bun/client-check/` y su perfil temporal registrado
en `root.txt`. Se repetirá con el ejecutable definitivo de B.
