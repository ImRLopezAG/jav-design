# Procedencia de la historia saneada

La rama de publicación se reconstruyó desde `d6b20087ccae943e0864cf25760df8daac69e19d` con autorización explícita, antes de su primer push. La historia original permanece en una rama **solo local**, que no se publica ni se elimina.

| Evidencia local anterior | Correspondencia publicable | Alcance |
| --- | --- | --- |
| `aacd3871c8601644ee7eb829023f6465ea20a0d1`, fuente de los paquetes corregidos y suites | `2c21f081799d54be11e81fb97e40097be901cb03` | `src/`, `desktop/`, dependencias y configuración del editor idénticos; cambió únicamente el arnés de medición y su documentación desde el build medido. |
| `50f5648afa7f7b6bf53c139377cccd8b12ab90a1`, punta local antes de reconstruir | `e3fc5c485bf8e8d85fb506b00ea0c3a3194c07ab` | Árbol completo idéntico: `git diff` vacío, después de las redacciones de rutas personales. |

Los recibos de los paquetes locales conservan su commit y sus hashes originales; **no se reescriben recibos ni firmas** para atribuirlos falsamente a un build nuevo. La correspondencia anterior permite revisar el producto medido en la historia publicable. Un build del workflow desde esta rama generará su propio recibo y SHA.

Los demás SHA de fase A/B/bytecode presentes en informes y JSON históricos son identificadores de experimentos **locales**, no enlaces a commits disponibles en el fork ni afirmaciones de que dichos experimentos se hayan repetido sobre la punta publicada. Sus números conservan el alcance histórico. La calificación vigente identifica por separado el producto empaquetado, el arnés utilizado y las comprobaciones repetidas.

Se revisan los parches, mensajes y campos de autor/committer de **todos** los commits nuevos desde `d6b20087`, además de los blobs nuevos. La identidad de publicación es la que ya figura en el commit base del fork, con correo noreply público. Las rutas de resultados se redactan como `<workspace>` o `<home>` sin alterar las mediciones. No se publica ningún archivo de `.factory`, token, perfil, documento personal ni rama de respaldo.
