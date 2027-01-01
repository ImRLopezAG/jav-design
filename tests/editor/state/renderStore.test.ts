import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankDocument } from '../../../src/core/library/starter.ts';
import { renderStore } from '../../../src/editor/state/renderStore.ts';
import { useEditor } from '../../../src/editor/state/store.ts';

test('suscripciones keyed se retiran durante dispatch y reconectan el mismo ID sin listeners huérfanos', async () => {
  const { nodeRenderStore } = await import('../../../src/editor/state/renderStore.ts');
  const saved = useEditor.getState();
  const original = useEditor.subscribe;
  let active = 0, starts = 0, first = 0, removed = 0, reconnected = 0;
  useEditor.setState({ patches: {}, editingText: null });
  useEditor.subscribe = listener => {
    active++; starts++;
    const off = original(listener);
    return () => { active--; off(); };
  };
  const releases: (() => void)[] = [];
  try {
    let offRemoved = () => {};
    const offFirst = nodeRenderStore('node').subscribe(() => { first++; offRemoved(); });
    releases.push(offFirst);
    offRemoved = nodeRenderStore('node').subscribe(() => { removed++; });
    releases.push(offRemoved);
    useEditor.setState({ patches: { node: { x: 1 } } });
    assert.equal(first, 1);
    assert.equal(removed, 0, 'un listener retirado antes de su turno no se llama');
    assert.equal(active, 1);
    offFirst();
    assert.equal(active, 0);
    const offNext = nodeRenderStore('node').subscribe(() => { reconnected++; });
    releases.push(offNext);
    assert.equal(starts, 2);
    useEditor.setState({ patches: {} });
    assert.equal(reconnected, 1);
    assert.equal(first, 1);
    offNext();
    assert.equal(active, 0);
    useEditor.setState({ editingText: 'node' });
    assert.equal(reconnected, 1);
  } finally { releases.forEach(off => off()); useEditor.subscribe = original; useEditor.setState(saved, true); }
});

test('cámara y tokens no notifican al renderer; documentos, patches y edición sí', () => {
  const saved = useEditor.getState();
  let notifications = 0;
  const off = renderStore.subscribe(() => { notifications++; });
  try {
    assert.equal(renderStore.getState(), useEditor.getState(), 'no mantiene una segunda copia');
    assert.equal(renderStore.getInitialState(), useEditor.getInitialState());
    assert.equal('setState' in renderStore, false);
    for (let i = 0; i < 1000; i++) {
      useEditor.setState({ camera: { x: i, y: i, zoom: 1 }, threads: { ...saved.threads } });
    }
    assert.equal(notifications, 0);
    useEditor.setState({ doc: blankDocument('Nuevo') });
    useEditor.setState({ docId: 'otro' });
    useEditor.setState({ patches: { node: { x: 1 } } });
    useEditor.setState({ editingText: 'node' });
    assert.equal(notifications, 4);
    assert.equal(renderStore.getState(), useEditor.getState());
  } finally { off(); useEditor.setState(saved, true); }
});

test('comparte una sola suscripción y la libera al desmontarse el último consumidor', () => {
  const original = useEditor.subscribe;
  let active = 0, starts = 0;
  useEditor.subscribe = listener => {
    active++; starts++;
    const off = original(listener);
    return () => { active--; off(); };
  };
  const releases: (() => void)[] = [];
  try {
    for (let i = 0; i < 1000; i++) releases.push(renderStore.subscribe(() => {}));
    assert.equal(active, 1);
    assert.equal(starts, 1);
    releases.splice(0, 999).forEach(off => off());
    assert.equal(active, 1);
    releases.pop()!();
    assert.equal(active, 0);
    releases.push(renderStore.subscribe(() => {}));
    assert.equal(active, 1);
    assert.equal(starts, 2);
  } finally { releases.forEach(off => off()); useEditor.subscribe = original; }
});

test('10 000 nodos: un patch notifica uno; cambiar texto notifica anterior y siguiente', async () => {
  const { nodeRenderStore, renderDocumentStore } = await import('../../../src/editor/state/renderStore.ts');
  const saved = useEditor.getState();
  useEditor.setState({ patches: {}, editingText: null });
  let notifications = 0, documentNotifications = 0;
  const releases = Array.from({ length: 10000 }, (_, i) => nodeRenderStore(`n${i}`).subscribe(() => notifications++));
  releases.push(renderDocumentStore.subscribe(() => documentNotifications++));
  try {
    useEditor.setState({ patches: { n7: { x: 12 } } });
    assert.equal(notifications, 1);
    useEditor.setState({ editingText: 'n3' });
    notifications = 0;
    useEditor.setState({ editingText: 'n9' });
    assert.equal(notifications, 2);
    assert.equal(documentNotifications, 0);
    useEditor.setState({ patches: {} });
    assert.equal(notifications, 3, 'retirar un patch también notifica');
    useEditor.setState({ doc: blankDocument('Otro') });
    assert.equal(notifications, 3);
    assert.equal(documentNotifications, 1);
  } finally { releases.forEach(off => off()); useEditor.setState(saved, true); }
});

