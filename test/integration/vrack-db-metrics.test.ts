/**
 * Integration tests for the legacy `VrackDbMetrics` engine (backed by
 * `vrack-db`, in-memory). Boots a real MainProcess with the `DeviceMetrics`
 * bootstrap entry pointed at `vrack2-core.VrackDbMetrics` and verifies the
 * engine contract against a live vrack-db `SingleDB`: writes from devices,
 * `has()` (pre-created exact declarations, lazy group members / unknown
 * names), the seconds `read()` contract (shared with JournalDbMetrics), and
 * a clean stop.
 */
import { describe, it, expect } from 'vitest'
import { makeMP, useTmpDir } from './service-helpers'
import { VrackDbMetrics } from 'vrack2-core'

useTmpDir()

const makeMPv = (devices: any[]) => makeMP(
    { devices, connections: [] },
    { DeviceMetrics: { path: 'vrack2-core.VrackDbMetrics', options: {} } },
)

describe('VrackDbMetrics (vrack-db engine)', () => {

    it('is instantiated as the DeviceMetrics boot class with a live SingleDB', async () => {
        const mp = makeMPv([{ id: 'Counter1', type: 'testkit.Counter', options: {} }])
        await mp.run()
        const dm = mp.Bootstrap.getBootClass('DeviceMetrics', VrackDbMetrics)
        expect(dm).toBeInstanceOf(VrackDbMetrics)
        // exact declarations pre-create the series at device registration (before any write)
        expect(dm.has('Counter1', 'count')).toBe(true)
        expect(dm.DB.has('counter1.count')).toBe(true)
        await mp.stop()
    })

    it('writes device metrics into vrack-db and reads them back (seconds time unit)', async () => {
        const mp = makeMPv([{ id: 'Counter1', type: 'testkit.Counter', options: { scale: 1 } }])
        await mp.run()
        const dm = mp.Bootstrap.getBootClass('DeviceMetrics', VrackDbMetrics)
        const c: any = mp.Container.devices['Counter1']

        c.ports.input.data.push(5)
        expect(dm.has('Counter1', 'count')).toBe(true)
        expect(dm.has('Counter1', 'missing')).toBe(false)

        // Both engines share the seconds read contract (vrack-db base Interval,
        // MTU = second — same unit as JournalDbMetrics).
        const nowS = Math.floor(Date.now() / 1_000)
        const res = dm.read('Counter1', 'count', 'now-10m:now', '15s')
        expect(res.relevant).toBe(true)
        expect(Math.abs(res.end - nowS)).toBeLessThanOrEqual(15)
        expect(res.rows.some((r: any) => r.value === 5)).toBe(true)
        expect(res.rows.filter((r: any) => r.value !== null).length).toBe(1)
        expect(res.rows.every((r: any) => r.time > 0 && r.time < 1e11)).toBe(true) // seconds, not ms
        await mp.stop()
    })

    it('Graphite-style period strings work against the in-memory db', async () => {
        const mp = makeMPv([{ id: 'Lamp1', type: 'testkit.Lamp', options: {} }])
        await mp.run()
        const dm = mp.Bootstrap.getBootClass('DeviceMetrics', VrackDbMetrics)
        const l: any = mp.Container.devices['Lamp1']

        l.ports.input.on.push(1)
        const res = dm.read('Lamp1', 'brightness', 'now-1h:now', '15m')
        expect(res.relevant).toBe(true)
        expect(res.rows.some((r: any) => r.value === 200)).toBe(true)

        const empty = dm.read('Lamp1', 'missing', 'now-1h:now', '15m')
        expect(empty.relevant).toBe(false)
        await mp.stop()
    })

    it('creates series lazily on first write for group members and unknown names', async () => {
        const mp = makeMPv([{ id: 'Counter1', type: 'testkit.Counter', options: {} }])
        await mp.run()
        const dm = mp.Bootstrap.getBootClass('DeviceMetrics', VrackDbMetrics)
        const c: any = mp.Container.devices['Counter1']

        // known group members arrive as exact registration paths -> pre-created;
        // unknown names have no series until the first write
        expect(dm.has('Counter1', 'dyn.extra')).toBe(true)
        expect(dm.has('Counter1', 'dyn.other')).toBe(false)

        await c.metric('dyn.extra', 7)
        await c.metric('dyn.other', 11) // undeclared name: created on the fly
        expect(dm.has('Counter1', 'dyn.extra')).toBe(true)
        expect(dm.has('Counter1', 'dyn.other')).toBe(true)

        const res = dm.read('Counter1', 'dyn.other', 'now-10m:now', '15s')
        expect(res.relevant).toBe(true)
        expect(res.rows.some((r: any) => r.value === 11)).toBe(true)
        await mp.stop()
    })
})
