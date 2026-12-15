// tsc copies no data files, so the Dart grammar is copied next to the compiled reader.
import { copyFile, mkdir } from 'node:fs/promises'

await mkdir('dist/engine/flutter', { recursive: true })
await copyFile('src/engine/flutter/tree-sitter-dart.wasm', 'dist/engine/flutter/tree-sitter-dart.wasm')
