import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// A small library on Sequelize: authors, books, tags through a junction model, members and loans.
// The answer key below was written before the reader existed.
const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15', sequelize: '6.37', pg: '8' } }),
  'lib/db.ts': "import { Sequelize } from 'sequelize'\nexport const sequelize = new Sequelize(process.env.DATABASE_URL!, { dialect: 'postgres', logging: false })\n",
  'models/Author.ts': [
    "import { DataTypes, Model } from 'sequelize'", "import { sequelize } from '../lib/db'",
    'export class Author extends Model { declare id: number; declare name: string }',
    "Author.init({ id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, name: { type: DataTypes.STRING, allowNull: false }, bio: DataTypes.TEXT }, { sequelize, modelName: 'Author' })",
  ].join('\n'),
  'models/Book.ts': [
    "import { DataTypes } from 'sequelize'", "import { sequelize } from '../lib/db'",
    "const Book = sequelize.define('Book', { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, title: { type: DataTypes.STRING, allowNull: false }, authorId: { type: DataTypes.INTEGER, references: { model: 'Authors', key: 'id' } } }, { tableName: 'books' })",
    'export default Book',
  ].join('\n'),
  'models/Member.ts': [
    "import { DataTypes, Model } from 'sequelize'", "import { sequelize } from '../lib/db'",
    'export class Member extends Model { declare id: number; declare email: string }',
    "Member.init({ email: { type: DataTypes.STRING, allowNull: false, unique: true }, fullName: { type: DataTypes.STRING, field: 'full_name' } }, { sequelize, underscored: true })",
  ].join('\n'),
  'models/Loan.ts': [
    "import { DataTypes } from 'sequelize'", "import { sequelize } from '../lib/db'",
    "export const Loan = sequelize.define('Loan', { dueAt: DataTypes.DATE, returned: { type: DataTypes.BOOLEAN, defaultValue: false } }, { freezeTableName: true })",
  ].join('\n'),
  'models/Tag.ts': [
    "import { DataTypes } from 'sequelize'", "import { sequelize } from '../lib/db'",
    "export const Tag = sequelize.define('Tag', { label: { type: DataTypes.STRING, allowNull: false } })",
    "export const BookTag = sequelize.define('BookTag', {}, { tableName: 'book_tags' })",
  ].join('\n'),
  'models/index.ts': [
    "import { sequelize } from '../lib/db'", "import { Author } from './Author'", "import Book from './Book'", "import { Member } from './Member'", "import { Loan } from './Loan'", "import { Tag, BookTag } from './Tag'",
    "Author.hasMany(Book, { foreignKey: 'authorId', as: 'books', onDelete: 'CASCADE' })",
    "Book.belongsTo(Author, { foreignKey: 'authorId', as: 'author' })",
    "Member.hasMany(Loan, { foreignKey: 'memberId', as: 'loans', onDelete: 'CASCADE' })",
    "Loan.belongsTo(Member, { foreignKey: 'memberId', as: 'member' })",
    "Loan.belongsTo(Book, { foreignKey: 'bookId', as: 'book' })",
    "Book.belongsToMany(Tag, { through: BookTag, as: 'tags', foreignKey: 'bookId', otherKey: 'tagId' })",
    "Tag.belongsToMany(Book, { through: BookTag, as: 'books', foreignKey: 'tagId', otherKey: 'bookId' })",
    'export { sequelize, Author, Book, Member, Loan, Tag, BookTag }',
  ].join('\n'),
  'app/api/authors/route.ts': [
    "import { Author, Book } from '../../../models'",
    "export async function GET() { return Response.json(await Author.findAll({ include: [{ model: Book, as: 'books' }], order: [['name', 'ASC']] })) }",
    'export async function POST(req: Request) { const body = await req.json(); return Response.json(await Author.create(body), { status: 201 }) }',
  ].join('\n'),
  'app/api/authors/[id]/route.ts': [
    "import { Author } from '../../../../models'",
    'export async function GET(_: Request, { params }: { params: { id: string } }) { return Response.json(await Author.findByPk(params.id, { include: { all: true } })) }',
    'export async function DELETE(_: Request, { params }: { params: { id: string } }) { await Author.destroy({ where: { id: params.id } }); return new Response(null, { status: 204 }) }',
  ].join('\n'),
  'app/api/books/route.ts': [
    "import { Op } from 'sequelize'", "import { sequelize, Book, Tag } from '../../../models'",
    "export async function GET(req: Request) { const q = new URL(req.url).searchParams.get('q') ?? ''; return Response.json(await Book.findAll({ where: { title: { [Op.iLike]: '%' + q + '%' } }, include: ['author', { model: Tag, as: 'tags', through: { attributes: [] } }] })) }",
    'export async function POST(req: Request) { const body = await req.json()',
    '  const book = await sequelize.transaction(async (t) => { const created = await Book.create(body, { transaction: t }); await created.setTags(body.tags, { transaction: t }); return created })',
    '  return Response.json(book, { status: 201 }) }',
  ].join('\n'),
  'app/api/loans/route.ts': [
    "import { Member, Loan } from '../../../models'",
    'export async function POST(req: Request) { const { email, fullName, bookId, dueAt } = await req.json()',
    '  const [member] = await Member.findOrCreate({ where: { email }, defaults: { fullName } })',
    '  const loan = Loan.build({ memberId: member.id, bookId, dueAt })',
    '  await loan.save()',
    '  return Response.json(loan, { status: 201 }) }',
  ].join('\n'),
  'app/api/loans/[id]/return/route.ts': [
    "import { Loan } from '../../../../../models'",
    'export async function POST(_: Request, { params }: { params: { id: string } }) { const loan = await Loan.findByPk(params.id)',
    "  if (!loan) return Response.json({ error: 'not found' }, { status: 404 })",
    "  await loan.update({ returned: true })",
    '  return Response.json(loan) }',
  ].join('\n'),
  'app/api/members/[id]/loans/route.ts': [
    "import { Member, Book } from '../../../../../models'",
    'export async function GET(_: Request, { params }: { params: { id: string } }) { const member = await Member.findByPk(params.id)',
    "  if (!member) return Response.json({ error: 'not found' }, { status: 404 })",
    "  const loans = await member.getLoans({ include: [{ model: Book, as: 'book' }] })",
    '  const open = await member.countLoans()',
    '  return Response.json({ loans, open }) }',
  ].join('\n'),
  'app/api/stats/route.ts': [
    "import { sequelize, Loan } from '../../../models'",
    "export async function GET() { const [rows] = await sequelize.query('SELECT count(*) FROM books'); const open = await Loan.count({ where: { returned: false } }); return Response.json({ rows, open }) }",
  ].join('\n'),
  'app/api/tags/route.ts': [
    "import { Tag } from '../../../models'",
    'export async function POST(req: Request) { const { labels } = await req.json(); await Tag.bulkCreate(labels.map((label: string) => ({ label })), { ignoreDuplicates: true }); return new Response(null, { status: 204 }) }',
    'export async function PUT(req: Request) { const { label } = await req.json(); await Tag.upsert({ label }); return new Response(null, { status: 204 }) }',
  ].join('\n'),
  'app/actions.ts': [
    "'use server'", "import { sequelize, Author, Book, Member, Loan } from '../models'",
    'export async function renameAuthor(id: number, name: string) { await Author.update({ name }, { where: { id } }) }',
    "export async function overdue() { return Loan.findAll({ where: { returned: false }, include: [{ model: Member, as: 'member' }, { model: Book, as: 'book', include: [{ model: Author, as: 'author' }] }] }) }",
    'export async function anyModel(name: string) { return sequelize.models[name].findAll() }',
  ].join('\n'),
}

