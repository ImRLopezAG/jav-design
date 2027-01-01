/**
 * Primera vez en la app empaquetada: copia los `.jav` de la versión de desarrollo (`seedDir`, fijado al compilar) a la
 * carpeta de documentos. Solo si no hay ningún `.jav`; archivos normales sin seguir enlaces y sin pisar nada
 * (`COPYFILE_EXCL`). Nunca borra ni migra. En Nightly con Bun lo hace el backend antes de abrir `DocStore`
 * (`JAV_SEED_FROM`, que solo pone Electron); producción lo sigue haciendo la shell con esta misma función.
 */
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export async function seedDocuments(docsDir: string, seedDir: string | undefined): Promise<number> {
  await mkdir(docsDir, { recursive: true });
  if (!seedDir || !isAbsolute(seedDir) || (await readdir(docsDir)).some((f) => f.endsWith(".jav"))) return 0;
  let copied = 0;
  for (const f of await readdir(seedDir).catch(() => [] as string[])) {
    const from = join(seedDir, f);
    if (!f.endsWith(".jav") || !(await lstat(from)).isFile()) continue;
    try { await copyFile(from, join(docsDir, f), constants.COPYFILE_EXCL); copied++; }
    catch { /* Ya existe: se respeta el del usuario. */ }
  }
  return copied;
}
