// Keep all three minimal install tests on the same deployable API file set.
// The browser and API parse the same explicit, redacted reproduction steps.
export const runtimeFiles = [
  'server', 'scripts/database.mjs', 'src/types.ts', 'src/work/scenario-data.ts', 'src/work/direct.ts',
  'package.json', 'package-lock.json',
]
