/**
 * Filter, sort, search and pagination for list endpoints.
 *
 * This file has no framework imports, so it is unit-tested directly and can be
 * reused by any data layer. Query syntax accepted from the client:
 *
 *   ?page=2&limit=20
 *   ?sort=-createdAt,name            "-" = descending
 *   ?sort=createdAt:desc,name:asc    same thing, explicit
 *   ?search=booth                    free text over the `searchable` fields
 *   ?filter[status]=active                    operator defaults to eq
 *   ?filter[budget][gte]=1000&filter[budget][lt]=5000
 *   ?filter[status][in]=draft,active
 *   ?filter[ownerId][isNull]=true
 *
 * Only fields declared in `ListQueryOptions.fields` can be filtered or sorted.
 * Anything else is rejected with a precise error, never silently ignored.
 */

export type FieldType = 'string' | 'number' | 'boolean' | 'date';

export const FILTER_OPERATORS = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'nin',
  'contains',
  'startsWith',
  'endsWith',
  'isNull',
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

const DEFAULT_OPERATORS: Record<FieldType, readonly FilterOperator[]> = {
  string: ['eq', 'ne', 'in', 'nin', 'contains', 'startsWith', 'endsWith', 'isNull'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'isNull'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'isNull'],
  boolean: ['eq', 'ne', 'isNull'],
};

export interface FieldConfig {
  type: FieldType;
  /** Defaults to true. */
  filterable?: boolean;
  /** Defaults to true. */
  sortable?: boolean;
  /** Narrow the operators allowed on this field. Defaults depend on `type`. */
  operators?: readonly FilterOperator[];
  /** Closed list of accepted values, for string fields such as a status. */
  enum?: readonly string[];
}

export interface ListQueryOptions {
  fields: Record<string, FieldConfig>;
  /** Fields that `?search=` looks into. Empty or missing = search is not offered. */
  searchable?: readonly string[];
  defaultSort?: readonly SortRule[];
  /** Defaults to 20. */
  defaultLimit?: number;
  /** Defaults to 100. */
  maxLimit?: number;
  /** Cap on the number of filters in one request. Defaults to 20. */
  maxFilters?: number;
}

export interface SortRule {
  field: string;
  direction: 'asc' | 'desc';
}

export interface FilterRule {
  field: string;
  operator: FilterOperator;
  /** Already converted to the field's type. An array for `in` and `nin`. */
  value: unknown;
}

export interface ParsedListQuery {
  page: number;
  limit: number;
  /** `(page - 1) * limit`, ready for OFFSET / skip. */
  offset: number;
  sort: SortRule[];
  filters: FilterRule[];
  search: string | null;
}

export interface ListQueryIssue {
  field: string;
  message: string;
}

export class ListQueryError extends Error {
  details: ListQueryIssue[];
  constructor(details: ListQueryIssue[]) {
    super(`Invalid list query: ${details.map((d) => `${d.field}: ${d.message}`).join('; ')}`);
    this.details = details;
    this.name = 'ListQueryError';
  }
}

const RESERVED_KEYS = new Set(['page', 'limit', 'sort', 'search', 'filter']);
const FLAT_FILTER_KEY = /^filter\[([^\]]+)\](?:\[([^\]]+)\])?$/;
const MAX_SEARCH_LENGTH = 100;
const MAX_IN_VALUES = 50;

type RawQuery = Record<string, unknown>;

/**
 * Turns the raw query object into a validated `ParsedListQuery`.
 * Throws `ListQueryError` listing every problem found.
 */
export function parseListQuery(raw: RawQuery, options: ListQueryOptions): ParsedListQuery {
  const issues: ListQueryIssue[] = [];
  const maxLimit = options.maxLimit ?? 100;
  const defaultLimit = Math.min(options.defaultLimit ?? 20, maxLimit);

  for (const key of Object.keys(raw)) {
    if (!RESERVED_KEYS.has(key) && !FLAT_FILTER_KEY.test(key)) {
      issues.push({ field: key, message: 'Unknown query parameter' });
    }
  }

  const page = parseInteger(raw.page, 'page', 1, 1, Number.MAX_SAFE_INTEGER, issues);
  const limit = parseInteger(raw.limit, 'limit', defaultLimit, 1, maxLimit, issues);
  const sort = parseSort(raw.sort, options, issues);
  const search = parseSearch(raw.search, options, issues);
  const filters = parseFilters(raw, options, issues);

  if (issues.length > 0) {
    throw new ListQueryError(issues);
  }

  return {
    page,
    limit,
    offset: (page - 1) * limit,
    sort: sort.length > 0 ? sort : [...(options.defaultSort ?? [])],
    filters,
    search,
  };
}

function single(value: unknown): unknown {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

function parseInteger(
  value: unknown,
  field: string,
  fallback: number,
  min: number,
  max: number,
  issues: ListQueryIssue[],
): number {
  const raw = single(value);
  if (raw === undefined || raw === null || raw === '') return fallback;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    issues.push({ field, message: 'Must be a whole number' });
    return fallback;
  }
  const parsed = Number(text);
  if (parsed < min || parsed > max) {
    issues.push({ field, message: `Must be between ${min} and ${max}` });
    return fallback;
  }
  return parsed;
}

