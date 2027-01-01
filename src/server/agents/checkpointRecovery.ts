import { z } from "zod";
import { createHash } from "node:crypto";
import { nodeHeadSchemas, ThemeAxisSchema, VariableSchema } from "../../core/model/schema.ts";
import { CommentThreadSchema } from "../../core/model/comments.ts";
import type { JavDocument } from "../../core/model/types.ts";
import { MAX_REVERT_UNITS, type RevertRecord } from "../../core/operations/revert.ts";

export const checkpointHash = (doc: JavDocument): string => createHash("sha256").update(JSON.stringify(doc)).digest("hex");
const text = z.string().max(1000);
const index = z.number().int().min(0);
const unit = <T extends z.ZodType>(value: T) => z.object({ base: value.nullable(), last: value.nullable(), moved: z.literal(true).optional(), interleaved: z.literal(true).optional() }).strict();
const entries = <T extends z.ZodType>(value: T) => z.array(z.tuple([text, value])).max(MAX_REVERT_UNITS).refine(list => new Set(list.map(([key]) => key)).size === list.length);
const node = z.object({ props: nodeHeadSchemas().runtime, hasChildren: z.boolean(), page: text, parent: text.nullable(), index }).strict();
const axis = z.object({ axis: ThemeAxisSchema, index }).strict();
const page = z.object({ props: z.object({ id: text, name: text }).passthrough(), index }).strict();
const recordSchema = z.object({
  nodes: entries(unit(node)), variables: entries(unit(VariableSchema)), themes: entries(unit(axis)), pages: entries(unit(page)),
  comments: entries(unit(CommentThreadSchema)),
  tooBig: z.boolean(), guardOrder: z.literal(true).optional(), orders: entries(z.array(text)).optional(),
  brand: z.object({ last: z.object({ variables: z.record(z.string(), VariableSchema), mode: axis.nullable() }), interleaved: z.literal(true).optional() }).optional(),
}).strict();

export function encodeCheckpoint(rec: RevertRecord): unknown {
  return { ...rec, nodes: [...rec.nodes], variables: [...rec.variables], themes: [...rec.themes], pages: [...rec.pages], comments: [...rec.comments], ...(rec.orders ? { orders: [...rec.orders] } : {}) };
}

/**
 * Profundidad máxima de un registro privado de recuperación. Las capas guardadas son cabeceras sin hijos: sus
 * propiedades válidas no pasan de unos pocos niveles y 128 deja margen amplio.
 */
export const MAX_RECOVERY_DEPTH = 128;
// Tope de visitas derivado del mayor archivo privado (32 MiB, al menos dos bytes por valor JSON): nunca rechaza un
// registro que quepa en disco y acota también un grafo en memoria con referencias compartidas.
const MAX_RECOVERY_VISITS = 16 * 1024 * 1024 + 1;

/** Valores hijos de un objeto, una lista o un mapa, de uno en uno: nunca copia la colección entera. */
function* childrenOf(item: object): Generator<unknown> {
  if (item instanceof Map) for (const [key, value] of item) { yield key; yield value; }
  else if (item instanceof Set || Array.isArray(item)) yield* item;
  else for (const key in item) if (Object.hasOwn(item, key)) yield (item as Record<string, unknown>)[key];
}

/**
 * Recorre sin recursión objetos, listas y entradas de mapas antes de comparar o serializar nada. La pila tiene como
 * mucho un cursor por nivel y cada valor visitado (también los primitivos) cuenta para el tope, así un registro
 * demasiado profundo, ancho o con ciclos en memoria se rechaza igual en cualquier motor, sin depender de su pila.
 */
export function assertBoundedRecord(value: unknown): void {
  const fail = () => { throw new Error("Registro de recuperación demasiado profundo o grande"); };
  let visits = 1;
  if (value === null || typeof value !== "object") return;
  const cursors: Iterator<unknown>[] = [childrenOf(value)];
  while (cursors.length) {
    const next = cursors[cursors.length - 1]!.next();
    if (next.done) { cursors.pop(); continue; }
    if (++visits > MAX_RECOVERY_VISITS) fail();
    const child = next.value;
    if (child === null || typeof child !== "object") continue;
    if (cursors.length >= MAX_RECOVERY_DEPTH) fail();
    cursors.push(childrenOf(child));
  }
}

export function decodeCheckpoint(raw: unknown): RevertRecord {
  assertBoundedRecord(raw);
  const data = recordSchema.parse(raw);
  const size = data.nodes.length + data.variables.length + data.themes.length + data.pages.length + data.comments.length;
  if (size > MAX_REVERT_UNITS) throw new Error("Punto de control demasiado grande");
  return { ...data, nodes: new Map(data.nodes), variables: new Map(data.variables), themes: new Map(data.themes), pages: new Map(data.pages), comments: new Map(data.comments), ...(data.orders ? { orders: new Map(data.orders) } : {}) } as RevertRecord;
}

export const savedCheckpointSchema = z.object({
  id: text, threadId: text, task: index, itemId: index, docId: text, docName: text, agentName: text,
  signatures: z.array(text).min(1).max(4), rec: z.unknown(), state: z.enum(["open", "ready", "reverted"]),
  writers: entries(text), changed: z.number().nullable(),
  intent: z.object({ before: z.string().length(64), after: z.string().length(64) }).strict().optional(),
}).strict();

export const savedCheckpointsSchema = z.object({ version: z.literal(1), points: z.array(savedCheckpointSchema).max(1500) }).strict();
