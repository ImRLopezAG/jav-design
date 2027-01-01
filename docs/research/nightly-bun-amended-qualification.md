# Calificación relativa con ventana posiblemente cubierta

2027-01-01, macOS arm64. Contrato autorizado: **relative comparison, window possibly covered**. Las ventanas de SecurityAgent permanecen intactas. No se cambia llavero, permisos ni configuración del producto.

## Causa de los diálogos

**Desconocida.** El proceso SecurityAgent observado arrancó antes de este trabajo. Los registros propios consultados no identifican al solicitante. Los lanzadores del banco y del smoke empaquetado ya pasan `--use-mock-keychain`; no se encontró una omisión en estas corridas. El cifrado de cookies de Chromium y la firma ad hoc explican por qué los arneses existentes usan esa opción, pero no prueban quién abrió estos diálogos.

## Diagnóstico acotado de CPU

Se ejecutaron controles de stdin mínimos y los MCP/servidores reales de los paquetes corregidos. Un caso por combinación, 25 s de observación después de preparar el caso; `ps` tiene resolución de 10 ms. El muestreo de pilas de 2 s se realizó después de medir. Es diagnóstico, no reemplaza la serie MCP de diez muestras por celda. Todos los hijos terminaron y se liberó el candado propio.

| Proceso | Node, CPU en 25 s | Bun, CPU en 25 s |
| --- | ---: | ---: |
| stdin mínimo, sin peticiones | 0,00 s | 0,00 s |
| MCP, tras initialize y diez lecturas | 0,01 s | 0,07 s |
| Servidor empaquetado, tras health | 0,01 s | 0,11 s |

La revisión de las rutas MCP/SDK usadas no encontró sondeo periódico de la aplicación: stdin usa eventos y el temporizador de arranque solo se ejecuta al intentar levantar un servidor ausente. No se observó consumo medible en el control de stdin por sí solo. Las pilas del binario Bun muestran mayormente `kevent64` y esperas de ayudantes JSC/asignador; los símbolos internos están eliminados. Esto no distingue con fiabilidad temporizador de GC, asignador, sockets o despertar de runtime. **Causa no determinada; sin cambio especulativo de producto.** También existe el exceso en el servidor. El pequeño valor absoluto no se oculta: la serie MCP conserva la regresión relativa y sus rangos.

## Revisiones

Dos revisores nuevos e independientes revisaron el diff completo contra `d6b20087`: corrección/regresiones y seguridad. El primero no encontró regresiones concretas en las rutas revisadas. Seguridad encontró una lectura de contenido ajeno al diagnosticar un candado ocupado: se sustituyó por el estado «ocupado» sin leer su contenido. No confirmó hallazgos altos/críticos en IPC, decoder, límites ni workflow. Una revisión adicional del contrato cubierto no encontró aceptación falsa en pares/reintentos. La corrección posterior del adaptador conserva los switches fijos fuera del validador v7 y no cambia el colector histórico.

## Historia y publicación

El escaneo encontró rutas personales en commits locales anteriores, aunque no credenciales reconocidas. Con autorización explícita se conserva la historia original en una rama local de respaldo y se prepara una historia saneada desde `d6b20087`, sin modificar la historia remota. La comprobación del fork confirmó que la rama de publicación no existía antes del envío. Solo se permite push normal de `feat/nightly-bun-backend`; sin PR, instalación ni publicación de artefactos.

## Resultado final

La serie relativa quedó incompleta y se detuvo. El recuento definitivo, las suites y el alcance se documentan en `nightly-bun-merged-qualification.md` y `nightly-bun-results/final-covered-status.json`. La publicación de la rama está autorizada para habilitar los builds nativos aunque esta calificación quede incompleta; no equivale a aprobar la integración. El banco de app queda detenido.
