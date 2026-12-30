// Comprueba la página fuente y sus capas después de la inserción real por el editor.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decodePng } from "../web-capture/png.ts";
import type { JavNode } from "../../src/core/model/types.ts";
import { walk } from "../../src/core/model/tree.ts";

type Msg = Record<string, unknown>;
interface Page { send<T>(method: string, params?: Msg): Promise<T>; eval<T>(expression: string): Promise<T>; close(): void }
interface Context {
  editor: Page;
  fixture: string;
  origin: string;
  send(body: Msg): Promise<{ref: string}>;
  reply(type: string, ref: string): Promise<{m: Msg}>;
  lastState(): Promise<Msg | undefined>;
  openPage(url: string): Promise<Page>;
}
async function until(label: string, read: () => Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) { if (await read()) return; await delay(40); }
  throw new Error("Tiempo agotado: " + label);
}
export async function checkFullPage({editor, fixture, origin, send, reply, lastState, openPage}: Context) {
  const command = async (body: Msg, response: string) => (await reply(response, (await send(body)).ref)).m;
  await until("abrir navegador", () => editor.eval<boolean>(`(() => {
    if (!document.querySelector('[aria-label="Frame web"]')) return false;
    window.dispatchEvent(new Event("jav:capture-web")); return true;
  })()`));
  await until("vista integrada", async () => (await lastState())?.state === "open");
  // Desde 3f68e963 la vista abre en «Escritorio · 1440» con «Ajustar»: el alto emulado llena el panel a esa escala
  // (≈ 2200 px en el lateral) y el fixture de 2090 px no tendría scroll. «Ampliar navegador» (gesto real) ensancha
  // el panel, baja el alto emulado y deja los 700 px de desplazamiento que exige la prueba.
  await until("ampliar navegador", () => editor.eval<boolean>(`(() => {
    const b = document.querySelector('button[aria-label="Ampliar navegador"]');
    if (!b) return false; b.click(); return true;
  })()`));
  await until("navegador ampliado", () => editor.eval<boolean>(`!!document.querySelector('button[aria-label="Volver junto al lienzo"][aria-pressed="true"]')`));
  const results = [];
  for (const scroller of ["document", "main", "body"]) {
    const url = fixture + "/full-page.html" + (scroller === "main" ? "?shell" : scroller === "body" ? "?body" : "");
    assert.equal((await command({type:"capture:navigate", url}, "capture:navigated")).ok, true);
    const page = await openPage(url);
    try {
      await until("vista capturable", async () => (await page.eval("document.readyState")) === "complete" &&
        ((await lastState())?.readiness as {phase?: string})?.phase === "ready");
      // El encaje de «Ajustar» se recalcula 120 ms después del último cambio del panel: medir antes de que se asiente
      // compararía la fuente con otro viewport. Se espera a que el tamaño no cambie en 400 ms.
      let lastSize = "", stableSince = Date.now();
      await until("viewport asentado", async () => {
        const size = await page.eval<string>("innerWidth + 'x' + innerHeight");
        if (size !== lastSize) { lastSize = size; stableSince = Date.now(); }
        return Date.now() - stableSince >= 400;
      });
      const owner = scroller === "document" ? "document.scrollingElement" : `document.querySelector('${scroller}')`;
      const source = await page.eval<{height:number;width:number;offset:number;headerTop:number;footerTop:number;stickyPixel:number[];fixedPixel:number[]}>(`(() => {
        const el = ${owner}; el.scrollTop = 0;
        const textTop = selector => {
          const range = document.createRange(); range.selectNodeContents(document.querySelector(selector));
          return range.getBoundingClientRect().top;
        };
        const headerTop = textTop('header'), footerTop = textTop('footer');
        const panel = document.querySelector('#secondary'); panel.scrollTop = 90;
        const sample = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return [Math.ceil(r.x+3), Math.ceil(r.y+2)]; };
        const stickyPixel = sample('#secondary strong'), fixedPixel = sample('#portal');
        el.scrollTop = 700;
        return {height:el.scrollHeight,width:innerWidth,offset:el.scrollTop,headerTop,footerTop,stickyPixel,fixedPixel};
      })()`);
      assert.ok(source.offset >= 650, `La página debe partir de ≥ 650 px de scroll: ${JSON.stringify({scroller, height: source.height, offset: source.offset, inner: await page.eval("innerWidth + 'x' + innerHeight")})}`);
      const done = await command({type:"capture:take", region:"page", delayMs:0, componentize:false}, "capture:done");
      assert.equal(done.ok, true, JSON.stringify(done));
      const response = await fetch(origin + "/api/rpc", {method:"POST",headers:{"content-type":"application/json","x-jav-client":"qa"},
        body:JSON.stringify({method:"getNodes",params:{ids:[done.id],depth:24}})});
      const {result} = await response.json() as {result:{nodes:JavNode[]}};
      const [root] = result.nodes;
      assert.equal(root?.type, "frame");
      const texts: string[] = [];
      let images = 0;
      walk(result.nodes, node => { if (node.type === "text") texts.push(node.text ?? ""); if (node.type === "image") images++; });
      console.log("Página completa:", JSON.stringify({scroller, source, frameHeight: root.height, images, texts}));
      for (const expected of ["Cabecera única","Primera sección editable","Segunda sección editable","Tercera sección editable","Pie del catálogo"])
        assert.equal(texts.filter(t => t.includes(expected)).length, 1, expected + " · " + JSON.stringify(texts));
      assert.ok(!texts.includes("Contenido recortado"));
      assert.ok(images >= 1);
      assert.ok(Math.abs(Number(root.height) - source.height) <= 2, JSON.stringify({scroller,source,frameHeight:root.height}));
      assert.ok(Math.abs(Number(root.width) - source.width) <= 2);
      assert.equal(await page.eval(owner + ".scrollTop"), source.offset);
      const raster = await fetch(origin + "/api/rpc", {method:"POST",headers:{"content-type":"application/json","x-jav-client":"qa"},
        body:JSON.stringify({method:"exportImage",params:{id:root.id,format:"png",scale:1}})});
      const exported = await raster.json() as {ok:boolean;result:{data:string}};
      assert.ok(exported.ok);
      const canvas = decodePng(Buffer.from(exported.result.data,"base64"));
      const pixel = (y:number,x=4) => Array.from(canvas.data.slice(4*(canvas.width*y+x),4*(canvas.width*y+x)+4));
      assert.equal(await page.eval("document.querySelector('#secondary').scrollTop"),90);
      const [sx,sy] = source.stickyPixel, [fx,fy] = source.fixedPixel;
      assert.deepEqual(pixel(sy!,sx!), [119,65,147,255], "Cabecera sticky de un panel secundario desplazado");
      assert.deepEqual(pixel(fy!,fx!), [19,116,120,255], "Portal fijo en su posición de viewport al inicio");
      assert.deepEqual(pixel(4), [25,53,42,255], "La cabecera debe pintarse al inicio del frame");
      assert.deepEqual(pixel(canvas.height-4), [221,215,204,255], "El pie debe pintarse al final del frame");
      results.push({scroller,source,frameHeight:root.height,images,textLayers:texts.length,canvas:[canvas.width,canvas.height]});
    } finally { page.close(); }
  }
  return results;
}

