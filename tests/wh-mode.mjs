import {existsSync} from 'node:fs'
import test from 'node:test'
import {hoursAvailable} from '../server/optional-hours.ts'

// Keep the workbench, delivery, Bug and no-module tests active in either build.
// A partial source checkout must still surface a missing import in the model tests.
export const hasWhSource = ['../src/wh/','../server/wh/'].some(dir => existsSync(new URL(dir, import.meta.url)))
export const withHours = hoursAvailable()
export const testModel = hasWhSource ? test : test.skip
export const testHours = withHours ? test : test.skip
