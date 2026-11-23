import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { diagramSummary } from '../src/explain/index.js'
import { fixture } from './fixture.js'

const composer = '{"require":{"laravel/framework":"^12.0"}}'
const migration = `<?php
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

test('routes Laravel endpoints through controllers to migration-backed query builder and Eloquent operations', async () => {
  const facts = await scanProject(fixture({
    'composer.json': composer,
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
    'database/migrations/0001_create_records.php': migration,
    'vendor/lost.php': '<?php throw new Exception("Never execute PHP");',
  }))
  expect(facts.stack?.map(item => item.id)).toEqual(['laravel'])
  expect(facts.features.map(item => item.method + ' ' + item.route)).toEqual(['GET /records','POST /records'])
  expect(facts.features[0]).toMatchObject({ reads:['records'], writes:[], unknowns:[] })
  expect(facts.features[0].nodes).toContainEqual(expect.objectContaining({ kind:'read', file:'app/Http/Controllers/Records.php', line:7 }))
  expect(facts.features[1]).toMatchObject({ reads:[], writes:[{ model:'records', op:'create' }], unknowns:[] })
  expect(facts.models).toMatchObject([{ name:'records', fields:[{ name:'id', key:true }, { name:'title' }, { name:'created_at' }, { name:'updated_at' }] }])
  expect(diagramSummary(facts, 'map').join(' ')).toContain('Laravel')
})

test('reports unsupported Laravel bindings or calls and keeps unproved effects off the graph', async () => {
  const facts = await scanProject(fixture({
    'composer.json': composer,
    'routes/api.php': `<?php
use App\\Http\\Controllers\\Records;
use Illuminate\\Support\\Facades\\Route;
Route::post('/records', [Records::class, 'store']);
Route::get('/missing', [Records::class, 'missing']);
Route::prefix('admin')->group(function () { Route::get('/hidden', [Records::class, 'store']); });
`,
    'app/Http/Controllers/Records.php': `<?php
namespace App\\Http\\Controllers;
use Illuminate\\Support\\Facades\\DB;
class Records {
    public function store($table) {
        return DB::table($table)->delete();
    }
}
`,
    'database/migrations/0001_create_records.php': migration,
  }))
  expect(facts.features.map(item => item.route)).toEqual(['/records','/missing'])
  for (const feature of facts.features) {
    expect(feature.reads).toEqual([])
    expect(feature.writes).toEqual([])
    expect(feature.unknowns).toHaveLength(1)
  }
  expect(facts.features[0].unknowns[0]).toMatchObject({ file:'app/Http/Controllers/Records.php', line:6 })
  expect(facts.features[1].unknowns[0]).toMatchObject({ file:'routes/api.php', line:5 })
  expect(facts.diagnostics).toContainEqual(expect.objectContaining({ file:'routes/api.php', line:6, message:expect.stringMatching(/route registration/) }))
})

test('uses supported Eloquent builders and stops tracing after an unconditional PHP exit', async () => {
  const facts = await scanProject(fixture({
    'composer.json': composer,
    'routes/web.php': `<?php
use App\\Http\\Controllers\\Records;
use Illuminate\\Support\\Facades\\Route;
Route::get('/records', [Records::class, 'index']);
`,
    'app/Http/Controllers/Records.php': `<?php
namespace App\\Http\\Controllers;
use Illuminate\\Support\\Facades\\DB;
use App\\Models\\Record;
class Records {
    public function index() {
        Record::query()->get();
        throw new \\RuntimeException('stopped');
        DB::table('records')->delete();
    }
}
`,
    'app/Models/Record.php': `<?php
namespace App\\Models;
use Illuminate\\Database\\Eloquent\\Model;
class Record extends Model {
    protected $table = 'records';
}
`,
    'database/migrations/0001_create_records.php': migration,
  }))
  expect(facts.features[0].reads).toEqual(['records'])
  expect(facts.features[0].writes).toEqual([])
})