/** El recorrido de la barra usa el cliente del editor, incluida la segunda decisión del usuario. */
export async function checkFullPageDecisionUI({editor,fixture,send,reply,lastState,openPage}: Context, out:string) {
  const url = fixture + "/m4-partial.html?mode=infinite&visit=ui";
  const previous = (await lastState())?.readiness as {generation: number};
  const {ref} = await send({type:"capture:navigate",url});
  assert.ok((await reply("capture:navigated",ref)).m.ok);
  await until("ruta para decisión", async () => {
    const r = (await lastState())?.readiness as {phase:string;generation:number};
    return r?.phase === "ready" && r.generation > previous.generation;
  });
  const click = (label: string, scope = "body") => until(label, () => editor.eval<boolean>(`(() => {
    const buttons = document.querySelector(${JSON.stringify(scope)})?.querySelectorAll('button') ?? [];
    const el = [...buttons].find(b => b.textContent.trim() === ${JSON.stringify(label)});
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    el.click(); return true;
  })()`));
  const dialog = '[data-capture-proposal]';
  const start = async () => {
    // En la vista integrada el botón principal nombra la región elegida («Importar lo visible» por defecto): la
    // persona elige «Página entera» en la región y entonces pulsa «Importar página entera».
    await until("región página entera", () => editor.eval<boolean>(`(() => {
      const radio = document.querySelector('[data-capture-embedded] [role="radio"][data-value="page"]');
      if (!radio) return false; if (radio.getAttribute('aria-checked') !== 'true') radio.click();
      return radio.getAttribute('aria-checked') === 'true';
    })()`));
    await click("Importar página entera");
    await until("opciones de importación parcial", () => editor.eval<boolean>(`!!document.querySelector('${dialog}')`)).catch(async error => {
      const recent = await editor.eval(`window.__f4.msgs.slice(-12).map(({m})=>[m.type,m.code,m.proposal?.coverage.reasons,m.step,m.ok,m.inspectionEnd])`);
      throw new Error(JSON.stringify(recent), {cause:error});
    });
    await until("foco en la decisión", () => editor.eval<boolean>(`document.activeElement === document.querySelector('${dialog}')`));
    const message = await editor.eval<string>(`document.querySelector('${dialog} [role="status"]').textContent`);
    assert.match(message,/final del contenido/);
    assert.match(message,/px CSS/);
  };
  await start();
  const capture = await editor.send<{data:string}>("Page.captureScreenshot", { format:"png" });
  await writeFile(join(out, "decision-parcial.png"), Buffer.from(capture.data,"base64"));
  await click("Cancelar",dialog);
  await until("cierre tras cancelar", () => editor.eval<boolean>(`!document.querySelector('${dialog}')`));
  const pick = await send({type:"capture:parent", action:"body"});
  assert.ok((await reply("capture:picked", pick.ref)).m.ok);
  await start();
  const guest = await openPage(url);
  const mark = await editor.eval<number>("window.__f4.msgs.length");
  try {
    await guest.send("Page.bringToFront");
    for (const type of ["rawKeyDown", "keyUp"]) await guest.send("Input.dispatchKeyEvent", {
      type, key:"Escape", code:"Escape", windowsVirtualKeyCode:27, nativeVirtualKeyCode: process.platform === "darwin" ? 53 : 27,
    });
    await until("cierre de la propuesta por Escape en la vista", () => editor.eval<boolean>(`!document.querySelector('${dialog}') &&
      window.__f4.msgs.slice(${mark}).some(({m})=>m.type==='capture:proposalClosed' && m.reason==='canceled')`));
  } finally { guest.close(); }
  await start();
  const prior = await editor.eval<number>("window.__f4.msgs.length");
  await click("Importar contenido disponible", dialog);
  await until("confirmación del frame desde la barra", () => editor.eval<boolean>(`window.__f4.msgs.slice(${prior}).some(({m}) => m.type==='capture:done' && m.ok && typeof m.id==='string')`));
  return {canceled:true,nativeEscape:true,accepted:true};
}
