import { readFile } from 'node:fs/promises'
import { Language, Parser, type Node } from 'web-tree-sitter'

export type SwiftNode = Node

let parser: Promise<Parser> | undefined

/** One shared tree-sitter parser for Swift. The grammar is a vendored WebAssembly build, so no Swift toolchain or native module is needed. */
export function swiftParser(): Promise<Parser> {
  return parser ??= (async () => {
    await Parser.init()
    const created = new Parser()
    created.setLanguage(await Language.load(new Uint8Array(await readFile(new URL('./tree-sitter-swift.wasm', import.meta.url)))))
    return created
  })()
}

/** A node's named children, without the nulls the typings allow. */
export const named = (node: SwiftNode | null | undefined): SwiftNode[] => node ? node.namedChildren.filter((child): child is SwiftNode => !!child) : []
