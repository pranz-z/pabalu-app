import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { FeatureEvent, ScanSkeleton, scanProject as ScanProject } from '../src/engine/index.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { fixture } from './fixture.js'

const schema = 'model Note {\n id String @id\n title String\n}\nmodel Log {\n id String @id\n}\n'
const prisma = "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n"
const actions = Array.from({ length: 9 }, (_, i) => `export async function step${i}(x: any) {
  if (!x) throw new Error('Missing input ${i}')
  ${i % 3 === 0 ? "await db.note.create({ data: { id: String(x), title: 'a' } })" : i % 3 === 1 ? "await db.log.deleteMany({ where: { id: x } })" : 'return helper(x)'}
}`).join('\n')

const files = {
  'prisma/schema.prisma': schema,
  'lib/db.ts': prisma,
  'lib/helper.ts': "import { db } from './db'\nexport async function helper(x: any) { return db.note.findMany({ where: { title: x } }) }\n",
  'app/actions.ts': "'use server'\nimport { db } from '../lib/db'\nimport { helper } from '../lib/helper'\n" + actions,
  'app/api/notes/route.ts': "import { db } from '../../../lib/db'\nexport async function GET() { return Response.json(await db.note.findMany()) }\nexport async function POST() { return Response.json(await db.note.count()) }\n",
  'app/page.tsx': "import { db } from '../lib/db'\nexport default async function Page() { const notes = await db.note.findMany(); return <p>{notes.length}</p> }\n",
}

// Worker threads need built JavaScript, so these check the compiled engine.
let build = ''
let scanProject: typeof ScanProject
beforeAll(async () => {
  await mkdir(resolve('.work'), { recursive: true })
  build = await mkdtemp(resolve('.work/parallel-scan-'))
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  ;({ scanProject } = await import(pathToFileURL(join(build, 'engine/index.js')).href))
}, 120_000)
afterAll(async () => { if (build) await rm(build, { recursive: true, force: true }) })

test('a scan split across workers gives exactly the result of one thread', async () => {
  const root = fixture(files)
  const single = await scanProject(root, undefined, false, { workers: 1 })
  expect(single.features.length).toBeGreaterThan(9)
  for (const workers of [2, 3, 5]) {
    let used = 0
    const split = await scanProject(root, undefined, false, { workers, onWorkers: count => { used = count } })
    expect(used).toBe(workers)
    expect(JSON.stringify(split)).toBe(JSON.stringify(single))
  }
}, 120_000)

async function streamed(root: string, workers: number) {
  const skeletons: ScanSkeleton[] = []
  const events: FeatureEvent[] = []
  const order: string[] = []
  const facts = await scanProject(root, undefined, false, {
    workers,
    onSkeleton: skeleton => { skeletons.push(skeleton); order.push('skeleton') },
    onFeature: event => { events.push(event); order.push('feature') },
  })
  return { skeletons, events, order, facts }
}

function withoutFeatures(facts: ProjectFacts) {
  const { features: _features, symbolHashes: _hashes, ...rest } = facts
  return rest
}

test('streamed features match the final result on one thread and in workers', async () => {
  const root = fixture(files)
  const plain = await scanProject(root, undefined, false, { workers: 1 })
  for (const workers of [1, 3]) {
    const { skeletons, events, order, facts } = await streamed(root, workers)
    expect(skeletons).toHaveLength(1)
    expect(order[0]).toBe('skeleton')
    const [skeleton] = skeletons
    expect(events.map(event => event.at).sort((a, b) => a - b)).toEqual(skeleton.entries.map((_, at) => at))
    expect(events.map(event => event.id).sort()).toEqual(skeleton.entries.map(entry => entry.id).sort())
    expect(events.filter(event => event.feature).sort((a, b) => a.at - b.at).map(event => event.feature)).toEqual(facts.features)
    const visible = new Set(facts.features.map(feature => feature.id))
    const expected = withoutFeatures(facts)
    const pages = skeleton.facts.pages.map(page => ({ ...page, featureIds: page.featureIds.filter(id => visible.has(id)) }))
    expect({ ...skeleton.facts, pages }).toEqual(expected)
    expect(JSON.stringify(facts)).toBe(JSON.stringify(plain))
  }
}, 120_000)

const laravelMigration = `<?php
use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::create('records', function (Blueprint $table) {
            $table->id();
            $table->string('title');
            $table->timestamps();
        });
    }
    public function down(): void {
        Schema::dropIfExists('records');
    }
};`

test('laravel features arrive with the final result', async () => {
  const root = fixture({
    'composer.json': '{"require":{"laravel/framework":"^12.0"}}',
    'routes/web.php': `<?php
use App\\Http\\Controllers\\Records;
use Illuminate\\Support\\Facades\\Route as Router;
// Router::get('/comment', [Records::class, 'index']);
Router::get('/records', [Records::class, 'index'])->name('records');
Router::post('/records', [Records::class, 'store']);
`,
    'app/Http/Controllers/Records.php': `<?php
namespace App\\Http\\Controllers;
use Illuminate\\Support\\Facades\\DB as Database;
use App\\Models\\Record;
class Records extends Controller {
    public function index() {
        return Database::table('records')->where('id', 1)->get();
    }
    public function store() {
        return Record::create(['title' => 'alpha']);
    }
}
`,
    'app/Models/Record.php': `<?php
namespace App\\Models;
use Illuminate\\Database\\Eloquent\\Model;
class Record extends Model {
    protected $table = 'records';
    protected $fillable = ['title'];
}
`,
    'database/migrations/0001_create_records.php': laravelMigration,
    'vendor/lost.php': '<?php throw new Exception("Never execute PHP");',
  })
  const { skeletons, events, facts } = await streamed(root, 1)
  expect(skeletons).toHaveLength(1)
  expect(skeletons[0].entries).toEqual([])
  expect(events).toEqual([])
  expect(facts.features.map(feature => feature.method + ' ' + feature.route)).toEqual(['GET /records', 'POST /records'])
  expect(JSON.stringify(facts)).toBe(JSON.stringify(await scanProject(root, undefined, false, { workers: 1 })))
})
