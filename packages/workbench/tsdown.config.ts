import { builtinModules } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { UserConfig } from 'tsdown'

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map(id => `node:${id}`)])

/** Reject Node builtins in the browser bundle. */
function purityGatePlugin(): NonNullable<UserConfig['plugins']> {
  return { name: 'workbench-browser-purity', resolveId(source: string) {
    if (source === '@omnilab-eda/eda-bridge' || source.startsWith('@omnilab-eda/eda-bridge/')) throw new Error('Server EDA bridge in browser: ' + source)
    if (NODE_BUILTINS.has(source)) throw new Error('Node builtin in browser: ' + source)
    return null
  } }
}

/**
 * CSS virtual module (better-sidebar 同款方案): inline the stylesheet as a
 * runtime `<style data-plugin>` tag instead of emitting a separate css asset.
 * The client bundle must stay one self-contained JS file under the
 * `__ModuleLoader__` wrapper contract, and tsdown's built-in css pipeline
 * (`@tsdown/css`) is deliberately not added as a dependency — its css-guard
 * rejects .css imports, so this plugin resolves them first and rewrites the
 * module id away from the `.css` suffix.
 */
function cssInlinePlugin(): NonNullable<UserConfig['plugins']> {
  const PREFIX = '\0dsh-serial-css:'
  return {
    name: 'dsh-serial-client-css-inline',
    resolveId(source: string, importer?: string) {
      if (!source.endsWith('.css')) return null
      const from = importer !== undefined && importer !== '' ? dirname(importer) : resolve('src/client')
      return PREFIX + resolve(from, source).replace(/\.css$/, '')
    },
    load(id: string) {
      if (!id.startsWith(PREFIX)) return null
      const file = `${id.slice(PREFIX.length)}.css`
      const css = readFileSync(file, 'utf8')
      const tagId = `dsh-serial/${file.split(/[\\/]/).pop()}`
      return [
        `const css = ${JSON.stringify(css)};`,
        `const tagId = ${JSON.stringify(tagId)};`,
        `if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']') === null) {`,
        `  const tag = document.createElement('style');`,
        `  tag.dataset.plugin = 'dsh-serial';`,
        `  tag.dataset.pluginCss = tagId;`,
        `  tag.textContent = css;`,
        `  document.head.appendChild(tag);`,
        `}`,
        `export default css;`,
      ].join('\n')
    },
  }
}

function standaloneBundle(): UserConfig {
  return {
    entry: { window: 'src/client/standalone.ts' },
    outDir: 'lib',
    format: 'iife',
    platform: 'browser',
    dts: false,
    sourcemap: true,
    clean: false,
    external: [],
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
      'import.meta.resolve': 'undefined',
    },
    inputOptions: {
      resolve: { conditionNames: ['browser', 'import', 'require', 'default'] },
    },
    noExternal: () => true, // react/react-dom 一并内联——独立窗口没有平台模块表
    plugins: [cssInlinePlugin(), purityGatePlugin()],
    outputOptions: {
      entryFileNames: 'window.js',
      codeSplitting: false,
    },
  }
}

export default [
  ...['index', 'cli'].map(entry => ({
    entry: { [entry]: `src/${entry}.ts` },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    external: ['@omnilab-eda/eda-bridge'],
    fixedExtension: false,
    outputOptions: { codeSplitting: false },
    dts: false,
    clean: false,
  } satisfies UserConfig)),
  standaloneBundle(),
] satisfies UserConfig[]
