import { execSync } from 'node:child_process'
import { defineConfig } from 'vitest/config'

const commit = () => { try { return execSync('git rev-parse --short HEAD').toString().trim() } catch { return 'los' } }

export default defineConfig({
  base: './',
  define: { __VERSION__: JSON.stringify(`${new Date().toISOString().slice(0, 10)} ${commit()}`) },
  worker: { format: 'es' },
  test: { include: ['tests/unit/**/*.test.ts'], testTimeout: 30000, hookTimeout: 30000, silent: false },
})