test('the Sequelize fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const feature = (method: string, file: string) => facts.features.find(item => item.method === method && item.file === file)!
  const action = (name: string) => facts.features.find(item => item.name === name)!
  const writesOf = (item: (typeof facts.features)[number]) => item.nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort()
  const readsOf = (item: (typeof facts.features)[number]) => [...new Set(item.nodes.filter(node => node.kind === 'read').map(node => node.model))].sort()
  const writes = (method: string, file: string) => writesOf(feature(method, file))
  const reads = (method: string, file: string) => readsOf(feature(method, file))
  const reasons = (method: string, file: string) => feature(method, file).unknowns.map(item => item.reason)

  expect(facts.stack?.map(item => item.id)).toContain('sequelize')
  expect(facts.models.map(model => [model.name, model.mappedName]).sort()).toEqual([
    ['Author', 'Authors'], ['Book', 'books'], ['BookTag', 'book_tags'], ['Loan', 'Loan'], ['Member', 'members'], ['Tag', 'Tags'],
  ])
  const member = facts.models.find(model => model.name === 'Member')!
  expect(member.fields.map(item => [item.name, item.type, item.optional, item.mappedName ?? null])).toEqual([['email', 'STRING', false, null], ['fullName', 'STRING', true, 'full_name']])
  expect(facts.models.find(model => model.name === 'Author')!.fields.find(item => item.name === 'id')!.key).toBe(true)
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to + ':' + link.field).sort()).toEqual([
    'Book>Author:authorId', 'BookTag>Book:bookId', 'BookTag>Tag:tagId', 'Loan>Book:bookId', 'Loan>Member:memberId',
  ])

  expect(reads('GET', 'app/api/authors/route.ts')).toEqual(['Author', 'Book'])
  expect(writes('POST', 'app/api/authors/route.ts')).toEqual(['Author.create'])
  expect(reads('GET', 'app/api/authors/[id]/route.ts')).toEqual(['Author', 'Book'])
  expect(writes('DELETE', 'app/api/authors/[id]/route.ts')).toEqual(['Author.delete', 'Book.delete.cascade'])
  expect(reads('GET', 'app/api/books/route.ts')).toEqual(['Author', 'Book', 'BookTag', 'Tag'])
  // `setTags` replaces the book's rows in the junction model.
  expect(writes('POST', 'app/api/books/route.ts')).toEqual(['Book.create', 'BookTag.create', 'BookTag.delete'])
  expect(reads('POST', 'app/api/loans/route.ts')).toEqual(['Member'])
  expect(writes('POST', 'app/api/loans/route.ts')).toEqual(['Loan.create', 'Member.create'])
  expect(reads('POST', 'app/api/loans/[id]/return/route.ts')).toEqual(['Loan'])
  expect(writes('POST', 'app/api/loans/[id]/return/route.ts')).toEqual(['Loan.update'])
  expect(reads('GET', 'app/api/members/[id]/loans/route.ts')).toEqual(['Book', 'Loan', 'Member'])
  expect(reads('GET', 'app/api/stats/route.ts')).toEqual(['Loan'])
  expect(reasons('GET', 'app/api/stats/route.ts').join(' ')).toContain('raw SQL')
  expect(writes('POST', 'app/api/tags/route.ts')).toEqual(['Tag.create'])
  expect(writes('PUT', 'app/api/tags/route.ts')).toEqual(['Tag.upsert'])
  expect(writesOf(action('renameAuthor'))).toEqual(['Author.update'])
  expect(readsOf(action('overdue'))).toEqual(['Author', 'Book', 'Loan', 'Member'])
  expect(readsOf(action('anyModel'))).toEqual([])
  expect(action('anyModel').unknowns.map(item => item.cause)).toContain('sequelize.model')

  for (const [method, file] of [
    ['GET', 'app/api/authors/route.ts'], ['POST', 'app/api/authors/route.ts'], ['GET', 'app/api/authors/[id]/route.ts'], ['DELETE', 'app/api/authors/[id]/route.ts'],
    ['GET', 'app/api/books/route.ts'], ['POST', 'app/api/books/route.ts'], ['POST', 'app/api/loans/route.ts'], ['POST', 'app/api/loans/[id]/return/route.ts'],
    ['GET', 'app/api/members/[id]/loans/route.ts'], ['POST', 'app/api/tags/route.ts'], ['PUT', 'app/api/tags/route.ts'],
  ]) expect(feature(method, file).unknowns, method + ' ' + file).toEqual([])
  expect(action('renameAuthor').unknowns).toEqual([])
  expect(action('overdue').unknowns).toEqual([])
})
