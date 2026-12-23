import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
/** Builds the site and publishes a small real world into it, exactly as the workflows do. */
export default function setup(): void {
  const run = (...a: string[]): void => { execFileSync(process.execPath, a, { stdio: 'inherit' }) }
  const data = '.data-e2e'
  if (!existsSync(`${data}/index.json`)) run('src/runner/cli.ts', 'init', '--data', data, '--seed', 'browser-test', '--name', 'Test World', '--burn-in', '40')
  run('node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn')
  rmSync('dist/data', { recursive: true, force: true })
  run('src/runner/cli.ts', 'publish', '--data', data, '--out', 'dist/data')
}
