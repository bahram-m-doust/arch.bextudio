import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyListQuery,
  ListQueryError,
  parseListQuery,
  type ListQueryOptions,
} from '../src/helpers/list-query.ts';

const OPTIONS: ListQueryOptions = {
  fields: {
    name: { type: 'string' },
    status: { type: 'string', enum: ['draft', 'active', 'done'], operators: ['eq', 'ne', 'in', 'nin'] },
    area: { type: 'number' },
    budget: { type: 'number' },
    paid: { type: 'boolean' },
    createdAt: { type: 'date' },
    secret: { type: 'string', filterable: false, sortable: false },
  },
  searchable: ['name'],
  defaultSort: [{ field: 'createdAt', direction: 'desc' }],
  defaultLimit: 20,
  maxLimit: 50,
};

const ROWS = [
  { name: 'Alpha booth', status: 'active', area: 48, budget: 100, paid: true, createdAt: new Date('2026-01-01'), secret: 'x' },
  { name: 'beta stand', status: 'draft', area: 24, budget: null, paid: false, createdAt: new Date('2026-03-01'), secret: 'y' },
  { name: 'Gamma booth', status: 'done', area: 72, budget: 300, paid: true, createdAt: new Date('2026-02-01'), secret: 'z' },
  { name: 'delta lounge', status: 'active', area: 36, budget: 200, paid: false, createdAt: new Date('2026-04-01'), secret: 'w' },
];

function issuesOf(raw: Record<string, unknown>): string[] {
  try {
    parseListQuery(raw, OPTIONS);
  } catch (error) {
    assert.ok(error instanceof ListQueryError);
    return error.details.map((detail) => detail.field);
  }
  assert.fail('expected ListQueryError');
}

describe('parseListQuery', () => {
  it('applies defaults', () => {
    const query = parseListQuery({}, OPTIONS);
    assert.deepEqual(query, {
      page: 1,
      limit: 20,
      offset: 0,
      sort: [{ field: 'createdAt', direction: 'desc' }],
      filters: [],
      search: null,
    });
  });

  it('reads page and limit and computes the offset', () => {
    const query = parseListQuery({ page: '3', limit: '10' }, OPTIONS);
    assert.equal(query.offset, 20);
  });

  it('rejects a limit above the maximum, a zero page and non-numbers', () => {
    assert.deepEqual(issuesOf({ limit: '51' }), ['limit']);
    assert.deepEqual(issuesOf({ page: '0' }), ['page']);
    assert.deepEqual(issuesOf({ page: '1.5' }), ['page']);
    assert.deepEqual(issuesOf({ limit: 'abc' }), ['limit']);
  });

  it('reads both sort syntaxes', () => {
    assert.deepEqual(parseListQuery({ sort: '-createdAt,name' }, OPTIONS).sort, [
      { field: 'createdAt', direction: 'desc' },
      { field: 'name', direction: 'asc' },
    ]);
    assert.deepEqual(parseListQuery({ sort: 'area:desc' }, OPTIONS).sort, [{ field: 'area', direction: 'desc' }]);
  });

  it('rejects sorting by an unknown, hidden or repeated field', () => {
    assert.deepEqual(issuesOf({ sort: 'nope' }), ['sort']);
    assert.deepEqual(issuesOf({ sort: 'secret' }), ['sort']);
    assert.deepEqual(issuesOf({ sort: 'name,-name' }), ['sort']);
    assert.deepEqual(issuesOf({ sort: 'name:up' }), ['sort']);
  });

  it('reads nested filters and converts values to the field type', () => {
    const query = parseListQuery(
      { filter: { status: 'active', area: { gte: '36', lt: '100' }, paid: 'true', createdAt: { gte: '2026-02-01' } } },
      OPTIONS,
    );
    assert.deepEqual(query.filters, [
      { field: 'status', operator: 'eq', value: 'active' },
      { field: 'area', operator: 'gte', value: 36 },
      { field: 'area', operator: 'lt', value: 100 },
      { field: 'paid', operator: 'eq', value: true },
      { field: 'createdAt', operator: 'gte', value: new Date('2026-02-01') },
    ]);
  });

  it('reads flat filter keys the same way', () => {
    const query = parseListQuery({ 'filter[status][in]': 'draft,active', 'filter[area]': '48' }, OPTIONS);
    assert.deepEqual(query.filters, [
      { field: 'status', operator: 'in', value: ['draft', 'active'] },
      { field: 'area', operator: 'eq', value: 48 },
    ]);
  });

  it('rejects hidden fields, bad operators, bad values and unknown parameters', () => {
    assert.deepEqual(issuesOf({ filter: { secret: 'x' } }), ['filter[secret]']);
    assert.deepEqual(issuesOf({ filter: { nope: 'x' } }), ['filter[nope]']);
    assert.deepEqual(issuesOf({ filter: { status: { contains: 'a' } } }), ['filter[status]']);
    assert.deepEqual(issuesOf({ filter: { status: 'archived' } }), ['filter[status][eq]']);
    assert.deepEqual(issuesOf({ filter: { area: 'big' } }), ['filter[area][eq]']);
    assert.deepEqual(issuesOf({ filter: { area: { between: '1' } } }), ['filter[area]']);
    assert.deepEqual(issuesOf({ filter: { paid: 'maybe' } }), ['filter[paid][eq]']);
    assert.deepEqual(issuesOf({ filter: { createdAt: 'yesterday' } }), ['filter[createdAt][eq]']);
    assert.deepEqual(issuesOf({ foo: 'bar' }), ['foo']);
    assert.deepEqual(issuesOf({ filter: 'status' }), ['filter']);
  });

  it('reports every problem at once', () => {
    assert.deepEqual(issuesOf({ page: '0', sort: 'nope', filter: { area: 'x' } }), [
      'page',
      'sort',
      'filter[area][eq]',
    ]);
  });

  it('rejects search when the resource has no searchable fields', () => {
    assert.throws(() => parseListQuery({ search: 'a' }, { fields: {} }), ListQueryError);
  });
});

