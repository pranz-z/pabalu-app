function helperChain(prefix: string, count: number) {
  const wrappers = Array.from({ length: 5 }, (_, index) =>
    `${index === 0 ? 'export ' : ''}function ${prefix}${index}() { return ${prefix}${index + 1}() }`)
  return [...wrappers, `function ${prefix}5() {`, 'db.book.findMany()\n'.repeat(count), '}'].join('\n')
}

export function largeProjectFiles(): Record<string, string> {
  const actions = Array.from({ length: 60 }, (_, index) =>
    `export async function openShelf${index}() { ${index === 0 ? 'loadInventory' : index <= 26 ? 'loadShelf' : 'loadSection'}0() }`)
  return {
    'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
    'app/actions.ts': ["'use server'", "import {loadInventory0,loadShelf0,loadSection0} from '../helpers'", ...actions].join('\n'),
    'helpers.ts': ["import {PrismaClient} from '@prisma/client'", 'const db = new PrismaClient()',
      helperChain('loadInventory', 1399), helperChain('loadShelf', 186), helperChain('loadSection', 185)].join('\n'),
  }
}
