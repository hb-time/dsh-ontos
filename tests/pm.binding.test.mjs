#!/usr/bin/env node
/**
 * Offline acceptance test for pm/binding.js (record / replay / shadow).
 *
 * Run with: "$DSH_NODE_EXECUTABLE" /opt/dsh/Basic/pm.binding.test.mjs
 * Prints PASS/FAIL per check and exits 1 if any check fails.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PmStore, stableJson } from '../packages/core/src/store.js'
import { makeUri, matter, meta } from '../packages/core/src/core.js'
import { Bindings, BINDING_MODES } from '../packages/core/src/binding.js'

const ALPHA = makeUri('tool', 'alpha')
const BETA = makeUri('tool', 'beta')
const HUB_SELF = makeUri('hub', 'self')

const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-binding-test-'))
const recordingFile = path.join(tmpdir, 'recording.json')

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL  ${name}: ${error?.message ?? error}`)
  }
}

function tool(store, id, extra = {}) {
  return store.upsert(matter({
    uri: makeUri('tool', id),
    kind: 'dsh/tool',
    id,
    label: `${id} tool`,
    traits: ['Runnable'],
    tags: ['demo'],
    spec: { description: `${id} description`, enabled: true },
    status: { healthy: true, calls: 0 },
    meta: meta('test-provider', { binding: 'real' }),
    ...extra,
  }))
}

function seedHub() {
  const store = new PmStore()
  tool(store, 'alpha')
  tool(store, 'beta', { spec: { description: 'beta description', enabled: false } })
  store.upsert(matter({
    uri: HUB_SELF,
    kind: 'dsh/hub',
    id: 'self',
    label: 'Hub self',
    traits: ['Observable'],
    tags: ['core'],
    spec: { node: 'dsh' },
    status: { lifecycle: 'ready' },
    meta: meta('hub-provider', { binding: 'real' }),
  }))
  return { store, providers: new Map() }
}

function allJson(store) {
  return stableJson(store.all())
}

function writes(file, body) {
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
  return file
}

try {
  // ---------------------------------------------------------------- setup --
  const hub = seedHub()
  const { store } = hub
  const baseline = allJson(store)

  check('seed store holds the expected 3 objects', () => {
    assert.equal(store.all().length, 3)
    assert.deepEqual(store.uris().sort(), [ALPHA, BETA, HUB_SELF].sort())
    assert.equal(store.stats().objects, 3)
  })

  // ---------------------------------------------------------- constructor --
  check('Bindings exposes modes and defaults to real', () => {
    assert.deepEqual([...BINDING_MODES], ['real', 'replay', 'shadow'])
    const bindings = new Bindings(hub)
    assert.equal(bindings.mode, 'real')
    assert.equal(bindings.store, store)
    assert.equal(bindings.providers, hub.providers)
    assert.deepEqual(bindings.status(), { mode: 'real', recordedAt: null, objects: 0, shadowWrites: 0, hasSnapshot: false })
  })

  check('Bindings rejects a hub without a store (TypeError)', () => {
    assert.throws(() => new Bindings(undefined), TypeError)
    assert.throws(() => new Bindings({}), TypeError)
    assert.throws(() => new Bindings({ store: {} }), TypeError)
  })

  // ---------------------------------------------------------------- modes --
  check('setMode accepts exactly real / replay / shadow', () => {
    const bindings = new Bindings(hub)
    for (const mode of BINDING_MODES) {
      bindings.setMode(mode)
      assert.equal(bindings.mode, mode)
      assert.equal(bindings.status().mode, mode)
    }
    bindings.setMode('real')
  })

  check('setMode rejects every other mode with TypeError', () => {
    const bindings = new Bindings(hub)
    for (const bad of ['sim', 'Real', 'shadow ', '', null, undefined, 42, {}, []]) {
      assert.throws(() => bindings.setMode(bad), TypeError, `setMode(${JSON.stringify(bad)}) should throw`)
    }
    // An explicit constructor mode must be valid too (undefined means "default").
    for (const bad of ['sim', 'Real', 'shadow ', '', null, 42, {}, []]) {
      assert.throws(() => new Bindings(hub, { mode: bad }), TypeError, `constructor mode ${JSON.stringify(bad)} should throw`)
    }
    assert.equal(new Bindings(hub, { mode: undefined }).mode, 'real', 'undefined constructor mode defaults to real')
    assert.equal(bindings.mode, 'real', 'failed setMode must not change the mode')
  })

  // -------------------------------------------------------------- capture --
  check('capture returns { at, mode, objects } as deep JSON copies', () => {
    const bindings = new Bindings(hub)
    const snapshot = bindings.capture()
    assert.equal(typeof snapshot.at, 'string')
    assert.match(snapshot.at, /^\d+\.\d+@/)
    assert.equal(snapshot.mode, 'real')
    assert.equal(snapshot.objects.length, 3)
    assert.equal(stableJson(snapshot.objects), baseline)
    assert.notEqual(snapshot.objects[0], store.all()[0], 'snapshot objects must not alias store objects')
    snapshot.objects[0].spec.description = 'mutated in the snapshot'
    assert.equal(stableJson(store.all()), baseline, 'mutating a capture must not touch the store')
    assert.equal(bindings.status().hasSnapshot, true)
    assert.equal(bindings.status().objects, 3)
    assert.equal(bindings.status().recordedAt, snapshot.at)
  })

  // ------------------------------------------------------ save / load I/O --
  check('capture -> save -> load round-trips equality (stableJson)', () => {
    const recorder = new Bindings(hub)
    const captured = recorder.capture()
    const savedAt = recorder.save(recordingFile)
    assert.equal(savedAt, path.resolve(recordingFile))
    assert.equal(fs.existsSync(recordingFile), true, 'snapshot file exists')
    assert.equal(fs.readdirSync(tmpdir).filter(name => name.endsWith('.tmp')).length, 0, 'atomic write leaves no .tmp file')
    const onDisk = JSON.parse(fs.readFileSync(recordingFile, 'utf8'))
    assert.deepEqual(Object.keys(onDisk).sort(), ['at', 'mode', 'objects'])
    assert.equal(onDisk.at, captured.at)

    const replay = new Bindings(hub)
    const loaded = replay.load(recordingFile)
    assert.equal(stableJson(loaded.objects), stableJson(captured.objects), 'objects round-trip')
    assert.equal(loaded.at, captured.at, 'timestamp round-trip')
    assert.equal(replay.status().hasSnapshot, true)
    assert.equal(replay.status().recordedAt, captured.at)
    assert.equal(replay.mode, 'real', 'load() must not silently switch mode')
  })

  check('load rejects malformed snapshots with clear Errors', () => {
    const bindings = new Bindings(hub)
    const cases = [
      ['not JSON', () => writes(path.join(tmpdir, 'bad-json.json'), '{ not json')],
      ['non-object root', () => writes(path.join(tmpdir, 'bad-root.json'), '[]')],
      ['missing objects', () => writes(path.join(tmpdir, 'bad-noobjects.json'), '{"at":"1.0@dsh"}')],
      ['objects not array', () => writes(path.join(tmpdir, 'bad-objects.json'), '{"objects":{}}')],
      ['entry without uri', () => writes(path.join(tmpdir, 'bad-entry.json'), '{"objects":[{"kind":"dsh/tool"}]}')],
      ['entry without kind', () => writes(path.join(tmpdir, 'bad-kind.json'), '{"objects":[{"uri":"pm://dsh/tool/a"}]}')],
      ['bad mode', () => writes(path.join(tmpdir, 'bad-mode.json'), '{"mode":"sim","objects":[]}')],
      ['duplicate uri', () => writes(path.join(tmpdir, 'bad-dup.json'), '{"objects":[{"uri":"pm://dsh/tool/a","kind":"dsh/tool"},{"uri":"pm://dsh/tool/a","kind":"dsh/tool"}]}')],
    ]
    for (const [label, makeFile] of cases) {
      const file = makeFile()
      assert.throws(() => bindings.load(file), error => {
        assert.ok(error instanceof Error, `${label}: must throw an Error`)
        assert.match(error.message, /malformed|snapshot|read|JSON/i, `${label}: message must explain the problem, got: ${error.message}`)
        return true
      }, label)
    }
    assert.throws(() => bindings.load(path.join(tmpdir, 'does-not-exist.json')), /cannot read snapshot/i)
    assert.equal(bindings.status().hasSnapshot, false, 'failed loads must not install a snapshot')
  })

  // -------------------------------------------------------- applyTo/replay --
  check('applyTo restores the snapshot exactly, including removing extras', () => {
    const bindings = new Bindings(hub)
    const snapshot = bindings.capture()
    // Drift the live store after the snapshot: mutate alpha, add an extra object.
    tool(store, 'alpha', { spec: { description: 'drifted', enabled: false }, status: { healthy: false, calls: 9 } })
    store.upsert(matter({
      uri: makeUri('job', 'extra'),
      kind: 'dsh/job',
      id: 'extra',
      label: 'Extra job',
      spec: {},
      status: {},
      meta: meta('test-provider'),
    }))
    assert.notEqual(allJson(store), stableJson(snapshot.objects), 'store has drifted from the snapshot')

    const result = bindings.applyTo(store)
    assert.deepEqual(result, { applied: 3, removed: 1 })
    assert.equal(allJson(store), stableJson(snapshot.objects), 'store content must equal the snapshot exactly')
    assert.equal(store.get(makeUri('job', 'extra')), undefined, 'extra object removed')
    assert.equal(store.get(ALPHA).spec.description, 'alpha description')
    assert.equal(store.get(ALPHA).meta.version, 1, 'recorded version identity restored')

    // A fresh store must also be restored byte-for-byte (version/meta/order).
    const fresh = new PmStore()
    const freshResult = bindings.applyTo(fresh)
    assert.deepEqual(freshResult, { applied: 3, removed: 0 })
    assert.equal(allJson(fresh), stableJson(snapshot.objects), 'fresh store matches the snapshot exactly')
  })

  check('applyTo requires a loaded snapshot', () => {
    const bindings = new Bindings(hub)
    assert.throws(() => bindings.applyTo(hub.store), /no snapshot loaded/i)
  })

  check('replaySnapshots switches to replay, filters by URI / URI prefix', () => {
    const bindings = new Bindings(hub)
    bindings.load(recordingFile)
    const all = bindings.replaySnapshots()
    assert.equal(bindings.mode, 'replay')
    assert.equal(all.mode, 'replay')
    assert.equal(all.objects.length, 3)
    assert.equal(bindings.status().hasSnapshot, true)

    const prefixed = bindings.replaySnapshots('pm://dsh/tool/')
    assert.equal(prefixed.objects.length, 2)
    assert.ok(prefixed.objects.every(object => object.uri.startsWith('pm://dsh/tool/')))

    const exact = bindings.replaySnapshots(ALPHA)
    assert.equal(exact.objects.length, 1)
    assert.equal(exact.objects[0].uri, ALPHA)

    exact.objects[0].label = 'mutated by caller'
    assert.equal(bindings.replaySnapshots(ALPHA).objects[0].label, 'alpha tool', 'returned snapshots are copies')
  })

  check('replaySnapshots without a recorded snapshot throws a clear Error', () => {
    const bindings = new Bindings(hub)
    assert.throws(() => bindings.replaySnapshots(), /no recorded snapshot/i)
  })

  // --------------------------------------------------------------- shadow --
  check('shadow writes only touch the shadow layer, never the real store', () => {
    const bindings = new Bindings(hub)
    bindings.setMode('shadow')
    const captured = bindings.capture()
    const before = allJson(store)
    const baseVersion = store.get(ALPHA).meta.version

    const patched = bindings.shadowApply(ALPHA, { spec: { description: 'shadowed' }, status: { healthy: false } })
    assert.equal(patched.mode, 'shadow')
    const changed = patched.objects.find(object => object.uri === ALPHA)
    assert.equal(changed.spec.description, 'shadowed')
    assert.equal(changed.spec.enabled, true, 'merge patch keeps untouched spec fields')
    assert.equal(changed.status.healthy, false)
    assert.equal(changed.meta.binding, 'shadow')
    assert.equal(changed.meta.version, baseVersion + 1)
    assert.equal(patched.objects.filter(object => object.uri === ALPHA).length, 1)
    assert.equal(allJson(store), before, 'real store must remain untouched')
    assert.equal(store.get(ALPHA).meta.version, baseVersion)
    assert.deepEqual(bindings.status().shadowWrites, 1)
    assert.equal(bindings.status().objects, captured.objects.length)
    assert.equal(bindings.status().hasSnapshot, true)

    // Repeated shadow writes accumulate on the shadow layer only.
    const patchedAgain = bindings.shadowApply(ALPHA, { status: { healthy: true }, tags: ['shadowed'] })
    const changedAgain = patchedAgain.objects.find(object => object.uri === ALPHA)
    assert.equal(changedAgain.spec.description, 'shadowed', 'earlier shadow patch is retained')
    assert.equal(changedAgain.status.healthy, true)
    assert.deepEqual(changedAgain.tags, ['shadowed'])
    assert.deepEqual(bindings.status().shadowWrites, 2)
    assert.equal(allJson(store), before, 'real store still untouched after repeated shadow writes')

    // Returning to real mode drops the prediction layer; the store is unchanged.
    bindings.setMode('real')
    assert.equal(bindings.status().shadowWrites, 2, 'shadowWrites is a cumulative counter')
    assert.equal(allJson(store), before)
  })

  check('shadowApply is refused outside shadow mode', () => {
    for (const mode of ['real', 'replay']) {
      const bindings = new Bindings(hub)
      bindings.setMode(mode)
      const result = bindings.shadowApply(ALPHA, { spec: { description: 'nope' } })
      assert.equal(result.ok, false)
      assert.equal(result.code, 'PRECONDITION_FAILED')
      assert.equal(typeof result.hint, 'string')
      assert.equal(allJson(store), baseline, `${mode} mode must not mutate the store`)
    }
  })

  // ----------------------------------------------------------- guardWrite --
  check('guardWrite enforces the mode contract', () => {
    const real = new Bindings(hub)
    assert.deepEqual(real.guardWrite(ALPHA), { ok: true })

    const shadow = new Bindings(hub)
    shadow.setMode('shadow')
    assert.deepEqual(shadow.guardWrite(ALPHA), { ok: true, shadow: true })

    const replay = new Bindings(hub)
    replay.load(recordingFile)
    replay.setMode('replay')
    const guard = replay.guardWrite(ALPHA)
    assert.equal(guard.ok, false)
    assert.equal(guard.code, 'PRECONDITION_FAILED')
    assert.equal(typeof guard.hint, 'string')
    assert.ok(guard.hint.length > 0)
    assert.match(guard.hint, /replay/i)

    // The guard does not depend on the object existing.
    assert.equal(replay.guardWrite('pm://dsh/tool/unknown').code, 'PRECONDITION_FAILED')
  })

  // -------------------------------------------------- record start / stop --
  check('recordStart/capture/recordStop keeps and returns the final capture', () => {
    const recorder = new Bindings(hub)
    const returned = recorder.recordStart()
    assert.equal(returned, recorder, 'recordStart is chainable')
    assert.equal(recorder.recording, true)
    assert.equal(recorder.status().hasSnapshot, false)

    const first = recorder.capture()
    assert.equal(first.objects.length, 3)
    const second = recorder.capture()
    assert.equal(second.objects.length, 3)
    assert.notEqual(first.at, undefined)
    assert.equal(recorder.status().recordedAt, second.at)

    // A capture after the store changed refreshes the in-memory snapshot.
    store.upsert(matter({
      uri: makeUri('job', 'recorded'),
      kind: 'dsh/job',
      id: 'recorded',
      label: 'Recorded job',
      spec: {},
      status: {},
      meta: meta('test-provider'),
    }))
    const third = recorder.capture()
    assert.equal(third.objects.length, 4)
    assert.ok(third.objects.some(object => object.uri === makeUri('job', 'recorded')))
    store.remove(makeUri('job', 'recorded'))

    const final = recorder.recordStop()
    assert.equal(recorder.recording, false)
    assert.equal(final.objects.length, 4, 'recordStop returns the last capture, not a new one')
    assert.equal(final.at, third.at)
    assert.equal(recorder.status().hasSnapshot, true)
    assert.equal(recorder.status().recordedAt, third.at)
    assert.equal(recorder.status().objects, 4)
  })

  check('recordStop without recordStart still yields a usable snapshot', () => {
    const recorder = new Bindings(hub)
    const snapshot = recorder.recordStop()
    assert.equal(snapshot.objects.length, 3)
    assert.equal(recorder.status().hasSnapshot, true)
    assert.equal(recorder.status().recordedAt, snapshot.at)
  })

  check('save requires a snapshot (clear Error)', () => {
    const bindings = new Bindings(hub)
    assert.throws(() => bindings.save(path.join(tmpdir, 'nothing.json')), /nothing to save/i)
    assert.throws(() => bindings.save(''), TypeError)
  })

  // --------------------------------------------------------------- report --
  assert.equal(allJson(store), baseline, 'the whole test run must not leave the store mutated')
} finally {
  fs.rmSync(tmpdir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { name, error } of failures) console.error(`FAILED: ${name}\n  ${error?.stack ?? error}`)
  process.exitCode = 1
} else {
  console.log('ALL BINDING CHECKS PASSED')
}
