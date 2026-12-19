# Sequelize reader: design

Roadmap 2.4 ("Sequelize, Knex and Kysely, by demand"). This note covers Sequelize only. Knex and Kysely are built in parallel elsewhere.

## Goal

Read Sequelize models, associations and model calls in Next.js App Router server code, the way the TypeORM reader reads entities. Hand-written on ts-morph, no new runtime dependency, nothing run. Anything Pabalu can't follow is an unknown with a place, never a guess.

## Where the code lives

- `src/engine/sequelize/models.ts`: the static pre-pass. Reads models and associations into a catalog.
- `src/engine/sequelize/names.ts`: default table names (see below).
- `src/engine/sequelize/calls.ts`: what the walker does with a Sequelize value.
- Shared files get only registration lines: the stack id, the value kind, the dispatch in `invocations.ts`, the context field, cause codes, the sweep and foreign-data hooks, and the stack name.

## Models

A model is one of:

1. `x.define('Name', { ...attributes }, { ...options })`, where `x` is a `new Sequelize(...)` (followed through imports) or a function parameter whose name contains `sequelize` (the `module.exports = (sequelize, DataTypes) => ...` factory style).
2. `class Name extends Model { }` with `Name.init({ ...attributes }, { sequelize, ...options })` in the same file, `Model` imported from `sequelize`. The model name is `modelName` when it is a literal, else the class name.
3. A `sequelize-typescript` class: `@Table` on a class that extends `Model` from `sequelize-typescript`; `@Column` properties are fields, and `@BelongsTo`, `@HasMany`, `@HasOne` and `@BelongsToMany` are associations.

Attributes are read from an object literal: `{ name: DataTypes.STRING }` or `{ name: { type, allowNull, primaryKey, defaultValue, field, references } }`. A field is optional unless `allowNull: false` or `primaryKey: true`. Attributes Sequelize adds by itself (`id`, `createdAt`, `updatedAt`, foreign keys from associations) are not listed: only what the code declares. An attribute object Pabalu can't read (a spread, a variable) becomes a diagnostic, and the model keeps the fields it could read.

A model name defined twice, or the same as a model from another reader, is a diagnostic and the second one is dropped.

## Table names

`tableName` when it is a literal. Otherwise Sequelize's own default: the model name if `freezeTableName` is true, else `Utils.pluralize(modelName)` (the `inflection` package), underscored if `underscored` is true. Options in `new Sequelize(..., { define: { ... } })` apply to every model; when they can't be read, no default name is computed.

Pabalu does not ship `inflection`. It computes the plural only where the English rule is regular and `inflection` gives the same answer:

- ends in a consonant + `y` → `ies` (`Category` → `Categories`);
- ends in `ss`, `x`, `ch` or `sh` → add `es` (`Address` → `Addresses`, `Box` → `Boxes`);
- any other ending in a letter not listed below → add `s` (`User` → `Users`).

Endings where `inflection` has special rules are left alone: the model gets no table name and a diagnostic says so. These are names ending in `s` (other than `ss`), `z`, `o`, `f`, `fe`, `man`, `person`, `child`, `ix`, `ex`, `is`, `us`, `um`, `ouse`, `quy`, `goose`, `ta`, `ia`, `i`, the words `ox`, `mice`, `lice`, `people`, `men`, `women`, `children` and `oxen`, and the uncountable words (`equipment`, `information`, `rice`, `money`, `species`, `series`, `fish`, `sheep`, `moose`, `deer`, `news`). The case of the name is kept. Underscoring turns `OrderItems` into `order_items`, and is skipped (no table name) when the name has two capitals in a row.

## Associations

`A.hasMany(B, opts)`, `A.hasOne(B, opts)`, `A.belongsTo(B, opts)` and `A.belongsToMany(B, { through })`, anywhere in the project (a file that only imports the models counts too), where `A` and `B` resolve statically to models in the catalog. An association whose sides can't be resolved is a diagnostic.

