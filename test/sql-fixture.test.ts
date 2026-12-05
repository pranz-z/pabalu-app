import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// A small shop on MySQL. The answer key below was written before the first scan.
const schema = [
  'CREATE TABLE customers (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(190) NOT NULL UNIQUE, name VARCHAR(100));',
  'CREATE TABLE orders (id INT AUTO_INCREMENT PRIMARY KEY, customer_id INT NOT NULL, total DECIMAL(10,2), CONSTRAINT fk_o_c FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE);',
  'CREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT NOT NULL, sku VARCHAR(40), FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE);',
  'CREATE TABLE audit_log (id INT AUTO_INCREMENT PRIMARY KEY, note TEXT);',
  'CREATE TABLE products (id INT PRIMARY KEY, sku VARCHAR(40), stock INT);',
  'CREATE TRIGGER products_audit AFTER UPDATE ON products FOR EACH ROW INSERT INTO audit_log (note) VALUES (\'changed\');',
].join('\n')

const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15', mysql2: '3' } }),
  'db/migrations/001_init.sql': schema,
  'lib/db.ts': "import mysql from 'mysql2/promise'\nexport const pool = mysql.createPool({ uri: process.env.DATABASE_URL })\n",
  'app/actions.ts': [
    "'use server'", "import { pool } from '../lib/db'",
    "export async function listCustomers() { const [rows] = await pool.query('SELECT id, email FROM customers ORDER BY id'); return rows }",
    "export async function orderTotals() { const [rows] = await pool.query('SELECT c.name, SUM(o.total) AS t FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.name'); return rows }",
    "export async function placeOrder(customer: number, sku: string) { const conn = await pool.getConnection(); try { await conn.beginTransaction(); const [r]: any = await conn.execute('INSERT INTO orders (customer_id, total) VALUES (?, ?)', [customer, 0]); await conn.execute('INSERT INTO order_items (order_id, sku) VALUES (?, ?)', [r.insertId, sku]); await conn.commit() } catch (e) { await conn.rollback(); throw e } finally { conn.release() } }",
    "export async function removeCustomer(id: number) { await pool.execute('DELETE FROM customers WHERE id = ?', [id]) }",
    "export async function restock(sku: string) { await pool.execute('UPDATE products SET stock = stock + 1 WHERE sku = ?', [sku]) }",
    "export async function upsertProduct(id: number, sku: string) { await pool.execute('INSERT INTO products (id, sku, stock) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE sku = VALUES(sku)', [id, sku]) }",
    "export async function byTable(table: string) { const [rows] = await pool.query(`SELECT * FROM ${table}`); return rows }",
    "export async function ghost() { await pool.query('SELECT * FROM missing_table') }",
  ].join('\n'),
}

test('the SQL fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const feature = (name: string) => facts.features.find(item => item.name === name)!
  const writes = (name: string) => feature(name).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort()
  const reads = (name: string) => feature(name).nodes.filter(node => node.kind === 'read').map(node => node.model).sort()
  const reasons = (name: string) => feature(name).unknowns.map(item => item.reason)

  expect(facts.models.map(model => model.name).sort()).toEqual(['audit_log', 'customers', 'order_items', 'orders', 'products'])
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to).sort()).toEqual(['order_items>orders', 'orders>customers'])
  expect(reads('listCustomers')).toEqual(['customers'])
  expect(reads('orderTotals')).toEqual(['customers', 'orders'])
  expect(writes('placeOrder')).toEqual(['order_items.create', 'orders.create'])
  expect(writes('removeCustomer')).toEqual(['customers.delete', 'order_items.delete.cascade', 'orders.delete.cascade'])
  expect(writes('restock')).toEqual(['products.update'])
  expect(reasons('restock').join(' ')).toContain('trigger')
  expect(writes('upsertProduct')).toEqual(['products.upsert'])
  expect(reasons('upsertProduct').join(' ')).toContain('trigger')
  expect(writes('byTable')).toEqual([])
  expect(reasons('byTable').join(' ')).toContain("couldn't resolve the SQL text")
  expect(reasons('ghost').join(' ')).toContain("isn't in the migrations")
  for (const name of ['listCustomers', 'orderTotals', 'placeOrder', 'removeCustomer']) expect(reasons(name)).toEqual([])
})
