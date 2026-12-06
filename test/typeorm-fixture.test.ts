import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// A small shop on TypeORM. The answer key below was written before the first scan.
const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15', typeorm: '0.3', 'reflect-metadata': '0.2' } }),
  'src/entities/Customer.ts': "import { Entity, PrimaryGeneratedColumn, Column, OneToMany } from 'typeorm'\nimport { Order } from './Order'\n@Entity({ name: 'customers' }) export class Customer {\n  @PrimaryGeneratedColumn('uuid') id!: string\n  @Column({ unique: true }) email!: string\n  @Column({ nullable: true }) name?: string\n  @OneToMany(() => Order, o => o.customer) orders!: Order[]\n}\n",
  'src/entities/Order.ts': "import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, OneToMany } from 'typeorm'\nimport { Customer } from './Customer'\nimport { OrderItem } from './OrderItem'\n@Entity() export class Order {\n  @PrimaryGeneratedColumn() id!: number\n  @Column('decimal') total!: number\n  @ManyToOne(() => Customer, c => c.orders, { onDelete: 'CASCADE' }) customer!: Customer\n  @OneToMany(() => OrderItem, i => i.order) items!: OrderItem[]\n}\n",
  'src/entities/OrderItem.ts': "import { Entity, PrimaryGeneratedColumn, Column, ManyToOne } from 'typeorm'\nimport { Order } from './Order'\nimport { Product } from './Product'\n@Entity() export class OrderItem {\n  @PrimaryGeneratedColumn() id!: number\n  @Column() quantity!: number\n  @ManyToOne(() => Order, o => o.items, { onDelete: 'CASCADE' }) order!: Order\n  @ManyToOne(() => Product, { eager: true }) product!: Product\n}\n",
  'src/entities/Product.ts': "import { Entity, PrimaryColumn, Column } from 'typeorm'\n@Entity() export class Product {\n  @PrimaryColumn() sku!: string\n  @Column() stock!: number\n}\n",
  'src/db.ts': "import 'reflect-metadata'\nimport { DataSource } from 'typeorm'\nimport { Customer } from './entities/Customer'\nimport { Order } from './entities/Order'\nimport { OrderItem } from './entities/OrderItem'\nimport { Product } from './entities/Product'\nconst source = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL, entities: [Customer, Order, OrderItem, Product] })\nlet ready: Promise<DataSource> | undefined\nexport function db() { return (ready ??= source.initialize()) }\n",
  'app/api/customers/route.ts': [
    "import { db } from '../../../src/db'", "import { Customer } from '../../../src/entities/Customer'", "import { ILike } from 'typeorm'",
    "export async function GET(req: Request) { const q = new URL(req.url).searchParams.get('q') ?? ''; const source = await db(); return Response.json(await source.getRepository(Customer).find({ where: { name: ILike('%' + q + '%') }, order: { email: 'ASC' } })) }",
    "export async function POST(req: Request) { const source = await db(); const body = await req.json(); const repo = source.getRepository(Customer); return Response.json(await repo.save(repo.create(body))) }",
  ].join('\n'),
  'app/api/customers/[id]/route.ts': [
    "import { db } from '../../../../src/db'", "import { Customer } from '../../../../src/entities/Customer'",
    "export async function GET(_: Request, { params }: { params: { id: string } }) { const source = await db(); return Response.json(await source.getRepository(Customer).findOne({ where: { id: params.id }, relations: { orders: { items: true } } })) }",
    "export async function DELETE(_: Request, { params }: { params: { id: string } }) { const source = await db(); await source.getRepository(Customer).delete(params.id); return new Response(null, { status: 204 }) }",
  ].join('\n'),
  'app/api/checkout/route.ts': [
    "import { db } from '../../../src/db'", "import { Order } from '../../../src/entities/Order'", "import { OrderItem } from '../../../src/entities/OrderItem'", "import { Product } from '../../../src/entities/Product'",
    "export async function POST(req: Request) { const source = await db(); const body = await req.json()",
    "  await source.transaction(async manager => { const order = await manager.save(Order, { total: body.total, customer: { id: body.customer } }); await manager.save(OrderItem, { order, product: { sku: body.sku }, quantity: 1 }); await manager.decrement(Product, { sku: body.sku }, 'stock', 1) })",
    "  return Response.json({ ok: true }) }",
  ].join('\n'),
  'app/api/report/route.ts': [
    "import { db } from '../../../src/db'", "import { Order } from '../../../src/entities/Order'",
    "export async function GET() { const source = await db(); const rows = await source.getRepository(Order).createQueryBuilder('o').leftJoinAndSelect('o.customer', 'c').where('o.total > :t', { t: 100 }).getMany(); return Response.json(rows) }",
  ].join('\n'),
  'app/api/purge/route.ts': [
    "import { db } from '../../../src/db'", "import { Product } from '../../../src/entities/Product'",
    "export async function POST(req: Request) { const source = await db(); const { table } = await req.json(); await source.query(`DELETE FROM ${table}`); await source.createQueryBuilder().delete().from(Product).where('stock = 0').execute(); return new Response(null, { status: 204 }) }",
  ].join('\n'),
}

test('the TypeORM fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const feature = (method: string, file: string) => facts.features.find(item => item.method === method && item.file === file)!
  const writes = (method: string, file: string) => feature(method, file).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort()
  const reads = (method: string, file: string) => feature(method, file).nodes.filter(node => node.kind === 'read').map(node => node.model).sort()
  const reasons = (method: string, file: string) => feature(method, file).unknowns.map(item => item.reason)

  expect(facts.models.map(model => model.name).sort()).toEqual(['Customer', 'Order', 'OrderItem', 'Product'])
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to).sort()).toEqual(['Order>Customer', 'OrderItem>Order', 'OrderItem>Product'])
  expect(reads('GET', 'app/api/customers/route.ts')).toEqual(['Customer'])
  expect(writes('POST', 'app/api/customers/route.ts')).toEqual(['Customer.upsert'])
  // Orders and their items, and the product that OrderItem always loads.
  expect(reads('GET', 'app/api/customers/[id]/route.ts')).toEqual(['Customer', 'Order', 'OrderItem', 'Product'])
  expect(writes('DELETE', 'app/api/customers/[id]/route.ts')).toEqual(['Customer.delete', 'Order.delete.cascade', 'OrderItem.delete.cascade'])
  expect(writes('POST', 'app/api/checkout/route.ts')).toEqual(['Order.upsert', 'OrderItem.upsert', 'Product.update'])
  expect(reads('GET', 'app/api/report/route.ts')).toEqual(['Customer', 'Order'])
  expect(writes('POST', 'app/api/purge/route.ts')).toEqual(['Product.delete'])
  expect(reasons('POST', 'app/api/purge/route.ts').join(' ')).toContain('raw SQL')
  for (const [method, file] of [['GET', 'app/api/customers/route.ts'], ['POST', 'app/api/customers/route.ts'], ['GET', 'app/api/customers/[id]/route.ts'], ['DELETE', 'app/api/customers/[id]/route.ts'], ['POST', 'app/api/checkout/route.ts'], ['GET', 'app/api/report/route.ts']]) {
    expect(reasons(method, file)).toEqual([])
  }
})
