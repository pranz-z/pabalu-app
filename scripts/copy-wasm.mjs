// tsc copies no data files, so the Dart and Swift grammars are copied next to the compiled reader.
import { copyFile, mkdir } from 'node:fs/promises'

await mkdir('dist/engine/flutter', { recursive: true })
await copyFile('src/engine/flutter/tree-sitter-dart.wasm', 'dist/engine/flutter/tree-sitter-dart.wasm')

await mkdir('dist/engine/swift', { recursive: true })
await copyFile('src/engine/swift/tree-sitter-swift.wasm', 'dist/engine/swift/tree-sitter-swift.wasm')