- `belongsTo`: A holds the foreign key. Relation `A → B`.
- `hasMany`, `hasOne`: B holds it. Relation `B → A`.
- `belongsToMany`: with `through` a model (or a string naming one), relations `through → A` and `through → B`. With `through` a string that names no model, no relation is drawn, and reads or writes through it are unknowns.
- The relation's field is `foreignKey` when it is a literal (or `{ name }`). Without one it is, for `belongsTo`, `as` or else the target's name; for `hasMany` and `hasOne`, the source's name; for `belongsToMany`, the side's model name (`otherKey` names the second side). Two associations that draw the same pair with the same field draw one relation; a defaulted field is dropped when the same pair is drawn again.
- `as` is kept for `include` and accessor methods. `onDelete: 'CASCADE'` is kept for cascading deletes.

## Calls

A new value kind: `{ kind: 'sequelize', role: 'db' | 'model' | 'instance' | 'transaction', model?, origin? }`.

- `new Sequelize(...)` is a `db`. `db.define(...)` gives the model of that call. `db.models.X` and `db.model('X')` give model `X`.
- A model class in the catalog behaves as a `model` when one of its static members is read that the class doesn't declare itself.
- Model reads: `findAll`, `findOne`, `findByPk`, `findAndCountAll`, `count`, `max`, `min`, `sum`, `aggregate`. They read the model and every model reached by `include`.
- Model writes: `create` (create), `bulkCreate` (create; upsert with `updateOnDuplicate`), `update`, `increment`, `decrement`, `restore` (update), `destroy`, `truncate` (delete, plus `onDelete: 'CASCADE'` deletes), `upsert` (upsert), `findOrCreate` and `findCreateFind` (read and create).
- Results are instances: `findAll` an array of them, `findAndCountAll` `{ rows, count }`, `findOrCreate` `[instance, created]`. Instance writes: `save` (create on a `build` or `new` instance, update on a read one), `update`, `increment`, `decrement`, `restore` (update), `destroy` (delete), `reload` (read). Association accessors on an instance (`getX`, `countX`, `hasX` read; `createX` creates; `setX`, `addX`, `removeX` write the side that holds the key, or the `through` model) resolve by `as`.
- `include`: a model, `{ model, as, include, through }`, `{ association: 'as' }`, an `as` string, `{ all: true }`. A model that isn't associated, or an include Pabalu can't read, is an unknown.
- `db.transaction(async t => ...)` follows the body. `db.transaction()` gives a transaction; `commit` and `rollback` have no effect.
- Setup calls have no effect: `init`, association calls, `authenticate`, `close`, `addHook` (but see hooks), `build`, `getTableName`, `fn`, `col`, `where`, `Op`.

## Unknowns

New cause codes:

- `sequelize.model`: a model Pabalu can't resolve (dynamic `models[name]`, a model from a loop over files, a value it can't trace).
- `sequelize.call`: a method or option it doesn't follow (`scope()`, `sync()`, `drop()`, `getQueryInterface()`, unreadable `include`, an accessor it can't match).
- `sequelize.raw-sql`: `db.query()` and `literal()`.
- `sequelize.hooks`: a write on a model with hooks (an `hooks` option, `addHook`, `beforeX`/`afterX` calls). The hook may run more effects.
- `sequelize.no-models`: Sequelize is used but no model was read.

## Answer key first

A fixture app under `test/` (a small library: authors, books, loans, members, tags with a `through` model) with an answer key written before the first scan, then per-feature tests written before the code.

## Validation

The 7 recorded projects must give identical full facts to `main`. Real apps: two public MIT Next.js + Sequelize apps (MatthieuGriffon/shop-together, SQ2CPA/aprs-tnc-web) and one blind holdout chosen and frozen from GitHub metadata before any of its source was read (sumedha-softech/food-delivery-nextjs at `b05f04584349f2d3bddb7b9f94f15681e3c5ccd4`). Results in `docs/sequelize-validation.md`.
