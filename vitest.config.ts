import { defineConfig } from 'vitest/config'

const project = (name: string, include: string, testTimeout: number) => ({
  test: { name, include: [include], environment: 'node', testTimeout, hookTimeout: testTimeout },
})

export default defineConfig({
  test: {
    projects: [
      project('unit', 'tests/unit/**/*.test.ts', 60_000),
      project('integration', 'tests/integration/**/*.test.ts', 300_000),
      project('long', 'tests/long/**/*.test.ts', 3_600_000),
    ],
  },
})
