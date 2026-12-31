import {existsSync} from 'node:fs'
// Keep all three minimal install tests on the same deployable API file set.
// The browser and API parse the same explicit, redacted reproduction steps.
export const runtimeFiles = [
  'server', 'scripts/database.mjs', 'src/types.ts', 'src/roles.ts', 'src/knowledge.ts', 'src/work/scenario-data.ts', 'src/work/direct.ts', 'src/work/blockers.ts',
  ...(existsSync(new URL('../src/wh/plan.ts',import.meta.url))?['src/wh/plan.ts']:[]),
  'src/skill-topics.ts', 'package.json', 'package-lock.json',
]
