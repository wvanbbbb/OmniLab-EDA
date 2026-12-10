// Import-free config also runs in Windows environments without process spawning.
export default {
  test: { pool: 'threads', maxWorkers: 2, include: ['tests/**/*.spec.ts'] },
  cacheDir: './node_modules/.vite',
}