test('nodeViewStore: una suscripción por nodo, instantánea estable y despertar solo por su id o su máscara', async () => {
  const { nodeViewStore } = await import('../../../src/editor/state/renderStore.ts');
  const saved = useEditor.getState();
  useEditor.setState({ patches: {}, editingText: null });
  const store = nodeViewStore('g', 'm');
  let calls = 0;
  const off = store.subscribe(() => { calls++; });
  try {
    const first = store.getSnapshot();
    assert.deepEqual(first, { patch: undefined, editing: false, maskPatch: undefined });
    assert.equal(store.getSnapshot(), first, 'sin cambios devuelve el mismo objeto');
    useEditor.setState({ patches: { otro: { x: 1 } } });
    assert.equal(calls, 0, 'un patch ajeno no despierta');
    assert.equal(store.getSnapshot(), first);
    const mask = { x: 2 };
    useEditor.setState({ patches: { m: mask } });
    assert.equal(calls, 1, 'el patch de la máscara despierta');
    assert.equal(store.getSnapshot().maskPatch, mask);
    useEditor.setState({ editingText: 'g' });
    assert.equal(calls, 2);
    assert.equal(store.getSnapshot().editing, true);
    const own = { y: 3 };
    useEditor.setState({ patches: { m: mask, g: own } });
    assert.equal(calls, 3);
    const snap = store.getSnapshot();
    assert.equal(snap.patch, own);
    assert.equal(store.getSnapshot(), snap);
    useEditor.setState({ patches: {}, editingText: null });
    assert.deepEqual(store.getSnapshot(), { patch: undefined, editing: false, maskPatch: undefined });
  } finally {
    off();
    useEditor.setState(saved, true);
  }
  assert.doesNotThrow(() => nodeViewStore('g', undefined).subscribe(() => {})());
});

test('nodeViewStore: own y máscara en el mismo dispatch avisan una vez; retirar, reconectar, cambiar máscara y reutilizar ids', async () => {
  const { nodeViewStore } = await import('../../../src/editor/state/renderStore.ts');
  const saved = useEditor.getState();
  useEditor.setState({ patches: {}, editingText: null });
  const offs: (() => void)[] = [];
  try {
    const store = nodeViewStore('g', 'm');
    let calls = 0;
    const off = store.subscribe(() => { calls++; });
    offs.push(off);
    useEditor.setState({ patches: { g: { x: 1 }, m: { x: 2 } } });
    assert.equal(calls, 1, 'un único aviso con los dos ids cambiados');
    useEditor.setState({ patches: { g: { x: 1 }, m: { x: 2 } }, editingText: 'g' });
    assert.equal(calls, 2, 'patches nuevos y edición en un dispatch: un aviso');

    const same = nodeViewStore('n', 'n');
    let sameCalls = 0;
    offs.push(same.subscribe(() => { sameCalls++; }));
    useEditor.setState({ patches: { n: { x: 1 } } });
    assert.equal(sameCalls, 1, 'máscara con el mismo id no registra dos veces');

    const detached = nodeViewStore('d', undefined);
    let detachedCalls = 0;
    const offDetached = detached.subscribe(() => { detachedCalls++; });
    offDetached();
    useEditor.setState({ patches: { d: { x: 1 } } });
    assert.equal(detachedCalls, 0, 'retirado no avisa');
    offs.push(detached.subscribe(() => { detachedCalls++; }));
    useEditor.setState({ patches: { d: { x: 2 } } });
    assert.equal(detachedCalls, 1, 'reconectado avisa');

    let removedCalls = 0, offRemoved = () => {};
    offs.push(nodeViewStore('r', undefined).subscribe(() => { offRemoved(); }));
    offRemoved = nodeViewStore('r', undefined).subscribe(() => { removedCalls++; });
    offs.push(offRemoved);
    useEditor.setState({ patches: { r: { x: 1 } } });
    assert.equal(removedCalls, 0, 'retirado durante el dispatch no se llama');

    off();
    let oldMask = 0, newMask = 0;
    offs.push(nodeViewStore('g', 'm').subscribe(() => { oldMask++; }));
    const moved = nodeViewStore('g', 'm2');
    offs.push(moved.subscribe(() => { newMask++; }));
    offs.pop()!(); offs.pop()!();
    offs.push(moved.subscribe(() => { newMask++; }));
    useEditor.setState({ patches: { m: { x: 9 } } });
    assert.equal(newMask, 0, 'la máscara anterior ya no despierta');
    useEditor.setState({ patches: { m2: { x: 9 } } });
    assert.equal(newMask, 1);
    assert.equal(oldMask, 0);

    const reused = nodeViewStore('g', undefined);
    let reusedCalls = 0;
    offs.push(reused.subscribe(() => { reusedCalls++; }));
    useEditor.setState({ patches: { g: { x: 5 } }, editingText: 'g' });
    useEditor.setState({ docId: 'otro', doc: blankDocument('Otro'), patches: {}, editingText: null });
    assert.equal(reusedCalls, 2, 'cambiar de documento con el mismo id limpia patch y edición');
    assert.deepEqual(reused.getSnapshot(), { patch: undefined, editing: false, maskPatch: undefined });
  } finally {
    offs.forEach(off => off());
    useEditor.setState(saved, true);
  }
});
