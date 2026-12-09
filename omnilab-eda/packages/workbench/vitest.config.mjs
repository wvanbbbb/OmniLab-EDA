// Plain-object Vitest config (no imports): the DSH build sandbox blocks the
// child-process spawn that Vite's config bundler uses to resolve real paths on
// Windows (spawn EPERM, errno -4048), so this config is kept import-free to be
// loadable without the config-bundling path.
// `test.pool: 'threads'` keeps test workers on worker_threads instead of the
// default forks pool, which cannot spawn child processes in that sandbox.
export default {
  test: {
    pool: 'threads',
  },
}