describe('applyListQuery', () => {
  const run = (raw: Record<string, unknown>) => {
    const page = applyListQuery(ROWS, parseListQuery(raw, OPTIONS), OPTIONS);
    return { names: page.items.map((row) => row.name), total: page.totalItems };
  };

  it('sorts by the default sort', () => {
    assert.deepEqual(run({}).names, ['delta lounge', 'beta stand', 'Gamma booth', 'Alpha booth']);
  });

  it('filters by equality, case-insensitively for strings', () => {
    assert.deepEqual(run({ filter: { status: 'active' }, sort: 'name' }).names, ['Alpha booth', 'delta lounge']);
    assert.deepEqual(run({ filter: { name: 'ALPHA BOOTH' } }).names, ['Alpha booth']);
  });

  it('filters by range, in, nin and isNull', () => {
    assert.deepEqual(run({ filter: { area: { gte: '36', lt: '72' } }, sort: 'area' }).names, ['delta lounge', 'Alpha booth']);
    assert.deepEqual(run({ filter: { status: { in: 'draft,done' } }, sort: 'name' }).names, ['beta stand', 'Gamma booth']);
    assert.deepEqual(run({ filter: { status: { nin: 'draft,done' } }, sort: 'name' }).names, ['Alpha booth', 'delta lounge']);
    assert.deepEqual(run({ filter: { budget: { isNull: 'true' } } }).names, ['beta stand']);
    assert.equal(run({ filter: { budget: { isNull: 'false' } } }).total, 3);
  });

  it('never matches null with a comparison', () => {
    assert.equal(run({ filter: { budget: { lt: '1000' } } }).total, 3);
  });

  it('filters by date and boolean', () => {
    assert.deepEqual(run({ filter: { createdAt: { gte: '2026-03-01' } }, sort: 'createdAt' }).names, ['beta stand', 'delta lounge']);
    assert.equal(run({ filter: { paid: 'false' } }).total, 2);
  });

  it('searches and matches text operators', () => {
    assert.deepEqual(run({ search: 'BOOTH', sort: 'name' }).names, ['Alpha booth', 'Gamma booth']);
    assert.deepEqual(run({ filter: { name: { startsWith: 'de' } } }).names, ['delta lounge']);
    assert.deepEqual(run({ filter: { name: { endsWith: 'stand' } } }).names, ['beta stand']);
  });

  it('puts nulls last when sorting ascending', () => {
    assert.deepEqual(run({ sort: 'budget' }).names, ['Alpha booth', 'delta lounge', 'Gamma booth', 'beta stand']);
  });

  it('pages after filtering and reports the full total', () => {
    const result = run({ sort: 'name', page: '2', limit: '3' });
    assert.deepEqual(result.names, ['Gamma booth']);
    assert.equal(result.total, 4);
  });
});