function parseSort(value: unknown, options: ListQueryOptions, issues: ListQueryIssue[]): SortRule[] {
  if (value === undefined || value === null || value === '') return [];
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const rules: SortRule[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    let field = part;
    let direction: SortRule['direction'] = 'asc';
    if (part.startsWith('-')) {
      field = part.slice(1);
      direction = 'desc';
    } else if (part.startsWith('+')) {
      field = part.slice(1);
    } else if (part.includes(':')) {
      const [name, dir = ''] = part.split(':');
      field = name ?? '';
      const lowered = dir.toLowerCase();
      if (lowered !== 'asc' && lowered !== 'desc') {
        issues.push({ field: 'sort', message: `Direction of "${field}" must be asc or desc` });
        continue;
      }
      direction = lowered;
    }

    const config = options.fields[field];
    if (!config || config.sortable === false) {
      issues.push({ field: 'sort', message: `Cannot sort by "${field}"` });
      continue;
    }
    if (seen.has(field)) {
      issues.push({ field: 'sort', message: `"${field}" is listed more than once` });
      continue;
    }
    seen.add(field);
    rules.push({ field, direction });
  }
  return rules;
}

function parseSearch(value: unknown, options: ListQueryOptions, issues: ListQueryIssue[]): string | null {
  const raw = single(value);
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  if (!options.searchable || options.searchable.length === 0) {
    issues.push({ field: 'search', message: 'Search is not available on this resource' });
    return null;
  }
  if (text.length > MAX_SEARCH_LENGTH) {
    issues.push({ field: 'search', message: `Must be at most ${MAX_SEARCH_LENGTH} characters` });
    return null;
  }
  return text;
}

/** Collects `[field, operator, rawValue]` from both the nested and the flat form. */
function collectRawFilters(raw: RawQuery, issues: ListQueryIssue[]): Array<[string, string, unknown]> {
  const collected: Array<[string, string, unknown]> = [];

  // Nested form, produced by an "extended" query parser: { filter: { budget: { gte: '10' } } }
  const nested = raw.filter;
  if (nested !== undefined) {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) {
      issues.push({ field: 'filter', message: 'Use filter[field]=value or filter[field][operator]=value' });
    } else {
      for (const [field, value] of Object.entries(nested as Record<string, unknown>)) {
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          for (const [operator, inner] of Object.entries(value as Record<string, unknown>)) {
            collected.push([field, operator, inner]);
          }
        } else {
          collected.push([field, 'eq', value]);
        }
      }
    }
  }

  // Flat form, produced by a "simple" query parser: { 'filter[budget][gte]': '10' }
  for (const [key, value] of Object.entries(raw)) {
    const match = FLAT_FILTER_KEY.exec(key);
    if (match) {
      collected.push([match[1] as string, match[2] ?? 'eq', value]);
    }
  }

  return collected;
}

function parseFilters(raw: RawQuery, options: ListQueryOptions, issues: ListQueryIssue[]): FilterRule[] {
  const rules: FilterRule[] = [];
  const maxFilters = options.maxFilters ?? 20;
  const collected = collectRawFilters(raw, issues);

  if (collected.length > maxFilters) {
    issues.push({ field: 'filter', message: `At most ${maxFilters} filters are allowed` });
    return rules;
  }

  for (const [field, operatorText, rawValue] of collected) {
    const label = `filter[${field}]`;
    const config = options.fields[field];
    if (!config || config.filterable === false) {
      issues.push({ field: label, message: 'Cannot filter by this field' });
      continue;
    }
    if (!(FILTER_OPERATORS as readonly string[]).includes(operatorText)) {
      issues.push({ field: label, message: `Unknown operator "${operatorText}"` });
      continue;
    }
    const operator = operatorText as FilterOperator;
    const allowed = config.operators ?? DEFAULT_OPERATORS[config.type];
    if (!allowed.includes(operator)) {
      issues.push({ field: label, message: `Operator "${operator}" is not allowed; use ${allowed.join(', ')}` });
      continue;
    }

    const value = coerceFilterValue(rawValue, operator, config, `${label}[${operator}]`, issues);
    if (value !== undefined) {
      rules.push({ field, operator, value });
    }
  }
  return rules;
}

function coerceFilterValue(
  rawValue: unknown,
  operator: FilterOperator,
  config: FieldConfig,
  label: string,
  issues: ListQueryIssue[],
): unknown {
  if (operator === 'isNull') {
    const flag = toBoolean(single(rawValue));
    if (flag === undefined) {
      issues.push({ field: label, message: 'Must be true or false' });
    }
    return flag;
  }

  if (operator === 'in' || operator === 'nin') {
    const items = (Array.isArray(rawValue) ? rawValue : [rawValue])
      .flatMap((entry) => String(entry ?? '').split(','))
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (items.length === 0) {
      issues.push({ field: label, message: 'Needs at least one value' });
      return undefined;
    }
    if (items.length > MAX_IN_VALUES) {
      issues.push({ field: label, message: `At most ${MAX_IN_VALUES} values are allowed` });
      return undefined;
    }
    const values = items.map((item) => coerceScalar(item, config, label, issues));
    return values.includes(undefined) ? undefined : values;
  }

  const raw = single(rawValue);
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    issues.push({ field: label, message: 'Needs a value' });
    return undefined;
  }
  return coerceScalar(String(raw).trim(), config, label, issues);
}

function coerceScalar(text: string, config: FieldConfig, label: string, issues: ListQueryIssue[]): unknown {
  switch (config.type) {
    case 'number': {
      const value = Number(text);
      if (text === '' || !Number.isFinite(value)) {
        issues.push({ field: label, message: 'Must be a number' });
        return undefined;
      }
      return value;
    }
    case 'boolean': {
      const value = toBoolean(text);
      if (value === undefined) {
        issues.push({ field: label, message: 'Must be true or false' });
      }
      return value;
    }
    case 'date': {
      const value = new Date(text);
      if (Number.isNaN(value.getTime())) {
        issues.push({ field: label, message: 'Must be an ISO 8601 date' });
        return undefined;
      }
      return value;
    }
    default: {
      if (config.enum && !config.enum.includes(text)) {
        issues.push({ field: label, message: `Must be one of: ${config.enum.join(', ')}` });
        return undefined;
      }
      return text;
    }
  }
}

function toBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
}

// ---------------------------------------------------------------------------
// In-memory execution. Use it for small in-memory collections and in tests.
// For a database, translate `ParsedListQuery` into the ORM's own query instead
// (a WHERE / ORDER BY / LIMIT built from the same validated object).
// ---------------------------------------------------------------------------

export interface ListPage<T> {
  items: T[];
  totalItems: number;
}

export function applyListQuery<T extends object>(
  source: readonly T[],
  query: ParsedListQuery,
  options: ListQueryOptions,
): ListPage<T> {
  const read = (item: T, field: string): unknown => (item as Record<string, unknown>)[field];

  let rows = source.filter((item) =>
    query.filters.every((rule) =>
      matches(read(item, rule.field), rule, options.fields[rule.field]?.type ?? 'string'),
    ),
  );

  if (query.search !== null && options.searchable && options.searchable.length > 0) {
    const needle = query.search.toLowerCase();
    const fields = options.searchable;
    rows = rows.filter((item) =>
      fields.some((field) => {
        const value = read(item, field);
        return value !== null && value !== undefined && String(value).toLowerCase().includes(needle);
      }),
    );
  }

  if (query.sort.length > 0) {
    rows = [...rows].sort((a, b) => {
      for (const rule of query.sort) {
        const type = options.fields[rule.field]?.type ?? 'string';
        const result = compare(read(a, rule.field), read(b, rule.field), type);
        if (result !== 0) return rule.direction === 'asc' ? result : -result;
      }
      return 0;
    });
  }

  return {
    totalItems: rows.length,
    items: rows.slice(query.offset, query.offset + query.limit),
  };
}

function comparable(value: unknown, type: FieldType): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (type === 'date') {
    const time = value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
    return Number.isNaN(time) ? null : time;
  }
  if (type === 'number') return typeof value === 'number' ? value : Number(value);
  if (type === 'boolean') return Boolean(value);
  return String(value);
}

/** Nulls sort last in ascending order. */
function compare(a: unknown, b: unknown, type: FieldType): number {
  const left = comparable(a, type);
  const right = comparable(b, type);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (typeof left === 'string' && typeof right === 'string') {
    return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function matches(actual: unknown, rule: FilterRule, type: FieldType): boolean {
  const value = comparable(actual, type);

  if (rule.operator === 'isNull') {
    return (value === null) === rule.value;
  }
  if (rule.operator === 'in' || rule.operator === 'nin') {
    const candidates = (rule.value as unknown[]).map((entry) => comparable(entry, type));
    const found = value !== null && candidates.some((candidate) => equal(value, candidate, type));
    return rule.operator === 'in' ? found : !found;
  }

  const expected = comparable(rule.value, type);
  switch (rule.operator) {
    case 'eq':
      return value !== null && equal(value, expected, type);
    case 'ne':
      return value === null || !equal(value, expected, type);
    case 'gt':
      return value !== null && expected !== null && value > expected;
    case 'gte':
      return value !== null && expected !== null && value >= expected;
    case 'lt':
      return value !== null && expected !== null && value < expected;
    case 'lte':
      return value !== null && expected !== null && value <= expected;
    case 'contains':
      return value !== null && lower(value).includes(lower(expected));
    case 'startsWith':
      return value !== null && lower(value).startsWith(lower(expected));
    case 'endsWith':
      return value !== null && lower(value).endsWith(lower(expected));
    default:
      return false;
  }
}

function lower(value: string | number | boolean | null): string {
  return String(value ?? '').toLowerCase();
}

/** String comparison is case-insensitive, matching the search behaviour. */
function equal(
  a: string | number | boolean | null,
  b: string | number | boolean | null,
  type: FieldType,
): boolean {
  if (type === 'string') return lower(a) === lower(b);
  return a === b;
}
